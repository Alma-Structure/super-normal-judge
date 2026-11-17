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
  const background = [];
  const ctx = { waitUntil: promise => background.push(promise) };
  async function call(path, { method = 'POST', body, signature, token = input.resume_token } = {}) {
    const response = await worker.fetch(new Request(`https://judge.example${path}`, {
      method, body: typeof body === 'string' ? body : body && JSON.stringify(body),
      headers: { 'CF-Connecting-IP': '192.0.2.1', Authorization: `Bearer ${token}`,
        ...(signature ? { 'Stripe-Signature': signature } : {}) }
    }), env, ctx);
    return { status: response.status, data: await response.json() };
  }
  function sendWebhook(valid = true) {
    const body = JSON.stringify({ type: 'checkout.session.completed', livemode: false, data: { object: stripe.session } });
    const timestamp = Math.floor(Date.now() / 1000);
    const digest = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET).update(`${timestamp}.${body}`).digest('hex');
    return call('/api/stripe/webhook', { body, signature: `t=${timestamp},v1=${valid ? digest : '0'.repeat(64)}` });
  }
  return { db, env, stripe, call, sendWebhook, input, background, create: () => call('/api/judges', { body: input }) };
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

const answers = Object.fromEntries(
  ['original_character', 'daily_usability', 'performance_balance', 'overall_integration']
    .map(id => [id, { type: 'score', score: 2.5 }])
);

async function pay(fixture, viaWebhook = false) {
  const { stripe, create, call, sendWebhook } = fixture;
  const { data } = await create();
  const base = `/api/judges/${data.judge_id}`;
  Object.assign(stripe.session, { payment_status: 'paid', status: 'complete', payment_intent: 'pi_mock' });
  if (viaWebhook) assert.equal((await sendWebhook()).status, 200);
  else assert.equal((await call(base + '/payment/verify')).data.status, 'paid');
  return base;
}

test('concurrent paid starts execute Jev once, save before OpenAI and replay completion without content', async t => {
  const f = fixture(t);
  const { call, db, env, background } = f;
  const base = await pay(f, true);
  env.TYPESAFE_API_KEY = 'jev_test';
  env.OPENAI_API_KEY = 'openai_test';
  let releaseJev;
  let releaseComment;
  const commentStarted = Promise.withResolvers();
  let jevCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    if (path === '/v1/systemone') {
      jevCalls++;
      assert.match(JSON.parse(options.body).state, /装着意図：\nintent/);
      return new Promise(resolve => { releaseJev = resolve; });
    }
    assert.equal(path, '/v1/responses');
    const row = db.prepare('SELECT status, jev_result, comment_status FROM judges').get();
    assert.equal(row.status, 'result_ready');
    assert.equal(JSON.parse(row.jev_result).score, 83);
    assert.equal(row.comment_status, 'pending');
    return new Promise(resolve => {
      releaseComment = resolve;
      commentStarted.resolve();
    });
  });

  const initial = { body: { expected_status: 'paid' } };
  const starts = await Promise.all([call(base + '/run', initial), call(base + '/run', initial)]);
  assert.deepEqual(starts.map(result => result.status).sort(), [200, 202]);
  assert.equal(jevCalls, 1);
  assert.equal((await call(base, { method: 'GET' })).data.status, 'processing');
  releaseJev(Response.json({ answers }));
  await commentStarted.promise;
  const pending = await call(base, { method: 'GET' });
  assert.equal(pending.data.comment_status, 'pending');
  assert.equal(pending.data.result, undefined);
  assert.equal((await call(base + '/complete')).status, 409);
  const explanation = { comment: 'コメント', input_assessment: { has_caution: false, note: '' } };
  releaseComment(Response.json({ status: 'completed', output: [
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(explanation) }] }
  ] }));
  await Promise.all(background);

  const first = await call(base, { method: 'GET' });
  const second = await call(base, { method: 'GET' });
  assert.deepEqual(first, second);
  assert.equal(first.data.result.judge_id, first.data.judge_id);
  assert.equal(first.data.result.verdict, 'SUPER_NORMAL');
  assert.deepEqual(first.data.result.explanation, { status: 'completed', ...explanation });
  assert.equal((await call(base + '/run', initial)).data.status, 'result_ready');
  assert.equal(jevCalls, 1);
  const completions = await Promise.all([call(base + '/complete'), call(base + '/complete')]);
  assert.deepEqual(completions[0], completions[1]);
  assert.deepEqual(completions[0], { status: 200, data: { judge_id: first.data.judge_id, status: 'completed' } });
  const row = db.prepare('SELECT * FROM judges').get();
  for (const key of ['request_id', 'resume_token_hash', 'vehicle', 'jev_result', 'comment', 'input_assessment',
    'processing_attempt_id', 'processing_started_at', 'comment_status', 'comment_started_at', 'expires_at',
    'stripe_creation_params', 'stripe_idempotency_key']) assert.equal(row[key], null, key);
  assert.ok(row.complete_retry_token_hash && row.stripe_session_id && row.request_id_hmac);
  assert.equal((await call(base, { method: 'GET' })).status, 404);
  assert.equal((await call(base + '/complete', { token: 'c'.repeat(64) })).status, 404);
  assert.equal((await call(base + '/complete')).data.status, 'completed');
  assert.equal(db.prepare('SELECT completed_at FROM judges').get().completed_at, row.completed_at);
  db.exec('UPDATE judges SET completed_at = unixepoch() - 86400');
  assert.equal((await call(base + '/complete')).status, 404);
});

test('a failed Jev response needs explicit retry and an OpenAI failure leaves a deliverable result', async t => {
  const f = fixture(t);
  const { call, env, background } = f;
  const base = await pay(f);
  env.TYPESAFE_API_KEY = 'jev_test';
  env.OPENAI_API_KEY = 'openai_test';
  let jevCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (new URL(url).pathname === '/v1/responses') return Response.json({}, { status: 503 });
    assert.match(JSON.parse(options.body).state, /装着意図：\nintent/);
    return Response.json({ answers: ++jevCalls === 1 ? {} : answers });
  });
  assert.equal((await call(base + '/run', { body: { expected_status: 'paid' } })).status, 202);
  await Promise.all(background);
  assert.equal((await call(base + '/run', { body: { expected_status: 'paid' } })).data.status, 'retryable');
  assert.equal(jevCalls, 1);
  assert.equal((await call(base + '/run', { body: { expected_status: 'retryable', intent: '変更' } })).status, 202);
  await Promise.all(background);
  const { data } = await call(base, { method: 'GET' });
  assert.equal(data.status, 'result_ready');
  assert.equal(data.comment_status, 'failed');
  assert.equal(data.result.explanation.status, 'unavailable');
  assert.equal(data.result.input.intent, 'intent');
});

test('state access recovers stale attempts and comments and ignores their delayed responses', async t => {
  const f = fixture(t);
  const { call, db, env, background } = f;
  const base = await pay(f);
  env.TYPESAFE_API_KEY = 'jev_test';
  env.OPENAI_API_KEY = 'openai_test';
  const oldJev = Promise.withResolvers();
  const comment = Promise.withResolvers();
  const commentStarted = Promise.withResolvers();
  let jevCalls = 0;
  t.mock.method(globalThis, 'fetch', url => {
    if (new URL(url).pathname === '/v1/systemone') {
      return jevCalls++ === 0 ? oldJev.promise : Response.json({ answers });
    }
    commentStarted.resolve();
    return comment.promise;
  });
  const currentTime = Date.now();
  t.mock.method(Date, 'now', () => currentTime);
  await call(base + '/run', { body: { expected_status: 'paid' } });
  const at = Math.floor(currentTime / 1000);
  db.prepare('UPDATE judges SET processing_started_at = ?').run(at - 20);
  assert.equal((await call(base, { method: 'GET' })).data.status, 'processing');
  db.prepare('UPDATE judges SET processing_started_at = ?').run(at - 21);
  assert.equal((await call(base, { method: 'GET' })).data.status, 'retryable');

  await call(base + '/run', { body: { expected_status: 'retryable' } });
  await commentStarted.promise;
  oldJev.resolve(Response.json({ answers }));
  await background[0];
  db.prepare('UPDATE judges SET comment_started_at = ?').run(at - 15);
  const recovered = await call(base, { method: 'GET' });
  assert.equal(recovered.data.comment_status, 'failed');
  comment.resolve(Response.json({ status: 'completed', output: [
    { type: 'message', role: 'assistant', content: [{ type: 'output_text',
      text: JSON.stringify({ comment: 'late', input_assessment: { has_caution: false, note: '' } }) }] }
  ] }));
  await Promise.all(background);
  assert.deepEqual(await call(base, { method: 'GET' }), recovered);

  db.prepare('UPDATE judges SET expires_at = ?').run(at);
  assert.equal((await call(base, { method: 'GET' })).data.status, 'expired');
  const row = db.prepare('SELECT * FROM judges').get();
  assert.equal(row.expired_reason, 'result_retention_timeout');
  assert.equal(row.jev_result, null);
  assert.equal(row.resume_token_hash, null);
});

test('Jev results arriving at 15 seconds time out and OpenAI is capped at 10 seconds', async t => {
  const f = fixture(t);
  const { call, env, background } = f;
  const base = await pay(f);
  env.TYPESAFE_API_KEY = 'jev_test';
  env.OPENAI_API_KEY = 'openai_test';
  const startedAt = Date.now();
  let clock = startedAt;
  t.mock.method(Date, 'now', () => clock);
  const timeout = t.mock.method(AbortSignal, 'timeout', () => new AbortController().signal);
  let jevCalls = 0;
  t.mock.method(globalThis, 'fetch', url => {
    if (new URL(url).pathname === '/v1/systemone') {
      jevCalls++;
      clock = startedAt + (jevCalls === 1 ? 15000 : 14500);
      return Response.json({ answers });
    }
    assert.equal(new URL(url).pathname, '/v1/responses');
    return Response.json({}, { status: 504 });
  });
  await call(base + '/run', { body: { expected_status: 'paid' } });
  await background[0];
  assert.equal((await call(base, { method: 'GET' })).data.status, 'retryable');
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments[0]), [15000]);

  clock = startedAt;
  await call(base + '/run', { body: { expected_status: 'retryable' } });
  await background[1];
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments[0]), [15000, 15000, 10000]);
  const { data } = await call(base, { method: 'GET' });
  assert.equal(data.status, 'result_ready');
  assert.equal(data.comment_status, 'failed');
});
