import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker from '../src/index.js';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0001_judges.sql', import.meta.url), 'utf8'));
  t.after(() => db.close());
  const limiter = { limit: async () => ({ success: true }) };
  const env = {
    PAYMENT_MODE: 'test',
    JUDGES_DB: {
      prepare(sql) {
        const stmt = db.prepare(sql);
        return {
          bind: (...args) => ({
            first: async () => stmt.get(...args) ?? null,
            run: async () => stmt.run(...args)
          })
        };
      }
    },
    JUDGE_RATE_LIMITER: limiter,
    JUDGE_STATUS_LIMITER: limiter,
    PAYMENT_ACTION_LIMITER: limiter,
    STRIPE_ACCOUNT_ID: 'acct_testAccount',
    STRIPE_API_VERSION: '2026-03-25.dahlia',
    STRIPE_SECRET_KEY: 'sk_test_mock',
    STRIPE_PUBLISHABLE_KEY: 'pk_test_mock',
    STRIPE_WEBHOOK_SECRET: 'whsec_mock',
    JUDGE_REQUEST_HMAC_SECRET: 'a'.repeat(64)
  };
  const input = {
    request_id: randomUUID(), resume_token: 'b'.repeat(64),
    vehicle: 'vehicle', usage: 'usage', part: 'part', partDescription: 'description', intent: 'intent'
  };
  const stripe = {
    session: null, creation: [], reads: 0, expire: 0, getFailure: false, loseCreationResponse: false, payOnExpire: false
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    assert.equal(options.headers['Stripe-Version'], env.STRIPE_API_VERSION);
    assert.equal(options.redirect, 'manual');
    if (path === '/v1/account') return Response.json({ id: env.STRIPE_ACCOUNT_ID });
    if (path === '/v1/checkout/sessions') {
      const params = new URLSearchParams(options.body);
      stripe.creation.push([options.headers['Idempotency-Key'], options.body]);
      stripe.session ??= {
        id: 'cs_test_Example', client_reference_id: params.get('client_reference_id'),
        expires_at: Number(params.get('expires_at')), amount_total: 100, currency: 'jpy',
        mode: 'payment', ui_mode: 'elements', livemode: false, status: 'open',
        payment_status: 'unpaid', payment_intent: null, client_secret: 'checkout_secret'
      };
      if (stripe.loseCreationResponse) {
        stripe.loseCreationResponse = false;
        throw new Error('connection lost');
      }
      return Response.json(stripe.session);
    }
    if (path.endsWith('/expire')) {
      stripe.expire++;
      if (stripe.payOnExpire) {
        stripe.session = { ...stripe.session, payment_status: 'paid', status: 'complete', payment_intent: 'pi_mock' };
        return Response.json({}, { status: 400 });
      }
      stripe.session.status = 'expired';
      return Response.json(stripe.session);
    }
    assert.equal(path, '/v1/checkout/sessions/cs_test_Example');
    stripe.reads++;
    return stripe.getFailure ? Response.json({}, { status: 502 }) : Response.json(stripe.session);
  });
  async function call(path, { method = 'POST', body, signature, token = input.resume_token } = {}) {
    const response = await worker.fetch(new Request(`https://judge.example${path}`, {
      method, body: typeof body === 'string' ? body : body && JSON.stringify(body),
      headers: { 'CF-Connecting-IP': '192.0.2.1', Authorization: `Bearer ${token}`,
        ...(signature ? { 'Stripe-Signature': signature } : {}) }
    }), env);
    return { status: response.status, data: await response.json() };
  }
  function sendWebhook(valid = true) {
    const body = JSON.stringify({ type: 'checkout.session.completed', livemode: false, data: { object: stripe.session } });
    const timestamp = Math.floor(Date.now() / 1000);
    const digest = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET).update(`${timestamp}.${body}`).digest('hex');
    return call('/api/stripe/webhook', { body, signature: `t=${timestamp},v1=${valid ? digest : '0'.repeat(64)}` });
  }
  return { db, stripe, call, sendWebhook, input, create: () => call('/api/judges', { body: input }) };
}

test('creation recovers the same Session after a lost Stripe response and rejects changed inputs', async t => {
  const { db, stripe, call, input, create } = fixture(t);
  stripe.loseCreationResponse = true;
  assert.equal((await create()).status, 503);
  const [one, two] = await Promise.all([create(), create()]);
  assert.equal(one.data.judge_id, two.data.judge_id);
  assert.equal(db.prepare('SELECT count(*) AS count FROM judges').get().count, 1);
  assert.ok(stripe.creation.length >= 2);
  for (const params of stripe.creation) assert.deepEqual(params, stripe.creation[0]);
  assert.equal(new URLSearchParams(stripe.creation[0][1]).has('resume_token'), false);
  assert.deepEqual(await call('/api/judges', { body: { ...input, intent: 'different' } }),
    { status: 409, data: { code: 'creation_conflict' } });
  assert.equal((await call('/api/judge', { body: input })).status, 404);
});

test('verify distinguishes Stripe-confirmed unpaid from uncertainty; only D1 is read during polling', async t => {
  const { stripe, create, call, sendWebhook, db } = fixture(t);
  const { data } = await create();
  const base = `/api/judges/${data.judge_id}`;
  const readCount = stripe.reads;
  assert.equal((await call(base, { method: 'GET' })).data.payment_confirmation, undefined);
  assert.equal(stripe.reads, readCount);
  assert.equal((await call(base + '/payment/verify')).data.payment_confirmation, 'unpaid');
  stripe.session.payment_intent = { id: 'pi_mock', status: 'processing' };
  assert.equal((await call(base + '/payment/verify')).status, 409);
  stripe.getFailure = true;
  assert.equal((await call(base + '/payment/verify')).status, 503);
  stripe.getFailure = false;
  stripe.session.payment_status = 'paid';
  stripe.session.status = 'complete';
  assert.equal((await sendWebhook(false)).status, 400);
  assert.equal((await sendWebhook()).status, 200);
  const { paid_at } = db.prepare('SELECT paid_at FROM judges').get();
  assert.ok(paid_at > 0);
  const confirmedReads = stripe.reads;
  assert.equal((await call(base + '/payment/verify')).data.status, 'paid');
  assert.equal((await sendWebhook()).status, 200);
  assert.equal(stripe.reads, confirmedReads);
  assert.equal(db.prepare('SELECT paid_at FROM judges').get().paid_at, paid_at);
});

test('cancellation scrubs content only after Stripe expiration and preserves the creation tombstone', async t => {
  const { db, create, call } = fixture(t);
  const { data } = await create();
  const base = `/api/judges/${data.judge_id}`;
  assert.equal((await call(base + '/cancel')).data.status, 'canceled');
  const row = db.prepare('SELECT * FROM judges').get();
  for (const field of ['resume_token_hash', 'request_id', 'vehicle', 'stripe_creation_params', 'expires_at']) {
    assert.equal(row[field], null);
  }
  assert.ok(row.request_id_hmac);
  assert.deepEqual(await create(), { status: 409, data: { code: 'creation_already_terminated' } });
  assert.equal((await call(base, { method: 'GET' })).status, 404);
});

test('a payment that wins the expiration race proceeds with the same judge', async t => {
  const { db, stripe, create, call } = fixture(t);
  const { data } = await create();
  stripe.payOnExpire = true;
  assert.equal((await call(`/api/judges/${data.judge_id}/cancel`)).data.status, 'paid');
  assert.equal(db.prepare('SELECT vehicle FROM judges').get().vehicle, 'vehicle');
});

test('creation never sends a Stripe POST after the 14-minute cutoff', async t => {
  const { stripe, create, call, db } = fixture(t);
  stripe.loseCreationResponse = true;
  await create();
  db.prepare('UPDATE judges SET created_at = created_at - 840').run();
  const { status, data } = await create();
  assert.equal(status, 409);
  assert.equal(data.code, 'session_reconciliation_pending');
  assert.equal(stripe.creation.length, 1);
  db.prepare('UPDATE judges SET expires_at = 0').run();
  const result = await call(`/api/judges/${data.judge_id}`, { method: 'GET' });
  assert.equal(result.data.payment_state, 'expiration_pending');
  assert.equal(stripe.reads, 0);
});
