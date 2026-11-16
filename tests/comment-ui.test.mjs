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
    assert.doesNotMatch(app.innerHTML, /comment-title|assessment-title|生成できません/);
  }
  assert.match(app.innerHTML, /以前のモック説明/);
  context.renderHistory();
  assert.equal(stored, original);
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

test('wallet confirmation keeps JUDGE cancellation disabled until Stripe confirms unpaid', async () => {
  const events = new Map();
  const element = { on: (name, handler) => events.set(name, handler), mount() {}, destroy() {} };
  const controls = Object.fromEntries(['express-checkout', 'payment-message', 'wallet-feedback', 'cancel-payment', 'verify-payment']
    .map(id => ['#' + id, {
      hidden: ['verify-payment', 'wallet-feedback'].includes(id), disabled: false,
      addEventListener(name, handler) { events.set(id + ':' + name, handler); }
    }]));
  const { querySelector } = context.document;
  context.document.querySelector = selector => controls[selector] ?? querySelector(selector);
  context.setTimeout = () => 1;
  context.clearTimeout = () => {};
  let confirmCount = 0;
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
            return { type: 'error', error: { code: 'testmode_charges_only' } };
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
  context.paymentRequest = async (record, action) => {
    calls.push(action);
    const next = confirmations.shift();
    if (next instanceof Error) throw next;
    return next;
  };

  try {
    await context.renderPayment({ judge_id: 'example' }, { checkout: { client_secret: 'secret', publishable_key: 'pk_test_example' } });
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
    assert.equal(verify.hidden, false);
    events.get('cancel')?.();
    assert.equal(cancel.disabled, true);
    await events.get('verify-payment:click')();
    assert.equal(cancel.disabled, true);
    await events.get('verify-payment:click')();
    assert.equal(cancel.disabled, false);
    assert.equal(verify.hidden, true);
    await events.get('confirm')(wallet);
    assert.match(controls['#wallet-feedback'].textContent, /testmode_charges_only/);
    assert.match(app.innerHTML, /100円の支払いを確認/);
    assert.deepEqual(calls, Array(4).fill('payment/verify'));
  } finally {
    context.document.querySelector = querySelector;
  }
});
