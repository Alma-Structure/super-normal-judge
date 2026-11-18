import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Exercise the real render functions without a browser dependency or live API.
const fields = Object.fromEntries(['vehicle', 'usage', 'part', 'partDescription', 'intent'].map(name => [name, { value: '' }]));
let markup = '';
const app = {
  get innerHTML() { return markup; },
  set innerHTML(value) {
    markup = value;
    if (value.includes('id="judge-form"')) Object.values(fields).forEach(field => { field.value = ''; });
  },
  focus() {}
};
const handlers = {};
let stored = null;
const context = vm.createContext({
  document: {
    querySelector(selector) {
      if (selector === '#app') return app;
      if (selector === '#car-template') return { innerHTML: '' };
      if (selector === '#judge-form') return { addEventListener() {}, elements: { namedItem: name => fields[name] } };
      if (selector === '#judge-again') return { addEventListener(type, handler) { handlers.again = handler; } };
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener() {}
  },
  window: { scrollTo() {}, location: { origin: 'https://judge.example' } },
  URL,
  localStorage: { getItem() { return stored; }, setItem(key, value) { stored = value; } },
  crypto: { randomUUID() { return 'new-judgment-id'; } },
  FormData: class { constructor(form) { return Object.entries(form); } },
  Intl,
  paymentEnabled: async () => false
});
const source = readFileSync(new URL('../app.js', import.meta.url), 'utf8')
  .replace(/^import \{[\s\S]*?\} from '\.\/judge-api\.mjs';/, '');
vm.runInContext(source, context);
const result = {
  source: 'jev', score: 84, judgedAt: '2026-10-05T00:00:00Z',
  input: { vehicle: '車', part: '部品', usage: '普段乗り' },
  factors: [{ label: 'Original character', rawScore: 2.82, score: 94 }]
};

test('input and ABOUT clarify browser-local history separately from external transmission', () => {
  const historyText = 'このアプリの判定履歴は、ご利用のブラウザ内に保存されます。';
  context.renderInput();
  assert.ok(app.innerHTML.includes(historyText));
  assert.doesNotMatch(app.innerHTML, /判定履歴はこの端末に保存/);
  context.renderAbout();
  assert.ok(app.innerHTML.includes(historyText));
  assert.match(app.innerHTML, /<h2 class="eyebrow">入力情報と履歴について<\/h2>/);
  assert.match(app.innerHTML, /OpenAIへ送信されます。<\/p>\s*<p>このアプリの判定履歴/);
  assert.doesNotMatch(app.innerHTML, /シェアカードには|入力内容・判定結果・判定コメントはこのブラウザ内にのみ/);
});

test('result metadata follows chart, precedes actions and emphasizes part first', () => {
  context.renderResult(result);
  const chart = app.innerHTML.indexOf('class="factors"');
  const metadata = app.innerHTML.indexOf('class="meta"');
  const actions = app.innerHTML.indexOf('class="result-actions"');
  assert.ok(chart < metadata && metadata < actions);
  assert.match(app.innerHTML.slice(metadata, actions), /部品の適合性や取付け後の安全性はメーカーや施工業者にご確認ください/);
  assert.match(app.innerHTML, /<strong class="meta-part">部品<\/strong><br>車<br>普段乗り/);
});

test('true caution is rendered, false caution is hidden, text is escaped', () => {
  context.renderResult({ ...result, explanation: {
    status: 'completed', comment: '<script>unsafe</script>',
    input_assessment: { has_caution: true, note: '<img src=x>' }
  } });
  assert.match(app.innerHTML, /入力情報についての注意/);
  assert.match(app.innerHTML, /&lt;script&gt;unsafe&lt;\/script&gt;/);
  assert.match(app.innerHTML, /&lt;img src=x&gt;/);
  context.renderResult({ ...result, explanation: {
    status: 'completed', comment: '判定コメント本文',
    input_assessment: { has_caution: false, note: '注意事項なし' }
  } });
  assert.match(app.innerHTML, /判定コメント本文/);
  assert.doesNotMatch(app.innerHTML, /assessment-title|注意事項なし/);
});

test('unavailable explanation preserves score, factors and verdict', () => {
  context.renderResult({ ...result, explanation: { status: 'unavailable' } });
  assert.match(app.innerHTML, /84<span>%/);
  assert.match(app.innerHTML, /data-raw-score="2.82"/);
  assert.match(app.innerHTML, /<b>94<\/b>/);
  assert.match(app.innerHTML, /class="result-title">SUPER NORMAL/);
  assert.match(app.innerHTML, /判定コメントを生成できませんでした/);
  assert.doesNotMatch(app.innerHTML, /assessment-title/);
});

test('history round-trip preserves explanation and false caution remains hidden', () => {
  stored = null;
  for (const has_caution of [true, false]) {
    const record = { ...result, id: String(has_caution), explanation: {
      status: 'completed', comment: '保存するコメント', input_assessment: { has_caution, note: '保存する注意' }
    } };
    assert.equal(context.saveResult(record), true);
    const restored = context.readHistory()[0];
    assert.equal(JSON.stringify(restored), JSON.stringify(record));
    context.renderResult(restored);
    assert.match(app.innerHTML, /保存するコメント/);
    assert.equal(app.innerHTML.includes('assessment-title'), has_caution);
  }
  context.renderHistory();
  assert.match(app.innerHTML, /SUPER NORMAL/);
  assert.match(app.innerHTML, /<span class="history-main"><strong>部品<\/strong><span>車<\/span><\/span>/);
});

test('old Jev and mock history render without adding an OpenAI error or rewriting data', () => {
  const mock = { ...result, source: undefined, verdict: 'SUPER_NORMAL', summary: '以前のモック説明', id: 'old-mock' };
  stored = JSON.stringify([result, mock]);
  const original = stored;
  for (const record of context.readHistory()) {
    context.renderResult(record);
    assert.match(app.innerHTML, /84<span>%/);
    assert.doesNotMatch(app.innerHTML, /JUDGE ID/);
    assert.doesNotMatch(app.innerHTML, /comment-title|assessment-title|生成できません/);
  }
  assert.match(app.innerHTML, /以前のモック説明/);
  context.renderHistory();
  assert.equal(stored, original);
});

test('paid results show a copyable JUDGE ID after being reopened from HISTORY', async () => {
  const paidResult = { ...result, id: 'paid-judge-id', judge_id: 'paid-judge-id' };
  const { querySelector, querySelectorAll } = context.document;
  const previousStorage = stored;
  const copyStatus = {};
  let openHistoryResult;
  let copy;
  const copied = [];
  context.document.querySelector = selector => {
    if (selector === '#copy-judge-id' && app.innerHTML.includes('id="copy-judge-id"')) {
      return { addEventListener(type, handler) { copy = handler; } };
    }
    if (selector === '#copy-judge-id-status') return copyStatus;
    return querySelector(selector);
  };
  context.document.querySelectorAll = selector => selector === '[data-history-id]' ? [{
    dataset: { historyId: paidResult.id },
    addEventListener(type, handler) { openHistoryResult = handler; }
  }] : querySelectorAll(selector);
  context.navigator = { clipboard: { writeText: async value => { copied.push(value); } } };

  try {
    stored = null;
    assert.equal(context.saveResult(paidResult), true);
    context.renderHistory();
    assert.doesNotMatch(app.innerHTML, /JUDGE ID|copy-judge-id/);
    openHistoryResult();
    assert.match(app.innerHTML, /JUDGE ID<\/span> <code>paid-judge-id<\/code>/);
    await copy();
    assert.deepEqual(copied, [paidResult.judge_id]);
    assert.match(copyStatus.textContent, /コピーしました/);
    delete context.navigator.clipboard;
    await copy();
    assert.match(copyStatus.textContent, /選択してコピー/);
  } finally {
    context.document.querySelector = querySelector;
    context.document.querySelectorAll = querySelectorAll;
    delete context.navigator;
    stored = previousStorage;
  }
});

test('JUDGE AGAIN restores only the five inputs; new request has no previous results', async () => {
  const input = { vehicle: '車', usage: '用途', part: 'パーツ', partDescription: '説明', intent: '意図' };
  context.renderResult({ ...result, input, explanation: {
    status: 'completed', comment: '前回のコメント', input_assessment: { has_caution: true, note: '前回の注意' }
  } });
  handlers.again();
  assert.deepEqual(Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value])), input);
  assert.doesNotMatch(app.innerHTML, /前回のコメント|前回の注意|result-score|form-error/);
  let resolve;
  let markStarted;
  const started = new Promise(done => { markStarted = done; });
  context.judgeModification = received => {
    assert.equal(JSON.stringify(received), JSON.stringify({ ...input, part: '別のパーツ' }));
    markStarted();
    return new Promise(done => { resolve = done; });
  };
  const pending = context.handleSubmit({ preventDefault() {}, currentTarget: { ...input, part: '別のパーツ' } });
  await started;
  assert.match(app.innerHTML, /JUDGING/);
  assert.doesNotMatch(app.innerHTML, /前回のコメント|前回の注意|result-score/);
  resolve({ source: 'jev', score: 25, factors: result.factors, explanation: { status: 'unavailable' } });
  await pending;
  assert.match(app.innerHTML, /25<span>%/);
  assert.match(app.innerHTML, /生成できませんでした/);
  assert.doesNotMatch(app.innerHTML, /前回のコメント|前回の注意|84<span>%/);
  const saved = context.readHistory()[0];
  assert.equal(saved.explanation.status, 'unavailable');
  assert.equal(saved.input.part, '別のパーツ');
  assert.equal(saved.score, 25);
  handlers.again();
  assert.doesNotMatch(app.innerHTML, /生成できません|form-error|result-score/);
});

test('storage failure does not throw away the result', () => {
  const original = context.localStorage.setItem;
  context.localStorage.setItem = () => { throw new Error('quota'); };
  try {
    assert.equal(context.saveResult(result), false);
    context.renderResult({ ...result, historySaveFailed: true });
    assert.match(app.innerHTML, /履歴を保存できませんでした/);
    assert.match(app.innerHTML, /84<span>%/);
  } finally { context.localStorage.setItem = original; }
});

test('share text fits measured width including ellipsis without splitting graphemes', () => {
  const segments = text => Array.from(new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(text), item => item.segment);
  const ctx = { measureText(text) {
    return { width: segments(text).reduce((sum, char) => sum + (char === 'i' ? 5 : 31), 0) };
  } };
  assert.equal(context.fitShareText(ctx, '感度MAX', 900), '感度MAX');
  assert.equal(context.fitShareText(ctx, 'i'.repeat(50), 900), 'i'.repeat(50));
  assert.equal(context.fitShareText(ctx, '車'.repeat(29), 899), '車'.repeat(29));
  const shortened = context.fitShareText(ctx, '車'.repeat(34), 900);
  assert.equal(shortened, '車'.repeat(28) + '…');
  assert.ok(ctx.measureText(shortened).width <= 900);
  assert.equal(context.fitShareText(ctx, '👨‍👩‍👧‍👦か\u3099車車', 93), '👨‍👩‍👧‍👦か\u3099…');
  assert.equal(context.fitShareText(ctx, '車車', 31), '…');
});

test('share-card drawing ignores explanation data entirely', async () => {
  const text = [];
  const canvas = { width: 0, height: 0, getContext: () => ({
    fillRect() {}, strokeRect() {}, drawImage() {},
    fillText(value) { text.push(value); }, measureText() { return { width: 100 }; }
  }) };
  context.document.createElement = () => canvas;
  context.Image = class { async decode() {} };
  await context.drawShareCard({ ...result, verdict: 'SUPER_NORMAL', explanation: {
    status: 'completed', comment: '絶対にカードへ載せないコメント', input_assessment: { has_caution: true, note: '絶対に載せない注意' }
  } });
  assert.ok(text.includes('84'));
  assert.ok(text.includes('部品'));
  assert.doesNotMatch(text.join(' '), /載せない|入力情報についての注意/);
  for (const [score, label] of [[87, 'SUPER NORMAL'], [64, 'BORDERLINE'], [29, 'NOT SUPER NORMAL']]) {
    text.length = 0;
    const live = { ...result, score, explanation: { status: 'unavailable' } };
    context.renderResult(live);
    assert.match(app.innerHTML, /id="share-button"/);
    await context.drawShareCard(live);
    assert.ok(text.includes(label));
    assert.ok(text.includes(String(score)));
    assert.doesNotMatch(text.join(' '), /生成できません|入力情報についての注意/);
  }
});

test('live verdict boundaries use displayed percentage and original mock colors, including history', () => {
  for (const [score, label, color] of [
    [0, 'NOT SUPER NORMAL', '#c92d2d'], [59, 'NOT SUPER NORMAL', '#c92d2d'],
    [60, 'BORDERLINE', '#d46a13'], [79, 'BORDERLINE', '#d46a13'],
    [80, 'SUPER NORMAL', '#12864a'], [100, 'SUPER NORMAL', '#12864a']
  ]) {
    const record = { ...result, score, id: String(score) };
    context.renderResult(record);
    assert.ok(app.innerHTML.includes(`class="result-title">${label}</h1>`));
    assert.ok(app.innerHTML.includes(`--accent:${color}`));
    stored = JSON.stringify([record]);
    context.renderHistory();
    assert.ok(app.innerHTML.includes(`class="history-verdict">${label}`));
    assert.ok(app.innerHTML.includes(`--item-color:${color}`));
  }
  assert.equal(context.getVerdict({ score: 1, verdict: 'SUPER_NORMAL' }).label, 'SUPER NORMAL');
});

test('wallet confirmation keeps checkout mounted until Stripe finishes and cancellation disabled until unpaid', async () => {
  const events = new Map();
  const bodyStyle = new Map();
  let destroyCount = 0;
  let mountCount = 0;
  const element = {
    on: (name, handler) => events.set(name, handler),
    mount() { mountCount++; },
    destroy() {
      destroyCount++;
      bodyStyle.set('overflow', 'hidden');
    }
  };
  const controls = Object.fromEntries(['express-checkout', 'checkout-consent', 'payment-message', 'wallet-feedback', 'cancel-payment', 'verify-payment', 'payment-support']
    .map(id => ['#' + id, {
      hidden: ['verify-payment', 'wallet-feedback', 'payment-support'].includes(id), disabled: false, checked: false,
      addEventListener(name, handler) { events.set(id + ':' + name, handler); }
    }]));
  const { querySelector } = context.document;
  context.document.querySelector = selector => controls[selector] ?? querySelector(selector);
  const scrollTo = context.window.scrollTo;
  const scrolls = [];
  context.window.scrollTo = ({ top, behavior }) => { scrolls.push([top, behavior]); };
  context.document.body = { style: {
    getPropertyValue: name => bodyStyle.get(name) ?? '',
    getPropertyPriority: () => '',
    removeProperty: name => bodyStyle.delete(name)
  } };
  let poll;
  context.setTimeout = callback => { poll = callback; return 1; };
  context.clearTimeout = () => {};
  let confirmCount = 0;
  const { promise: confirmation, resolve: finishConfirmation } = Promise.withResolvers();
  context.loadStripe = async () => () => ({
    initCheckoutElementsSdk: () => ({
      createExpressCheckoutElement: ({ layout, paymentMethods }) => {
        assert.equal(layout.overflow, 'never');
        assert.equal(layout.maxRows, 0);
        assert.equal(paymentMethods.googlePay, 'always');
        assert.equal(paymentMethods.applePay, 'always');
        return element;
      },
      loadActions: async () => ({
        type: 'success',
        actions: {
          confirm: async options => {
            assert.equal(options.returnUrl, 'https://judge.example/');
            assert.equal(options.redirect, 'if_required');
            assert.equal(controls['#cancel-payment'].disabled, true);
            if (++confirmCount === 1) throw new Error('checkout confirmation response lost');
            return confirmation;
          }
        }
      })
    })
  });
  const calls = [];
  const confirmations = [
    new Error('verification response lost'),
    { status: 'pending_payment', payment_state: 'checkout_available' },
    { status: 'pending_payment', payment_confirmation: 'unpaid' },
    { status: 'paid' }
  ];
  context.paymentRequest = async (record, action, expectedStatus) => {
    calls.push(action);
    if (action === 'status') return { status: 'paid' };
    if (action === 'run') {
      assert.equal(expectedStatus, 'paid');
      return { status: 'processing', processing_started_at: Date.now() / 1000 };
    }
    const next = confirmations.shift();
    if (next instanceof Error) throw next;
    return next;
  };

  try {
    await context.renderPayment({
      judge_id: 'example', vehicle: '車両A', usage: '通勤', part: '部品B',
      partDescription: '<script>確認する入力</script>', intent: '整備'
    }, { checkout: { client_secret: 'secret', publishable_key: 'pk_test_example' } });
    assert.deepEqual(scrolls, [[0, 'instant']]);
    assert.match(app.innerHTML, /100円<\/strong>（税込）/);
    assert.match(app.innerHTML, /支払い確認から24時間以内に、追加料金なし/);
    assert.match(app.innerHTML, /結果の保存から24時間以内/);
    assert.match(app.innerHTML, /支払い確定後は、判定結果の保存前も含め、利用者都合によるキャンセル・返金はお受けしていません。[\s\S]*commercial-disclosure\.html#contact[\s\S]*id="express-checkout"/);
    assert.match(app.innerHTML, /車両A[\s\S]*通勤[\s\S]*部品B[\s\S]*&lt;script&gt;確認する入力&lt;\/script&gt;[\s\S]*整備[\s\S]*id="express-checkout"/);
    const consent = controls['#checkout-consent'];
    const checkout = controls['#express-checkout'];
    const changeConsent = events.get('checkout-consent:change');
    assert.match(app.innerHTML, /id="checkout-consent" type="checkbox" aria-describedby="checkout-consent-hint"> 利用規約に同意する/);
    assert.equal(checkout.hidden, false);
    assert.equal(checkout.inert, true);
    assert.match(app.innerHTML, /id="checkout-consent-hint">利用規約に同意すると、支払いボタンを使えます。/);
    assert.equal(mountCount, 1);
    let blocked = false;
    await events.get('confirm')({ expressPaymentType: 'apple_pay', paymentFailed() { blocked = true; } });
    assert.equal(blocked, true);
    assert.equal(confirmCount, 0);
    consent.checked = true;
    changeConsent();
    assert.equal(checkout.inert, false);
    consent.checked = false;
    changeConsent();
    assert.equal(checkout.inert, true);
    consent.checked = true;
    changeConsent();
    assert.equal(mountCount, 1);
    const status = controls['#payment-message'];
    const ready = events.get('ready');
    ready({ availablePaymentMethods: undefined });
    assert.match(status.textContent, /購入できません/);
    ready({ availablePaymentMethods: { applePay: false, googlePay: false } });
    assert.match(status.textContent, /購入できません/);
    for (const availablePaymentMethods of [
      { applePay: true, googlePay: false },
      { applePay: false, googlePay: true },
      { applePay: true, googlePay: true }
    ]) {
      ready({ availablePaymentMethods });
      assert.equal(status.textContent, '');
    }
    const cancel = controls['#cancel-payment'];
    const verify = controls['#verify-payment'];
    const wallet = { expressPaymentType: 'apple_pay', paymentFailed: assert.fail };
    assert.equal(cancel.disabled, false);
    events.get('cancel')?.();
    assert.deepEqual(calls, []);
    assert.match(controls['#wallet-feedback'].textContent, /承認を受け取る前/);
    await events.get('confirm')(wallet);
    assert.match(controls['#wallet-feedback'].textContent, /confirmation_interrupted/);
    assert.equal(cancel.disabled, true);
    assert.equal(consent.disabled, true);
    assert.equal(verify.hidden, false);
    assert.equal(controls['#payment-support'].hidden, false);
    events.get('cancel')?.();
    assert.equal(cancel.disabled, true);
    await events.get('verify-payment:click')();
    assert.equal(cancel.disabled, true);
    await events.get('verify-payment:click')();
    assert.equal(cancel.disabled, false);
    assert.equal(consent.disabled, false);
    assert.deepEqual(scrolls, [[0, 'instant']]);
    assert.equal(verify.hidden, true);
    assert.equal(controls['#payment-support'].hidden, true);
    bodyStyle.set('overflow', 'hidden');
    const pendingConfirmation = events.get('confirm')(wallet);
    await poll();
    assert.equal(destroyCount, 0);
    assert.equal(bodyStyle.get('overflow'), 'hidden');
    assert.equal(controls['#express-checkout'].hidden, false);
    assert.doesNotMatch(app.innerHTML, /判定しています/);
    finishConfirmation({ type: 'error', error: { code: 'testmode_charges_only' } });
    await pendingConfirmation;
    assert.equal(bodyStyle.has('overflow'), false);
    assert.match(controls['#wallet-feedback'].textContent, /testmode_charges_only/);
    assert.match(app.innerHTML, /判定しています/);
    assert.equal(destroyCount, 1);
    assert.deepEqual(calls, [...Array(3).fill('payment/verify'), 'status', 'payment/verify', 'run']);
  } finally {
    context.document.querySelector = querySelector;
    context.window.scrollTo = scrollTo;
    delete context.document.body;
  }
});

test('reload resumes paid JUDGE, recovers a lost run response and waits for explicit retry', async () => {
  const record = { judge_id: 'paid-example', request_id: 'paid-request' };
  const original = { ...Object.fromEntries(['paymentRequest', 'readActiveJudge', 'rememberJudgeId', 'setTimeout']
    .map(name => [name, context[name]])), querySelector: context.document.querySelector };
  const timers = [];
  const calls = [];
  let retry;
  context.readActiveJudge = () => record;
  context.rememberJudgeId = async data => data;
  context.setTimeout = callback => timers.push(callback);
  context.document.querySelector = selector => selector === '#retry-judge'
    ? { addEventListener(type, callback) { retry = callback; } } : original.querySelector(selector);
  const replies = [
    { status: 'paid', judge_id: record.judge_id },
    new Error('run response lost'),
    { status: 'retryable' },
    { status: 'processing', processing_started_at: Date.now() / 1000 }
  ];
  context.paymentRequest = async (active, action, expected) => {
    assert.equal(active, record);
    calls.push([action, expected]);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  };
  try {
    await context.startPayment();
    assert.deepEqual(calls, [['status', undefined], ['run', 'paid']]);
    await timers.shift()();
    assert.match(app.innerHTML, /RETRY JUDGE/);
    assert.equal(timers.length, 0);
    assert.deepEqual(calls[2], ['status', undefined]);
    retry();
    assert.deepEqual(calls[3], ['run', 'retryable']);
    await Promise.resolve();
  } finally {
    const { querySelector, ...globals } = original;
    context.document.querySelector = querySelector;
    Object.assign(context, globals);
  }
});

test('paid result completion waits for HISTORY or an explicit skip and resumes a lost completion on reload', async () => {
  const record = { judge_id: 'paid-history', request_id: 'history-request' };
  const paidResult = { ...result, id: record.judge_id, judge_id: record.judge_id };
  const original = { ...Object.fromEntries(['paymentRequest', 'readActiveJudge', 'rememberCompletion',
    'clearActiveJudge'].map(name => [name, context[name]])),
    querySelector: context.document.querySelector, setItem: context.localStorage.setItem };
  const handlers = new Map();
  const controls = { innerHTML: '', textContent: '' };
  const scrollTo = context.window.scrollTo;
  const scrolls = [];
  context.window.scrollTo = ({ top, behavior }) => { scrolls.push([top, behavior]); };
  let active = record;
  let writes = 0;
  let failHistory = true;
  const calls = [];
  context.localStorage.setItem = (key, value) => {
    if (failHistory) throw new Error('quota exceeded');
    writes++;
    original.setItem(key, value);
  };
  context.document.querySelector = selector => {
    if (selector === '#completion-controls') return app.innerHTML.includes('id="completion-controls"') ? controls : null;
    if (['#retry-history', '#skip-history', '#retry-completion'].includes(selector)) {
      return { addEventListener: (type, callback) => handlers.set(selector, callback) };
    }
    return original.querySelector(selector);
  };
  context.readActiveJudge = () => active;
  context.rememberCompletion = async (current, saveHistory) => {
    if (saveHistory && !saveHistory()) return false;
    active = { ...current, completion_pending: true };
    return true;
  };
  context.clearActiveJudge = async () => { active = null; };
  context.paymentRequest = async (current, action) => {
    assert.equal(current.judge_id, active.judge_id);
    assert.equal(active.completion_pending, true);
    calls.push(action);
    if (calls.length === 1) throw new Error('completion response lost');
    return { status: 'completed' };
  };
  stored = null;
  try {
    await context.renderPaidResult(record, paidResult);
    assert.deepEqual(scrolls, [[0, 'instant']]);
    assert.match(app.innerHTML, /84<span>%/);
    assert.match(controls.innerHTML, /保存せず終了.*終了後は再表示できません/);
    assert.deepEqual(calls, []);
    await handlers.get('#retry-history')();
    assert.deepEqual(calls, []);
    await handlers.get('#skip-history')();
    assert.deepEqual(calls, ['complete']);
    assert.equal(writes, 0);
    assert.equal(active.completion_pending, true);
    await context.startPayment();
    assert.deepEqual(calls, ['complete', 'complete']);
    assert.equal(active, null);
    assert.match(app.innerHTML, /JUDGEが完了しました/);

    active = record;
    failHistory = false;
    const previousScrollCount = scrolls.length;
    await context.renderPaidResult(record, paidResult);
    assert.deepEqual(scrolls.slice(previousScrollCount), [[0, 'instant']]);
    assert.equal(writes, 1);
    assert.equal(context.saveResult(paidResult), true);
    assert.equal(writes, 1);
    assert.equal(context.readHistory()[0].judge_id, record.judge_id);
    assert.deepEqual(calls, ['complete', 'complete', 'complete']);
  } finally {
    const { querySelector, setItem, ...globals } = original;
    Object.assign(context, globals);
    context.document.querySelector = querySelector;
    context.localStorage.setItem = setItem;
    context.window.scrollTo = scrollTo;
  }
});
