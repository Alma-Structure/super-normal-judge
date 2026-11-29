import { clearContent, completeJudgment, day, getJudge, judgmentState, now,
  refreshJudgment, startJudgment } from './lifecycle.js';

const fields = ['vehicle', 'usage', 'part', 'partDescription', 'intent'];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const tokenPattern = /^[0-9a-f]{64}$/;
const sessionIdPattern = /^cs_(?:test|live)_[a-zA-Z0-9]+$/;
const terminal = new Set(['completed', 'expired', 'canceled']);
const encoder = new TextEncoder();
const minute = 60;
const reconciliationDelay = 15 * minute;
const response = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
const error = (code, status) => response({ code }, status);
const reconcile = row => response({
  code: 'session_reconciliation_pending', ...(row ? { judge_id: row.judge_id } : {})
}, 409);

function hex(buffer) {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function tokenHash(token) {
  return hex(await crypto.subtle.digest('SHA-256', encoder.encode(token)));
}

function sameHash(left, right) {
  if (!left || !right || left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}

async function rateLimit(limiter, key) {
  if (!key || !limiter) return error('payment_unavailable', 503);
  const { success } = await limiter.limit({ key });
  if (success === true) return null;
  if (success === false) return response({ code: 'rate_limited' }, 429, { 'Retry-After': '60' });
  return error('payment_unavailable', 503);
}

function state(row) {
  if (row.deletion_requested_at != null) return { judge_id: row.judge_id, code: 'judge_unavailable' };
  const result = { judge_id: row.judge_id, status: row.status };
  if (row.status === 'pending_payment') {
    result.expires_at = row.expires_at;
    if (now() >= row.expires_at) result.payment_state = 'expiration_pending';
    else if (!row.stripe_session_id && now() >= row.created_at + 14 * minute) {
      result.payment_state = 'session_reconciliation_pending';
    } else {
      result.payment_state = row.stripe_session_id ? 'checkout_available' : 'checkout_preparing';
    }
  }
  return { ...result, ...judgmentState(row) };
}

export function paidMode(env) {
  return env.PAYMENT_MODE === 'test' || env.PAYMENT_MODE === 'live';
}

export function stripeMode(env) {
  return Number(env.PAYMENT_MODE === 'live');
}

function rowMatchesStripe(env, row) {
  return row?.stripe_livemode === stripeMode(env) && row.stripe_account_id === env.STRIPE_ACCOUNT_ID;
}

function sessionMatchesMode(id, live) {
  return typeof id === 'string' && sessionIdPattern.test(id) && id.startsWith(live ? 'cs_live_' : 'cs_test_');
}

function stripeConfigured(env) {
  const mode = env.PAYMENT_MODE;
  return /^acct_[A-Za-z0-9]+$/.test(env.STRIPE_ACCOUNT_ID) &&
    /^\d{4}-\d{2}-\d{2}\.[a-z]+$/.test(env.STRIPE_API_VERSION) &&
    env.STRIPE_SECRET_KEY?.startsWith(`sk_${mode}_`) &&
    env.STRIPE_PUBLISHABLE_KEY?.startsWith(`pk_${mode}_`) &&
    /^whsec_/.test(env.STRIPE_WEBHOOK_SECRET) && tokenPattern.test(env.JUDGE_REQUEST_HMAC_SECRET);
}

class StripeError extends Error {
  constructor(status) {
    super('Stripe request failed');
    this.status = status;
  }
}

async function stripe(env, path, { method = 'GET', params, key, version = env.STRIPE_API_VERSION, deadline } = {}) {
  const headers = { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'Stripe-Version': version };
  if (params) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (key) headers['Idempotency-Key'] = key;
  const remaining = deadline ? deadline - Date.now() : 10000;
  if (remaining <= 0) throw new Error('Stripe reconciliation timed out');
  const result = await fetch(`https://api.stripe.com/v1/${path}`, {
    method, headers, body: params, redirect: 'manual', signal: AbortSignal.timeout(Math.min(10000, remaining))
  });
  if (!result.ok) throw new StripeError(result.status);
  return result.json();
}

function checkSession(row, session) {
  const params = new URLSearchParams(row.stripe_creation_params);
  return sessionMatchesMode(session?.id, row.stripe_livemode) &&
    (!row.stripe_session_id || row.stripe_session_id === session.id) &&
    session.client_reference_id === row.judge_id && session.livemode === Boolean(row.stripe_livemode) &&
    session.mode === 'payment' && session.ui_mode === (row.deletion_requested_at != null ? 'elements' : params.get('ui_mode')) &&
    session.amount_total === 100 && session.currency === 'jpy' &&
    session.expires_at === row.created_at + 45 * minute;
}

function isOpenUnpaid(session) {
  const intent = session.payment_intent;
  return session.status === 'open' && session.payment_status === 'unpaid' &&
    (intent === null || ['requires_payment_method', 'canceled'].includes(intent?.status));
}

function getSession(env, row, id = row.stripe_session_id, expandPayment = false, deadline) {
  if (!rowMatchesStripe(env, row) || !sessionMatchesMode(id, row.stripe_livemode)) {
    throw new Error('Invalid Stripe session reference');
  }
  const query = expandPayment ? '?expand%5B%5D=payment_intent' : '';
  return stripe(env, `checkout/sessions/${id}${query}`, { version: row.stripe_api_version, deadline });
}

async function bindSession(db, row, id) {
  await db.prepare(`
    UPDATE judges SET stripe_session_id = ?
    WHERE judge_id = ? AND status = 'pending_payment' AND stripe_session_id IS NULL
  `).bind(id, row.judge_id).run();
  return getJudge(db, row.judge_id);
}

async function applyPayment(db, row, session) {
  const paidAt = now();
  await db.prepare(`
    UPDATE judges SET status = 'paid', paid_at = ?,
      stripe_session_id = ?, stripe_payment_intent_id = ?, payment_reconcile_after = 0,
      deletion_closed_at = CASE WHEN deletion_requested_at IS NOT NULL
        THEN COALESCE(deletion_closed_at, ?) ELSE deletion_closed_at END,
      stripe_creation_params = CASE WHEN deletion_requested_at IS NOT NULL THEN NULL ELSE stripe_creation_params END,
      stripe_idempotency_key = CASE WHEN deletion_requested_at IS NOT NULL THEN NULL ELSE stripe_idempotency_key END,
      expires_at = CASE WHEN deletion_requested_at IS NOT NULL THEN NULL ELSE ? END
    WHERE judge_id = ? AND status = 'pending_payment'
      AND (stripe_session_id IS NULL OR stripe_session_id = ?)
  `).bind(paidAt, session.id,
    typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id ?? null, paidAt, paidAt + day,
    row.judge_id, session.id).run();
  return getJudge(db, row.judge_id);
}

async function findSession(env, row) {
  const deadline = Date.now() + 20000;
  const options = { version: row.stripe_api_version, deadline };
  if (!rowMatchesStripe(env, row)) return null;
  const account = await stripe(env, 'account', options);
  if (account.id !== row.stripe_account_id) return null;

  // Allow for Stripe clock skew and delayed processing of the original request.
  const query = new URLSearchParams({
    'created[gte]': String(Math.max(0, row.created_at - 5 * minute)),
    'created[lte]': String(row.created_at + 50 * minute),
    limit: '100'
  });
  const seen = new Set();
  let candidate;
  for (;;) {
    const page = await stripe(env, `checkout/sessions?${query}`, options);
    if (!Array.isArray(page.data) || typeof page.has_more !== 'boolean') return null;
    for (const session of page.data) {
      if (!sessionMatchesMode(session?.id, row.stripe_livemode) || seen.has(session.id)) return null;
      seen.add(session.id);
      if (session.client_reference_id === row.judge_id) {
        if (candidate) return null;
        candidate = session.id;
      }
    }
    if (!page.has_more) break;
    if (!page.data.length) return null;
    query.set('starting_after', page.data.at(-1).id);
  }
  return candidate ? getSession(env, row, candidate, true, deadline) : null;
}

function claimPaymentCheck(db, row, at, delay) {
  return db.prepare(`
    UPDATE judges SET payment_reconcile_after = ?
    WHERE judge_id = ? AND status = 'pending_payment' AND payment_reconcile_after <= ?
    RETURNING *
  `).bind(at + delay, row.judge_id, at).first();
}

async function recoverCheckout(env, row) {
  const at = now();
  row = await claimPaymentCheck(env.JUDGES_DB, row, at, minute);
  if (!row || at >= row.expires_at) return null;
  try {
    return row.stripe_session_id ? await getSession(env, row, row.stripe_session_id, true) :
      await findSession(env, row);
  } catch {
    return null;
  }
}

function expireSession(env, row, session, key) {
  return stripe(env, `checkout/sessions/${session.id}/expire`, {
    method: 'POST', key, version: row.stripe_api_version
  });
}

async function reconcileExpiredPayment(env, candidate, at) {
  const db = env.JUDGES_DB;
  const row = await claimPaymentCheck(db, candidate, at, reconciliationDelay);
  if (!row || row.expires_at > at) return;
  let session = row.stripe_session_id ? await getSession(env, row, row.stripe_session_id, true) :
    await findSession(env, row);
  if (!session || !checkSession(row, session)) return;
  const current = await bindSession(db, row, session.id);
  if (current.status !== 'pending_payment' || current.stripe_session_id !== session.id) return;

  if (isOpenUnpaid(session)) {
    try {
      session = await expireSession(env, current, session, `expire-checkout:${row.judge_id}`);
    } catch {
      session = await getSession(env, current, current.stripe_session_id, true);
    }
  }
  if (!checkSession(current, session)) return;
  if (session.payment_status === 'paid') {
    await applyPayment(db, current, session);
  } else if (session.status === 'expired' && session.payment_status === 'unpaid') {
    await db.prepare(`
      UPDATE judges SET status = 'expired', expired_at = ?, expired_reason = CASE WHEN deletion_requested_at IS NOT NULL
        THEN 'privacy_request_unpaid' ELSE 'pending_payment_timeout' END,
        ${clearContent}
      WHERE judge_id = ? AND status = 'pending_payment' AND stripe_session_id = ? AND expires_at <= ?
    `).bind(now(), row.judge_id, session.id, at).run();
  }
}

export async function reconcileExpiredPayments(env, at) {
  if (!stripeConfigured(env)) throw new Error('Stripe reconciliation is not configured');
  const { results } = await env.JUDGES_DB.prepare(`
    SELECT judge_id FROM judges
    WHERE status = 'pending_payment' AND stripe_livemode = ? AND stripe_account_id = ?
      AND MAX(expires_at, payment_reconcile_after) <= ?
    ORDER BY MAX(expires_at, payment_reconcile_after) LIMIT 4
  `).bind(stripeMode(env), env.STRIPE_ACCOUNT_ID, at).all();
  // Each row is claimed before Stripe access. Transient failures leave it due for a later run.
  await Promise.allSettled(results.map(row => reconcileExpiredPayment(env, row, at)));
}

async function create(request, env) {
  const limited = await rateLimit(env.JUDGE_RATE_LIMITER, request.headers.get('CF-Connecting-IP')?.trim());
  if (limited) return limited;
  const input = await request.json().catch(() => null);
  if (!input || typeof input.request_id !== 'string' || !uuid.test(input.request_id) ||
      typeof input.resume_token !== 'string' || !tokenPattern.test(input.resume_token) ||
      fields.some(field => typeof input[field] !== 'string' || !input[field].trim())) {
    return error('invalid_creation_request', 400);
  }

  const db = env.JUDGES_DB;
  const key = await hmacKey(env.JUDGE_REQUEST_HMAC_SECRET);
  const requestHash = hex(await crypto.subtle.sign('HMAC', key,
    encoder.encode(`judge-creation:v1:${input.request_id}`)));
  const hash = await tokenHash(input.resume_token);
  const judgeId = crypto.randomUUID();
  const createdAt = now();
  const params = new URLSearchParams({
    client_reference_id: judgeId,
    ui_mode: 'elements',
    mode: 'payment',
    expires_at: String(createdAt + 45 * minute),
    'adaptive_pricing[enabled]': 'false',
    'payment_method_types[0]': 'card',
    'line_items[0][price_data][currency]': 'jpy',
    'line_items[0][price_data][unit_amount]': '100',
    'line_items[0][price_data][product_data][name]': 'SUPER NORMAL JUDGE',
    'line_items[0][quantity]': '1'
  });
  const purchasesPaused = env.PAYMENT_PURCHASES_PAUSED === 'true';
  if (!purchasesPaused) {
    await db.prepare(`
      INSERT INTO judges (
        judge_id, request_id, request_id_hmac, request_id_hmac_key_version, resume_token_hash,
        status, vehicle, usage, part, part_description, intent, created_at, expires_at,
        stripe_creation_params, stripe_idempotency_key, stripe_account_id, stripe_api_version, stripe_livemode
      ) VALUES (?, ?, ?, 1, ?, 'pending_payment', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (request_id_hmac_key_version, request_id_hmac) DO NOTHING
    `).bind(judgeId, input.request_id, requestHash, hash, ...fields.map(field => input[field]),
      createdAt, createdAt + 30 * minute, params.toString(), `checkout-session:${judgeId}`,
      env.STRIPE_ACCOUNT_ID, env.STRIPE_API_VERSION, stripeMode(env)).run();
  }
  let row = await db.prepare(`
    SELECT * FROM judges WHERE request_id_hmac_key_version = 1 AND request_id_hmac = ?
  `).bind(requestHash).first();
  if (!row && purchasesPaused) return error('purchases_paused', 503);
  if (!rowMatchesStripe(env, row)) return error('payment_unavailable', 503);
  if (row.deletion_requested_at != null || terminal.has(row.status)) return error('creation_already_terminated', 409);
  if (!sameHash(hash, row.resume_token_hash) || fields.some(field =>
    input[field] !== row[field === 'partDescription' ? 'part_description' : field])) {
    return error('creation_conflict', 409);
  }
  if (row.status !== 'pending_payment' || now() >= row.expires_at) {
    row = await refreshJudgment(db, row);
    return terminal.has(row.status) ? error('creation_already_terminated', 409) : response(state(row));
  }

  let session;
  if (row.stripe_session_id) {
    session = await getSession(env, row, row.stripe_session_id, true);
  } else if (now() >= row.created_at + 14 * minute) {
    session = await recoverCheckout(env, row);
  } else {
    const account = await stripe(env, 'account', { version: row.stripe_api_version });
    if (account.id !== row.stripe_account_id) return reconcile(row);
    if ((await getJudge(db, row.judge_id)).deletion_requested_at != null) return error('creation_already_terminated', 409);
    if (now() >= row.created_at + 14 * minute) return reconcile(row);
    try {
      session = await stripe(env, 'checkout/sessions', {
        method: 'POST', params: row.stripe_creation_params, key: row.stripe_idempotency_key,
        version: row.stripe_api_version
      });
    } catch (failure) {
      if (!(failure instanceof StripeError) || [409, 429].includes(failure.status)) throw failure;
      session = await recoverCheckout(env, row);
    }
  }
  if (!session || !checkSession(row, session)) return reconcile(row);
  if (session.payment_status === 'paid') {
    row = await applyPayment(db, row, session);
  } else {
    row = await bindSession(db, row, session.id);
  }
  if (row.deletion_requested_at != null || terminal.has(row.status)) return error('creation_already_terminated', 409);
  if (row.stripe_session_id !== session.id) return reconcile(row);
  if (row.status !== 'pending_payment' || now() >= row.expires_at) {
    row = await refreshJudgment(db, row);
    return terminal.has(row.status) ? error('creation_already_terminated', 409) : response(state(row));
  }
  if (!isOpenUnpaid(session) || !session.client_secret) return reconcile(row);
  return response({
    ...state(row), checkout: { client_secret: session.client_secret, publishable_key: env.STRIPE_PUBLISHABLE_KEY }
  });
}

async function paymentAction(env, row, action) {
  if (row.status !== 'pending_payment') return response(state(row));
  if (!row.stripe_session_id) return reconcile();
  const session = await getSession(env, row, row.stripe_session_id, true);
  if (!checkSession(row, session)) return reconcile();
  if (session.payment_status === 'paid') return response(state(await applyPayment(env.JUDGES_DB, row, session)));
  if (action === 'payment/verify') {
    const current = await getJudge(env.JUDGES_DB, row.judge_id);
    if (current.deletion_requested_at != null) return error('judge_unavailable', 404);
    const view = state(current);
    if (view.payment_state === 'checkout_available' && isOpenUnpaid(session)) {
      return response({ ...view, payment_confirmation: 'unpaid' });
    }
    if (view.payment_state === 'checkout_available') return reconcile();
    return response(view);
  }
  if (!isOpenUnpaid(session)) return reconcile();

  let expired;
  try {
    expired = await expireSession(env, row, session, `cancel-checkout:${row.judge_id}`);
  } catch {
    const latest = await getSession(env, row);
    if (checkSession(row, latest) && latest.payment_status === 'paid') {
      return response(state(await applyPayment(env.JUDGES_DB, row, latest)));
    }
    return reconcile();
  }
  if (!checkSession(row, expired) || expired.status !== 'expired' || expired.payment_status !== 'unpaid') {
    return reconcile();
  }
  await env.JUDGES_DB.prepare(`
    UPDATE judges SET status = 'canceled', canceled_at = ?, ${clearContent}
    WHERE judge_id = ? AND status = 'pending_payment' AND stripe_session_id = ?
  `).bind(now(), row.judge_id, session.id).run();
  return response(state(await getJudge(env.JUDGES_DB, row.judge_id)));
}

async function webhook(request, env) {
  const raw = new Uint8Array(await request.arrayBuffer());
  const signature = request.headers.get('Stripe-Signature') ?? '';
  const parts = signature.split(',');
  const timestamp = parts.find(part => part.startsWith('t='))?.slice(2);
  if (!/^\d+$/.test(timestamp) || Math.abs(now() - Number(timestamp)) > 300) return error('invalid_signature', 400);
  const prefix = encoder.encode(`${timestamp}.`);
  const signed = new Uint8Array(prefix.length + raw.length);
  signed.set(prefix);
  signed.set(raw, prefix.length);
  const key = await hmacKey(env.STRIPE_WEBHOOK_SECRET);
  let verified = false;
  for (const part of parts) {
    const value = part.startsWith('v1=') && part.slice(3);
    if (!tokenPattern.test(value)) continue;
    const bytes = Uint8Array.from(value.match(/../g), pair => parseInt(pair, 16));
    if (await crypto.subtle.verify('HMAC', key, bytes, signed)) {
      verified = true;
      break;
    }
  }
  if (!verified) return error('invalid_signature', 400);
  const event = JSON.parse(new TextDecoder().decode(raw));
  if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) {
    return response({ received: true });
  }
  const candidate = event.data?.object;
  const live = Boolean(stripeMode(env));
  if (event.livemode !== live || candidate?.livemode !== live ||
      (event.account !== undefined && event.account !== env.STRIPE_ACCOUNT_ID) ||
      !uuid.test(candidate?.client_reference_id) || !sessionMatchesMode(candidate?.id, live)) return error('invalid_event', 400);
  const row = await getJudge(env.JUDGES_DB, candidate.client_reference_id);
  if (!row) return response({ received: true });
  if (!rowMatchesStripe(env, row)) return error('session_mismatch', 409);
  if (row.status !== 'pending_payment') return response({ received: true });
  const session = await getSession(env, row, candidate.id);
  if (!checkSession(row, session)) return error('session_mismatch', 409);
  if (session.payment_status === 'paid') await applyPayment(env.JUDGES_DB, row, session);
  return response({ received: true });
}

export async function handlePayment(request, env, pathname, ctx) {
  if (pathname === '/api/payment/config' && request.method === 'GET') {
    return response({ enabled: paidMode(env) });
  }
  if (!paidMode(env)) return error('not_found', 404);
  const match = pathname.match(/^\/api\/judges\/([^/]+)(?:\/(payment\/verify|cancel|run|complete))?$/);
  if (!match && !['/api/judges', '/api/stripe/webhook'].includes(pathname)) return error('not_found', 404);
  const action = match?.[2];
  const method = match && !action ? 'GET' : 'POST';
  if (request.method !== method) return response({ code: 'method_not_allowed' }, 405, { Allow: method });
  if (!env.JUDGES_DB || !stripeConfigured(env)) return error('payment_unavailable', 503);
  try {
    if (pathname === '/api/stripe/webhook') return await webhook(request, env);
    if (pathname === '/api/judges') return await create(request, env);
    const id = match[1];
    const token = request.headers.get('Authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    if (!uuid.test(id) || !token) return error('judge_unavailable', 404);
    const db = env.JUDGES_DB;
    let row = await getJudge(db, id);
    const retryHash = action === 'complete' ? await tokenHash(`judge-completion:v1:${token}`) : null;
    const canReplayCompletion = current => retryHash && current?.status === 'completed' &&
      current.completed_at + day > now() && sameHash(retryHash, current.complete_retry_token_hash);

    if (!rowMatchesStripe(env, row) || row.deletion_requested_at != null ||
        (!sameHash(await tokenHash(token), row.resume_token_hash) && !canReplayCompletion(row))) {
      return error('judge_unavailable', 404);
    }
    const limiter = action ? env.PAYMENT_ACTION_LIMITER : env.JUDGE_STATUS_LIMITER;
    const limited = await rateLimit(limiter, `judge:${id}:${action ?? 'status'}`);
    if (limited) return limited;
    row = await refreshJudgment(db, row);
    if (row.deletion_requested_at != null) return error('judge_unavailable', 404);
    if (action === 'run') {
      const body = await request.json().catch(() => null);
      if (!['paid', 'retryable'].includes(body?.expected_status)) return error('invalid_expected_status', 400);
      const result = await startJudgment(env, ctx, row, body.expected_status);
      return response(state(result.row), result.started ? 202 : 200);
    }
    if (action === 'complete') {
      row = await completeJudgment(db, row, retryHash);
      if (canReplayCompletion(row) || row.status === 'expired') return response(state(row));
      return row.status === 'completed' ? error('judge_unavailable', 404) : error('completion_not_ready', 409);
    }
    return action ? await paymentAction(env, row, action) : response(state(row));
  } catch {
    return error('payment_unavailable', 503);
  }
}
