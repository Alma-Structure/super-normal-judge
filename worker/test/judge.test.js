import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import worker, { buildState } from '../src/index.js';
import { questions } from '../src/questions.js';

const input = { vehicle: '車', usage: '普段乗り', part: 'パーツ', partDescription: '説明', intent: '意図' };
const limiter = { limit: async () => ({ success: true }) };
const env = { TYPESAFE_API_KEY: 'test-only-placeholder', JUDGE_RATE_LIMITER: limiter };
const request = (body = input) => new Request('http://localhost/api/judge', {
  method: 'POST', headers: { 'CF-Connecting-IP': '192.0.2.1' }, body: JSON.stringify(body)
});

test('State contains exactly the five form fields with their original values', () => {
  assert.deepEqual(buildState({ ...input, extra: 'ignored' }), input);
  assert.deepEqual(Object.keys(questions), ['original_character', 'daily_usability', 'performance_balance', 'overall_integration']);
});

test('invalid input and routes never call upstream', async () => {
  const upstream = mock.method(globalThis, 'fetch', () => { throw new Error('Must not call'); });
  try {
    for (const body of [null, [], 1, {}, ...Object.keys(input).flatMap(key =>
      [undefined, '', '  ', 1].map(value => ({ ...input, [key]: value })))]) {
      assert.equal((await worker.fetch(request(body), env)).status, 400);
    }
    assert.equal((await worker.fetch(new Request('http://localhost/api/judge', { method: 'POST', body: '{' }), env)).status, 400);
    assert.equal((await worker.fetch(request(), { JUDGE_RATE_LIMITER: limiter })).status, 500);
    for (const method of ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS', 'PATCH']) {
      const result = await worker.fetch(new Request('http://localhost/api/judge', { method }), env);
      assert.equal(result.status, 405);
      assert.equal(result.headers.get('Allow'), 'POST');
    }
    assert.equal((await worker.fetch(new Request('http://localhost/missing'), env)).status, 404);
    assert.equal(upstream.mock.callCount(), 0);
  } finally { upstream.mock.restore(); }
});

test('sends approved payload and passes JSON through', async () => {
  const data = { model: 'jev-1.14.0', answers: Object.fromEntries(Object.keys(questions).map(id =>
    [id, { type: 'score', score: 2, confidence: 0.9, probabilities: { 2: 0.9 }, legend: { 2: 'criterion' } }])), usage: { test: true } };
  const upstream = mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.typesafe.ai/v1/systemone');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, `Bearer ${env.TYPESAFE_API_KEY}`);
    assert.equal(options.redirect, 'manual');
    assert.deepEqual(JSON.parse(options.body), { state: input, model: 'jev-1.14.0', questions });
    return Response.json(data);
  });
  try {
    const result = await worker.fetch(request(), env);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { ...data, explanation: { status: 'unavailable' } });
  } finally { upstream.mock.restore(); }
});

test('upstream failures are sanitized', async () => {
  for (const [reply, status] of [
    ...[301, 302, 307, 308, 401, 422, 429, 500, 529].map(status => [() => new Response('sensitive upstream body', { status }), 502]),
    [() => new Response('invalid JSON'), 502],
    [() => { throw new Error('sensitive exception'); }, 502],
    [() => { throw new DOMException('sensitive exception', 'TimeoutError'); }, 504]
  ]) {
    const upstream = mock.method(globalThis, 'fetch', reply);
    try {
      const result = await worker.fetch(request(), env);
      assert.equal(result.status, status);
      assert.doesNotMatch(await result.text(), /sensitive|test-only-placeholder/);
    } finally { upstream.mock.restore(); }
  }
});
