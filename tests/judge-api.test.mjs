import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mapJevResult, judgeModification, prepareActiveJudge } from '../judge-api.mjs';

const ids = ['original_character', 'daily_usability', 'performance_balance', 'overall_integration'];
const response = (scores = [2.82, 2.33, 2.57, 2.38]) => ({
  model: 'jev-1.13.0',
  answers: Object.fromEntries(ids.map((id, i) => [id, { type: 'score', score: scores[i], confidence: 0.1 }]))
});

test('raw scores are retained; round only display values; no verdict or summary', () => {
  const result = mapJevResult(response());
  assert.equal(result.score, 84);
  assert.deepEqual(result.factors.map(f => f.rawScore), [2.82, 2.33, 2.57, 2.38]);
  assert.deepEqual(result.factors.map(f => f.score), [94, 78, 86, 79]);
  assert.equal(result.verdict, undefined);
  assert.equal(result.summary, undefined);
  assert.equal(mapJevResult(response([0, 0, 0, 0])).score, 0);
  assert.equal(mapJevResult(response([3, 3, 3, 3])).score, 100);
});

test('reject missing, malformed, non-finite and out-of-range answers', () => {
  for (const data of [null, {}, { answers: {} }]) assert.throws(() => mapJevResult(data));
  for (const value of [undefined, null, '2', NaN, Infinity, -0.1, 3.1]) {
    assert.throws(() => mapJevResult(response([value, 2, 2, 2])));
  }
});

test('POST relative endpoint and handle HTTP, JSON and network errors', async () => {
  const input = { vehicle: '車', usage: '普段乗り', part: '部品', partDescription: '説明', intent: '意図' };
  const upstream = mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/judge');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), input);
    return Response.json(response());
  });
  try {
    assert.equal((await judgeModification(input)).score, 84);
    for (const explanation of [
      { status: 'completed', comment: '説明', input_assessment: { has_caution: true, note: '注意' } },
      { status: 'completed', comment: '説明', input_assessment: { has_caution: false, note: '' } },
      { status: 'unavailable' }
    ]) {
      upstream.mock.mockImplementation(async () => Response.json({ ...response(), explanation }));
      const result = await judgeModification(input);
      assert.equal(result.score, 84);
      assert.deepEqual(result.explanation, explanation);
    }
    upstream.mock.mockImplementation(async () => new Response('private rate limit details', { status: 429 }));
    await assert.rejects(judgeModification(input), /判定回数の上限.*1分/);
    for (const status of [400, 429, 500, 502, 503, 504]) {
      upstream.mock.mockImplementation(async () => new Response('private upstream error', { status }));
      await assert.rejects(judgeModification(input), error => !error.message.includes('private'));
    }
    upstream.mock.mockImplementation(async () => new Response('not JSON'));
    await assert.rejects(judgeModification(input), /読み取れません/);
    upstream.mock.mockImplementation(async () => Response.json({}));
    await assert.rejects(judgeModification(input), /形式/);
    upstream.mock.mockImplementation(async () => { throw new Error('network'); });
    await assert.rejects(judgeModification(input), /接続できません/);
  } finally { upstream.mock.restore(); }
});

test('browser creation uses one persisted request across tabs and stops when Web Locks are unavailable', async t => {
  let stored = null;
  let writes = 0;
  let queue = Promise.resolve();
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const browser = {
    locks: {
      request: (name, options, operation) => {
        assert.equal(options.mode, 'exclusive');
        const result = queue.then(() => operation({ name }));
        queue = result.catch(() => {});
        return result;
      }
    }
  };
  const storage = {
    getItem: () => stored,
    setItem: (key, value) => { writes++; stored = value; }
  };
  Object.defineProperties(globalThis, {
    navigator: { value: browser, configurable: true },
    isSecureContext: { value: true, configurable: true },
    localStorage: { value: storage, configurable: true }
  });
  t.after(() => {
    Object.defineProperty(globalThis, 'navigator', originalNavigator);
    delete globalThis.isSecureContext;
    delete globalThis.localStorage;
  });
  const [first, second] = await Promise.all([
    prepareActiveJudge({ vehicle: 'first' }),
    prepareActiveJudge({ vehicle: 'second' })
  ]);
  assert.equal(writes, 1);
  assert.deepEqual(second, first);
  assert.match(first.resume_token, /^[0-9a-f]{64}$/);
  delete navigator.locks;
  assert.throws(() => prepareActiveJudge({ vehicle: 'third' }), /対応ブラウザ/);
  assert.equal(writes, 1);
});
