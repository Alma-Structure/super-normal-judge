import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Exercise the real render functions without a browser dependency or live API.
const app = { innerHTML: '', focus() {} };
const context = vm.createContext({
  document: {
    querySelector(selector) {
      if (selector === '#app') return app;
      if (selector === '#car-template') return { innerHTML: '' };
      if (selector === '#judge-form') return { addEventListener() {} };
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener() {}
  },
  window: { scrollTo() {} },
  Intl
});
const source = readFileSync(new URL('../app.js', import.meta.url), 'utf8')
  .replace("import { judgeModification } from './judge-api.mjs';", '');
vm.runInContext(source, context);
const result = {
  source: 'jev', score: 84, judgedAt: '2026-10-05T00:00:00Z',
  input: { vehicle: '車', part: '部品', usage: '普段乗り' },
  factors: [{ label: 'Original character', rawScore: 2.82, score: 94 }]
};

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

test('unavailable explanation preserves score, factors and neutral title', () => {
  context.renderResult({ ...result, explanation: { status: 'unavailable' } });
  assert.match(app.innerHTML, /84<span>%/);
  assert.match(app.innerHTML, /data-raw-score="2.82"/);
  assert.match(app.innerHTML, /<b>94<\/b>/);
  assert.match(app.innerHTML, /RESULT/);
  assert.match(app.innerHTML, /判定コメントを生成できませんでした/);
  assert.doesNotMatch(app.innerHTML, /assessment-title/);
});
