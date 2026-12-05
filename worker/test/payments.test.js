import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker from '../src/index.js';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  for (const migration of ['0001_judges.sql', '0002_payment_reconciliation.sql', '0003_privacy_deletion.sql']) {
    db.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'));
  }
  t.after(() => db.close());
  const limiter = { limit: async () => ({ success: true }) };
  const env = {
    PAYMENT_MODE: 'test',
    JUDGES_DB: {
      batch: async statements => statements.map(statement => statement.all()),
      prepare(sql) {
        const stmt = db.prepare(sql);
        return {
          bind: (...args) => ({
            first: async () => stmt.get(...args) ?? null,
            run: async () => stmt.run(...args),
            all: () => ({ results: stmt.all(...args) })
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
      const query = new URL(url).searchParams;
      if (options.method === 'GET') {
        (stripe.lists ??= []).push(query);
        if (stripe.listPage) return stripe.listPage(query);
        return Response.json({ data: [], has_more: false });
      }
      const params = new URLSearchParams(options.body);
      stripe.creation.push([options.headers['Idempotency-Key'], options.body]);
      stripe.session ??= {
        id: `cs_${env.PAYMENT_MODE}_${params.get('client_reference_id').replaceAll('-', '')}`, client_reference_id: params.get('client_reference_id'),
        expires_at: Number(params.get('expires_at')), amount_total: 100, currency: 'jpy',
        mode: 'payment', ui_mode: 'elements', livemode: env.PAYMENT_MODE === 'live', status: 'open',
        payment_status: 'unpaid', payment_intent: null, client_secret: 'checkout_secret'
      };
      if (stripe.onCreate) await stripe.onCreate();
      if (stripe.loseCreationResponse) {
        stripe.loseCreationResponse = false;
        throw new Error('connection lost');
      }
      return Response.json(stripe.session);
    }
    if (path.endsWith('/expire')) {
      stripe.expire++;
      if (stripe.onExpire) await stripe.onExpire();
      if (stripe.payOnExpire) {
        stripe.session = { ...stripe.session, payment_status: 'paid', status: 'complete', payment_intent: 'pi_mock' };
        return Response.json({}, { status: 400 });
      }
      stripe.session.status = 'expired';
      return Response.json(stripe.session);
    }
    assert.equal(path, `/v1/checkout/sessions/${stripe.session.id}`);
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
  function sendWebhook(valid = true, livemode = env.PAYMENT_MODE === 'live') {
    const body = JSON.stringify({ type: 'checkout.session.completed', livemode, data: { object: stripe.session } });
    const timestamp = Math.floor(Date.now() / 1000);
    const digest = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET).update(`${timestamp}.${body}`).digest('hex');
    return call('/api/stripe/webhook', { body, signature: `t=${timestamp},v1=${valid ? digest : '0'.repeat(64)}` });
  }
  return { db, env, stripe, call, sendWebhook, input, background, cron: () => worker.scheduled({}, env), create: () => call('/api/judges', { body: input }) };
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
      const { request_id, resume_token, ...formInput } = f.input;
      assert.deepEqual(JSON.parse(options.body).state, formInput);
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
    const { request_id, resume_token, ...formInput } = f.input;
    assert.deepEqual(JSON.parse(options.body).state, formInput);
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

test('read-only recovery follows every Stripe page and resumes the existing checkout within 30 minutes', async t => {
  const { db, stripe, call, create } = fixture(t);
  const start = Date.now();
  let clock = start;
  t.mock.method(Date, 'now', () => clock);
  stripe.loseCreationResponse = true;
  assert.equal((await create()).status, 503);
  const id = db.prepare('SELECT judge_id FROM judges').get().judge_id;
  const base = `/api/judges/${id}`;
  clock += 14 * 60 * 1000;
  const other = { id: 'cs_test_Other', client_reference_id: 'another JUDGE' };
  stripe.listPage = query => Response.json(query.has('starting_after')
    ? { data: [stripe.session], has_more: false }
    : { data: [other], has_more: true });

  assert.equal((await call(base, { method: 'GET' })).data.payment_state, 'session_reconciliation_pending');
  assert.equal(stripe.lists, undefined);
  const attempts = await Promise.all([create(), create()]);
  const recovered = attempts.find(({ data }) => data.checkout);
  assert.equal(recovered.data.judge_id, id);
  for (const attempt of attempts) {
    if (attempt.data.checkout) assert.deepEqual(attempt.data, recovered.data);
    else assert.equal(attempt.data.code, 'session_reconciliation_pending');
  }
  assert.equal(stripe.creation.length, 1);
  assert.equal(stripe.lists.length, 2);
  assert.equal(stripe.lists[1].get('starting_after'), other.id);
  assert.equal(stripe.lists[0].has('status'), false);
  assert.ok(Number(stripe.lists[0].get('created[lte]')) > Math.floor(start / 1000) + 14 * 60);
  assert.equal(db.prepare('SELECT stripe_session_id FROM judges').get().stripe_session_id, stripe.session.id);
});

test('unresolved Checkout Sessions remain pending across expiry checks without a creation POST', async t => {
  const { db, stripe, create, cron } = fixture(t);
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  stripe.loseCreationResponse = true;
  await create();
  clock += 30 * 60 * 1000;
  const cases = [
    () => Response.json({ data: [], has_more: false }),
    () => Response.json({ data: [stripe.session, { ...stripe.session, id: 'cs_test_Duplicate' }], has_more: false }),
    () => Response.json({ data: [], has_more: true }),
    query => query.has('starting_after') ? Response.json({}, { status: 502 }) :
      Response.json({ data: [stripe.session], has_more: true }),
    () => Response.json({ data: [{ ...stripe.session, id: 'cs_test_Contradiction' }], has_more: false }),
    () => Response.json({ data: [stripe.session], has_more: false })
  ];
  for (const [index, page] of cases.entries()) {
    stripe.listPage = page;
    if (index === cases.length - 1) stripe.session.currency = 'usd';
    await cron();
    const row = db.prepare('SELECT * FROM judges').get();
    assert.equal(row.status, 'pending_payment');
    assert.equal(row.stripe_session_id, null);
    assert.ok(row.resume_token_hash && row.vehicle);
    const lists = stripe.lists.length;
    await cron();
    assert.equal(stripe.lists.length, lists);
    clock += 15 * 60 * 1000;
  }
  assert.equal(stripe.creation.length, 1);
  assert.equal(stripe.expire, 0);
});

test('Cron expires unpaid Stripe Sessions and keeps the JUDGE when payment wins the race', async t => {
  for (const scenario of ['naturally_expired', 'open', 'paid', 'pay_on_expire', 'concurrent_webhook', 'unknown']) {
    await t.test(scenario, async t => {
      const { db, stripe, create, call, sendWebhook, cron } = fixture(t);
      let clock = Date.now();
      t.mock.method(Date, 'now', () => clock);
      if (scenario === 'paid') stripe.loseCreationResponse = true;
      await create();
      const id = db.prepare('SELECT judge_id FROM judges').get().judge_id;
      const base = `/api/judges/${id}`;
      clock += 30 * 60 * 1000;
      if (scenario === 'naturally_expired') stripe.session.status = 'expired';
      if (scenario === 'paid') {
        Object.assign(stripe.session, { status: 'complete', payment_status: 'paid', payment_intent: 'pi_mock' });
        stripe.listPage = () => Response.json({ data: [stripe.session], has_more: false });
      }
      if (scenario === 'pay_on_expire') stripe.payOnExpire = true;
      let webhookResult, verifyResult;
      if (scenario === 'concurrent_webhook') {
        stripe.payOnExpire = true;
        stripe.onExpire = async () => {
          Object.assign(stripe.session, { status: 'complete', payment_status: 'paid', payment_intent: 'pi_mock' });
          webhookResult = await sendWebhook();
          verifyResult = await call(base + '/payment/verify');
        };
      }
      if (scenario === 'unknown') stripe.session.payment_intent = { id: 'pi_unknown', status: 'processing' };
      const reads = stripe.reads;
      assert.equal((await call(base, { method: 'GET' })).data.payment_state, 'expiration_pending');
      assert.equal(stripe.reads, reads);
      await Promise.all([cron(), cron()]);
      if (scenario === 'concurrent_webhook') {
        assert.equal(webhookResult?.status, 200);
        assert.equal(verifyResult?.data.status, 'paid');
      }
      const row = db.prepare('SELECT * FROM judges').get();
      if (['paid', 'pay_on_expire', 'concurrent_webhook'].includes(scenario)) {
        assert.equal(row.status, 'paid');
        assert.equal(row.stripe_payment_intent_id, 'pi_mock');
        assert.equal(row.expires_at, row.paid_at + 86400);
        assert.ok(row.resume_token_hash);
        assert.equal((await sendWebhook()).status, 200);
        assert.equal(db.prepare('SELECT paid_at FROM judges').get().paid_at, row.paid_at);
      } else if (scenario === 'unknown') {
        assert.equal(row.status, 'pending_payment');
        assert.ok(row.resume_token_hash);
      } else {
        assert.equal(row.status, 'expired');
        assert.equal(row.expired_reason, 'pending_payment_timeout');
        assert.equal(row.resume_token_hash, null);
        assert.equal(row.vehicle, null);
        assert.equal(row.payment_reconcile_after, 0);
        assert.equal(row.stripe_creation_params, null);
        assert.ok(row.stripe_session_id && row.request_id_hmac);
      }
      assert.equal(stripe.expire, ['open', 'pay_on_expire', 'concurrent_webhook'].includes(scenario) ? 1 : 0);
      assert.equal(stripe.creation.length, 1);
    });
  }
});

test('Cron recovers stale judgments and prunes retention without browser access', async t => {
  const { db, create, cron, stripe } = fixture(t);
  const created = await create();
  const original = created.data.judge_id;
  const at = Math.floor(Date.now() / 1000);
  t.mock.method(Date, 'now', () => at * 1000);
  const old = db.prepare("SELECT unixepoch(?, 'unixepoch', '-2 years') AS cutoff").get(at).cutoff;
  const seed = db.prepare(`
    INSERT INTO judges (judge_id, request_id_hmac, request_id_hmac_key_version, status, created_at,
      stripe_account_id, stripe_api_version, stripe_livemode, resume_token_hash, vehicle,
      expires_at, processing_attempt_id, processing_started_at, comment_status, comment_started_at,
      complete_retry_token_hash, completed_at, expired_at, canceled_at)
    VALUES (?, ?, 1, ?, ?, 'acct_testAccount', '2026-03-25.dahlia', 0, 'auth', 'vehicle',
      ?, 'attempt', ?, ?, ?, ?, ?, ?, ?)
  `);
  function add(id, status, expires = null, { processing = null, comment = null, hash = null, ended = null } = {}) {
    seed.run(id, id, status, at - 3000, expires, processing, comment === null ? null : 'pending', comment, hash,
      status === 'completed' ? ended : null, status === 'expired' ? ended : null, status === 'canceled' ? ended : null);
  }
  add('young-attempt', 'processing', at - 1, { processing: at - 20 });
  add('recover-attempt', 'processing', at + 1, { processing: at - 21 });
  add('expire-attempt', 'processing', at, { processing: at - 21 });
  add('expire-paid', 'paid', at);
  add('expire-retry', 'retryable', at);
  add('expire-result', 'result_ready', at, { comment: at - 15 });
  add('recover-comment', 'result_ready', at + 1, { comment: at - 15 });
  add('young-comment', 'result_ready', at + 1, { comment: at - 14 });
  add('fresh-completion', 'completed', null, { hash: 'retry', ended: at - 86399 });
  add('old-completion', 'completed', null, { hash: 'retry', ended: at - 86400 });
  for (const status of ['completed', 'expired', 'canceled']) {
    add(`remove-${status}`, status, null, { ended: old });
    add(`retain-${status}`, status, null, { ended: old + 1 });
  }

  await cron();
  const lookup = db.prepare('SELECT * FROM judges WHERE judge_id = ?');
  assert.equal(lookup.get(original).status, 'pending_payment');
  assert.equal(stripe.reads, 0);
  assert.equal(lookup.get('young-attempt').status, 'processing');
  assert.equal(lookup.get('recover-attempt').status, 'retryable');
  assert.equal(lookup.get('recover-attempt').processing_attempt_id, null);
  for (const id of ['expire-attempt', 'expire-paid', 'expire-retry', 'expire-result']) {
    const row = lookup.get(id);
    assert.equal(row.status, 'expired');
    assert.equal(row.expired_reason, id === 'expire-result' ? 'result_retention_timeout' : 'unfinished_judge_timeout');
    assert.equal(row.resume_token_hash, null);
    assert.equal(row.vehicle, null);
  }
  assert.equal(lookup.get('recover-comment').comment_status, 'failed');
  assert.equal(lookup.get('young-comment').comment_status, 'pending');
  assert.equal(lookup.get('fresh-completion').complete_retry_token_hash, 'retry');
  assert.equal(lookup.get('old-completion').complete_retry_token_hash, null);
  for (const status of ['completed', 'expired', 'canceled']) {
    assert.ok(lookup.get(`retain-${status}`).request_id_hmac);
    assert.equal(lookup.get(`remove-${status}`), undefined);
  }
});

test('Cron conditionally skips an attempt replaced after its initial read', async t => {
  const { db, env, create, cron } = fixture(t);
  await create();
  db.exec(`
    UPDATE judges SET status = 'processing', expires_at = unixepoch() + 300,
      processing_attempt_id = 'original_attempt', processing_started_at = unixepoch() - 40
  `);
  const batch = env.JUDGES_DB.batch;
  env.JUDGES_DB.batch = async statements => {
    const result = await batch(statements);
    if (result[1]?.results[0]?.processing_attempt_id === 'original_attempt') {
      db.exec("UPDATE judges SET processing_attempt_id = 'replacement_attempt'");
    }
    return result;
  };
  await cron();
  assert.deepEqual({ ...db.prepare('SELECT status, processing_attempt_id FROM judges').get() }, {
    status: 'processing', processing_attempt_id: 'replacement_attempt'
  });
});

test('live mode rejects mixed Stripe keys, events, Sessions and D1 rows', async t => {
  const { db, env, stripe, create, call, sendWebhook, cron } = fixture(t);
  env.PAYMENT_MODE = 'live';
  env.STRIPE_SECRET_KEY = 'sk_live_mock';
  assert.equal((await create()).status, 503);
  assert.equal(stripe.creation.length, 0);
  env.STRIPE_PUBLISHABLE_KEY = 'pk_live_mock';
  assert.equal((await call('/api/payment/config', { method: 'GET' })).data.enabled, true);
  assert.equal((await call('/api/judge')).status, 404);

  const created = await create();
  assert.equal(created.status, 200);
  assert.equal(db.prepare('SELECT stripe_livemode FROM judges').get().stripe_livemode, 1);
  const base = `/api/judges/${created.data.judge_id}`;
  stripe.session.payment_status = 'paid';
  stripe.session.status = 'complete';
  assert.equal((await sendWebhook(true, false)).status, 400);
  stripe.session.livemode = false;
  assert.equal((await sendWebhook()).status, 400);
  assert.equal((await call(base + '/payment/verify')).status, 409);
  stripe.session.livemode = true;

  db.prepare('UPDATE judges SET stripe_livemode = 0, expires_at = 1').run();
  assert.equal((await call(base, { method: 'GET' })).status, 404);
  assert.equal((await create()).status, 503);
  assert.equal((await sendWebhook()).status, 409);
  const reads = stripe.reads;
  await cron();
  assert.equal(stripe.reads, reads);

  db.prepare('UPDATE judges SET stripe_livemode = 1').run();
  await cron();
  assert.equal(db.prepare('SELECT status FROM judges').get().status, 'paid');
  assert.equal((await sendWebhook()).status, 200);
});

test('pausing purchases blocks new JUDGE rows and preserves recovery of existing requests', async t => {
  const { db, env, stripe, call, input, create } = fixture(t);
  stripe.loseCreationResponse = true;
  assert.equal((await create()).status, 503);
  const existing = db.prepare('SELECT judge_id FROM judges').get().judge_id;

  env.PAYMENT_PURCHASES_PAUSED = 'true';
  const newInput = { ...input, request_id: randomUUID() };
  assert.deepEqual(await call('/api/judges', { body: newInput }),
    { status: 503, data: { code: 'purchases_paused' } });
  assert.equal(db.prepare('SELECT count(*) AS count FROM judges').get().count, 1);
  assert.equal(stripe.creation.length, 1);
  assert.equal((await create()).data.judge_id, existing);
  const base = `/api/judges/${existing}`;
  assert.equal((await call(base + '/payment/verify')).data.payment_confirmation, 'unpaid');
  assert.equal((await call(base + '/cancel')).data.status, 'canceled');
  assert.equal((await create()).data.code, 'creation_already_terminated');

  env.PAYMENT_PURCHASES_PAUSED = 'false';
  stripe.session = null;
  assert.equal((await call('/api/judges', { body: newInput })).status, 200);
});

// Privacy erasure uses the exact operator SQL against the migrated D1 schema.
async function eraseFixture(db, env, id) {
  const { privacyScope, privacyErasure } = await import('../src/privacy.js');
  db.exec(privacyErasure(privacyScope({ judgeId: id, mode: env.PAYMENT_MODE, account: env.STRIPE_ACCOUNT_ID })));
}

test('privacy erasure fences paid, retryable, result-ready and terminal records without claiming fulfillment', async t => {
  for (const status of ['paid', 'retryable', 'result_ready', 'completed', 'expired', 'canceled']) {
    await t.test(status, async t => {
      const { db, env, create, call, input, cron, stripe } = fixture(t);
      const id = (await create()).data.judge_id;
      const at = Math.floor(Date.now() / 1000);
      db.prepare(`UPDATE judges SET status = ?, paid_at = ?, stripe_payment_intent_id = 'pi_existing',
        jev_result = '{}', comment = 'private', input_assessment = '{}', comment_status = 'succeeded',
        completed_at = ?, expired_at = ?, canceled_at = ?, complete_retry_token_hash = 'private' WHERE judge_id = ?`)
        .run(status, at, status === 'completed' ? at : null, status === 'expired' ? at : null,
          status === 'canceled' ? at : null, id);
      await eraseFixture(db, env, id);
      let row = db.prepare('SELECT * FROM judges').get();
      assert.equal(row.status, status);
      for (const key of ['vehicle', 'usage', 'part', 'part_description', 'intent', 'jev_result', 'comment',
        'input_assessment', 'request_id', 'resume_token_hash', 'complete_retry_token_hash',
        'processing_attempt_id', 'stripe_creation_params', 'stripe_idempotency_key', 'expires_at']) assert.equal(row[key], null, key);
      assert.equal(row.stripe_payment_intent_id, 'pi_existing');
      assert.ok(row.request_id_hmac && row.content_deleted_at && row.deletion_closed_at);
      const original = { ...row };
      await eraseFixture(db, env, id);
      assert.deepEqual({ ...db.prepare('SELECT * FROM judges').get() }, original);
      assert.equal((await call(`/api/judges/${id}`, { method: 'GET' })).status, 404);
      for (const action of ['run', 'complete', 'cancel', 'payment/verify']) {
        assert.equal((await call(`/api/judges/${id}/${action}`, { body: { expected_status: 'paid' } })).status, 404);
      }
      assert.equal((await call('/api/judges', { body: input })).data.code, 'creation_already_terminated');
      await cron();
      row = db.prepare('SELECT * FROM judges').get();
      assert.equal(row.status, status);
      assert.equal(row.vehicle, null);
      assert.equal(stripe.creation.length, 1);
      // Both retention checks must pass; deletion does not extend existing terminal dates.
      db.prepare("UPDATE judges SET deletion_closed_at = unixepoch('now', '-2 years', '-1 day'), completed_at = CASE WHEN completed_at IS NULL THEN NULL ELSE unixepoch('now', '-2 years', '-1 day') END").run();
      await cron();
      assert.equal(db.prepare('SELECT count(*) AS n FROM judges').get().n, 0);
    });
  }
});

test('privacy erasure preserves pending Stripe reconciliation, including missing Session IDs and payment races', async t => {
  for (const scenario of ['unpaid', 'paid', 'pay_on_expire', 'webhook', 'unknown', 'missing', 'missing_paid']) {
    await t.test(scenario, async t => {
      const { db, env, create, cron, stripe, sendWebhook } = fixture(t);
      if (scenario.startsWith('missing')) stripe.loseCreationResponse = true;
      await create();
      const id = db.prepare('SELECT judge_id FROM judges').get().judge_id;
      await eraseFixture(db, env, id);
      assert.equal(db.prepare('SELECT content_deleted_at FROM judges').get().content_deleted_at > 0, true);
      if (['paid', 'webhook', 'missing_paid'].includes(scenario)) Object.assign(stripe.session,
        { payment_status: 'paid', status: 'complete', payment_intent: 'pi_privacy' });
      if (scenario === 'pay_on_expire') stripe.payOnExpire = true;
      if (scenario === 'unknown') stripe.session.payment_intent = { status: 'processing' };
      if (scenario === 'missing_paid') stripe.listPage = () => Response.json({ data: [stripe.session], has_more: false });
      if (scenario === 'webhook') assert.equal((await sendWebhook()).status, 200);
      await cron();
      const row = db.prepare('SELECT * FROM judges').get();
      assert.equal(row.vehicle, null);
      assert.equal(row.resume_token_hash, null);
      assert.equal(stripe.creation.length, 1);
      if (['unknown', 'missing'].includes(scenario)) {
        assert.equal(row.status, 'pending_payment');
        assert.equal(row.deletion_closed_at, null);
        assert.equal(row.stripe_creation_params, null);
      } else {
        assert.equal(row.status, ['paid', 'webhook', 'missing_paid', 'pay_on_expire'].includes(scenario) ? 'paid' : 'expired');
        assert.ok(row.deletion_closed_at);
        assert.equal(row.stripe_creation_params, null);
        assert.equal(row.expires_at, null);
        if (row.status === 'paid') assert.ok(row.stripe_payment_intent_id);
        assert.equal((await sendWebhook()).status, 200);
      }
    });
  }
});

test('privacy erasure discards delayed Jev/OpenAI responses and never starts the next AI call', async t => {
  for (const stage of ['before_jev', 'jev', 'openai']) {
    await t.test(stage, async t => {
      const { db, env, create, call, background } = fixture(t);
      env.TYPESAFE_API_KEY = 'jev_test';
      env.OPENAI_API_KEY = 'openai_test';
      const id = (await create()).data.judge_id;
      db.prepare("UPDATE judges SET status = 'paid', paid_at = unixepoch(), expires_at = unixepoch() + 86400").run();
      let release, received;
      const inFlight = new Promise(resolve => { received = resolve; });
      const held = new Promise(resolve => { release = resolve; });
      const aiCalls = [];
      t.mock.method(globalThis, 'fetch', async url => {
        const api = new URL(url).pathname;
        aiCalls.push(api);
        if ((stage === 'jev' && api === '/v1/systemone') || (stage === 'openai' && api === '/v1/responses')) {
          received();
          await held;
        }
        return api === '/v1/systemone' ? Response.json({ answers }) : Response.json({
          output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
            comment: 'private', input_assessment: { has_caution: false, note: '' }
          }) }] }]
        });
      });
      if (stage === 'before_jev') await eraseFixture(db, env, id);
      await call(`/api/judges/${id}/run`, { body: { expected_status: 'paid' } });
      if (stage !== 'before_jev') {
        await inFlight;
        await eraseFixture(db, env, id);
        release();
      }
      await Promise.all(background);
      const row = db.prepare('SELECT * FROM judges').get();
      assert.equal(row.jev_result, null);
      assert.equal(row.comment, null);
      assert.equal(row.processing_attempt_id, null);
      assert.equal(aiCalls.length, stage === 'before_jev' ? 0 : stage === 'jev' ? 1 : 2);
      assert.equal((await call(`/api/judges/${id}`, { method: 'GET' })).status, 404);
    });
  }
});


test('privacy erasure during in-flight checkout creation never returns a checkout secret or creates a replacement', async t => {
  const { db, env, stripe, create, cron, input, call } = fixture(t);
  stripe.onCreate = async () => {
    const id = db.prepare('SELECT judge_id FROM judges').get().judge_id;
    await eraseFixture(db, env, id);
  };
  const response = await create();
  assert.equal(response.data.code, 'creation_already_terminated');
  assert.equal(response.data.checkout, undefined);
  await cron();
  const row = db.prepare('SELECT * FROM judges').get();
  assert.equal(row.status, 'expired');
  assert.ok(row.deletion_closed_at);
  assert.equal(row.vehicle, null);
  assert.equal((await call('/api/judges', { body: input })).data.code, 'creation_already_terminated');
  assert.equal(stripe.creation.length, 1);
});


test('pausing TypeSafe stops all AI requests, preserves the payment and resumes the same JUDGE on explicit retry', async t => {
  const f = fixture(t);
  const { db, env, call, background, stripe } = f;
  const base = await pay(f);
  const before = db.prepare('SELECT * FROM judges').get();
  env.TYPESAFE_API_KEY = 'jev_test';
  env.OPENAI_API_KEY = 'openai_test';
  env.TYPESAFE_REQUESTS_PAUSED = 'true';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(new URL(url).pathname);
    if (new URL(url).pathname === '/v1/systemone') return Response.json({ answers });
    assert.equal(new URL(url).pathname, '/v1/responses');
    return Response.json({ status: 'completed', output: [{ type: 'message', role: 'assistant',
      content: [{ type: 'output_text', text: JSON.stringify({ comment: 'test comment', input_assessment: { has_caution: false, note: '' } }) }] }] });
  });
  assert.equal((await call(base + '/run', { body: { expected_status: 'paid' } })).status, 202);
  await Promise.all(background);
  assert.deepEqual(calls, []);
  const paused = db.prepare('SELECT * FROM judges').get();
  assert.equal(paused.status, 'retryable');
  assert.equal(paused.paid_at, before.paid_at);
  assert.equal(paused.expires_at, before.expires_at);
  assert.equal(paused.stripe_payment_intent_id, before.stripe_payment_intent_id);
  assert.equal(paused.vehicle, before.vehicle);
  assert.equal((await call(base, { method: 'GET' })).data.status, 'retryable');
  assert.equal((await call(base + '/run', { body: { expected_status: 'paid' } })).data.status, 'retryable');
  assert.deepEqual(calls, []);
  env.TYPESAFE_REQUESTS_PAUSED = 'false';
  assert.equal((await call(base + '/run', { body: { expected_status: 'retryable' } })).status, 202);
  await Promise.all(background);
  assert.deepEqual(calls, ['/v1/systemone', '/v1/responses']);
  const result = (await call(base, { method: 'GET' })).data;
  assert.equal(result.status, 'result_ready');
  assert.equal(result.comment_status, 'succeeded');
  assert.equal(result.judge_id, before.judge_id);
  assert.equal(stripe.creation.length, 1);
});

test('pausing OpenAI skips comments but preserves delivery; clearing the switch restores future calls', async t => {
  for (const paused of [true, false]) {
    await t.test(String(paused), async t => {
      const f = fixture(t);
      const { env, call, background } = f;
      const base = await pay(f, true);
      env.TYPESAFE_API_KEY = 'jev_test';
      env.OPENAI_API_KEY = 'openai_test';
      if (paused) env.OPENAI_REQUESTS_PAUSED = 'true';
      const calls = [];
      t.mock.method(globalThis, 'fetch', async url => {
        calls.push(new URL(url).pathname);
        return new URL(url).pathname === '/v1/systemone' ? Response.json({ answers }) : Response.json({ status: 'completed',
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({
            comment: 'test comment', input_assessment: { has_caution: false, note: '' }
          }) }] }] });
      });
      await call(base + '/run', { body: { expected_status: 'paid' } });
      await Promise.all(background);
      const result = (await call(base, { method: 'GET' })).data;
      assert.equal(result.status, 'result_ready');
      assert.equal(result.comment_status, paused ? 'failed' : 'succeeded');
      assert.deepEqual(calls, paused ? ['/v1/systemone'] : ['/v1/systemone', '/v1/responses']);
      assert.equal((await call(base + '/complete')).data.status, 'completed');
    });
  }
});
