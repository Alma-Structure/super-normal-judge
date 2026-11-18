const endpoint = '/api/judge';
const axes = [
  ['original_character', 'Original character'],
  ['daily_usability', 'Daily usability'],
  ['performance_balance', 'Performance balance'],
  ['overall_integration', 'Overall integration']
];

// Jev's raw scores remain 0–3; factor.score is only the UI's 0–100 value.
export function mapJevResult(data) {
  const factors = axes.map(([id, label]) => {
    const answer = data?.answers?.[id];
    const rawScore = answer?.score;
    if (answer?.type !== 'score' || typeof rawScore !== 'number' ||
        !Number.isFinite(rawScore) || rawScore < 0 || rawScore > 3) {
      throw new Error('判定結果の形式が正しくありません。もう一度お試しください。');
    }
    return { id, label, rawScore, score: Math.round(rawScore / 3 * 100) };
  });
  return {
    source: 'jev',
    score: Math.round(factors.reduce((sum, factor) => sum + factor.rawScore, 0) / 12 * 100),
    factors
  };
}

export async function judgeModification(input) {
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(70000)
    });
  } catch {
    throw new Error('判定サービスに接続できませんでした。接続とローカルサーバーの起動を確認してください。');
  }
  if (!response.ok) {
    if (response.status === 429) {
      throw new Error('判定回数の上限に達しました。1分ほど待ってから再度お試しください。');
    }
    throw new Error(response.status === 400
      ? '入力内容を確認してください。5項目すべての入力が必要です。'
      : `判定サービスでエラーが発生しました（${response.status}）。時間をおいて再度お試しください。`);
  }
  let data;
  try { data = await response.json(); } catch {
    throw new Error('判定結果を読み取れませんでした。もう一度お試しください。');
  }
  return { ...mapJevResult(data), explanation: data.explanation };
}

const activeKey = 'super-normal-judge-active-v01';

export async function paymentEnabled() {
  const response = await fetch('/api/payment/config', { cache: 'no-store' });
  if (!response.ok) throw new Error('決済設定を確認できませんでした。ページを再読み込みしてください。');
  return (await response.json()).enabled === true;
}

export function readActiveJudge() {
  const saved = localStorage.getItem(activeKey);
  return saved === null ? null : JSON.parse(saved);
}

function withActiveLock(operation) {
  if (!globalThis.isSecureContext || typeof navigator.locks?.request !== 'function') {
    throw new Error('安全に決済を開始できないブラウザです。対応ブラウザで開いてください。');
  }
  return navigator.locks.request(activeKey, { mode: 'exclusive' }, lock => {
    if (!lock) throw new Error('決済の排他制御を取得できませんでした。');
    return operation();
  });
}

export function prepareActiveJudge(input) {
  return withActiveLock(() => {
    const existing = readActiveJudge();
    if (existing) return existing;
    const record = {
      request_id: crypto.randomUUID(),
      resume_token: Array.from(crypto.getRandomValues(new Uint8Array(32)),
        byte => byte.toString(16).padStart(2, '0')).join(''),
      ...input
    };
    localStorage.setItem(activeKey, JSON.stringify(record));
    return record;
  });
}

export function rememberJudgeId(record, judgeId) {
  return withActiveLock(() => {
    const current = readActiveJudge();
    if (current?.request_id !== record.request_id || (current.judge_id && current.judge_id !== judgeId)) {
      throw new Error('別のタブでJUDGEの状態が変わりました。ページを再読み込みしてください。');
    }
    if (!current.judge_id) localStorage.setItem(activeKey, JSON.stringify({ ...current, judge_id: judgeId }));
    return { ...current, judge_id: judgeId };
  });
}

export function rememberCompletion(record, saveHistory) {
  return withActiveLock(() => {
    const current = readActiveJudge();
    if (current?.request_id !== record.request_id || current.judge_id !== record.judge_id) {
      throw new Error('別のタブでJUDGEの状態が変わりました。ページを再読み込みしてください。');
    }
    if (current.completion_pending) return true;
    if (saveHistory && !saveHistory()) return false;
    localStorage.setItem(activeKey, JSON.stringify({ ...current, completion_pending: true }));
    return true;
  });
}

export function clearActiveJudge(record) {
  return withActiveLock(() => {
    if (readActiveJudge()?.request_id === record.request_id) localStorage.removeItem(activeKey);
  });
}

export async function paymentRequest(record, action, expectedStatus) {
  const creation = action === 'create';
  const path = creation ? '/api/judges' :
    `/api/judges/${encodeURIComponent(record.judge_id)}${action === 'status' ? '' : `/${action}`}`;
  const response = await fetch(path, {
    method: action === 'status' ? 'GET' : 'POST',
    headers: {
      ...(!creation ? { Authorization: `Bearer ${record.resume_token}` } : {}),
      ...(creation || action === 'run' ? { 'Content-Type': 'application/json' } : {})
    },
    body: creation ? JSON.stringify(record) :
      action === 'run' ? JSON.stringify({ expected_status: expectedStatus }) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(25000)
  });
  const data = await response.json();
  if (!response.ok && data.code !== 'session_reconciliation_pending') {
    const messages = {
      creation_already_terminated: 'このJUDGEは終了済みです。終了状態の確認についてお問い合わせください。',
      purchases_paused: '現在、新規購入を一時停止しています。受付再開後に同じ画面から再確認してください。',
      judge_unavailable: 'JUDGEの状態を確認できません。JUDGE IDを添えてお問い合わせください。',
      rate_limited: '操作回数の上限に達しました。1分ほど待ってから再開してください。'
    };
    const error = new Error(messages[data.code] ?? 'JUDGEの状態を確認できませんでした。同じJUDGEを再開してください。');
    error.code = data.code;
    if (response.status === 429) error.retryAfter = (Number(response.headers.get('Retry-After')) || 60) * 1000;
    throw error;
  }
  return data;
}

let stripeScript;
export function loadStripe() {
  if (typeof window.Stripe === 'function') return Promise.resolve(window.Stripe);
  stripeScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://js.stripe.com/dahlia/stripe.js';
    script.addEventListener('load', () => resolve(window.Stripe), { once: true });
    script.addEventListener('error', () => {
      script.remove();
      reject(new Error('決済画面を読み込めませんでした。'));
    }, { once: true });
    document.head.append(script);
  }).catch(error => {
    stripeScript = null;
    throw error;
  });
  return stripeScript;
}
