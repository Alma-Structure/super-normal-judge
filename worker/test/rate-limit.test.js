import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

const input = { vehicle: '車', usage: '用途', part: '部品', partDescription: '説明', intent: '意図' };
const request = (headers = { 'CF-Connecting-IP': '192.0.2.1' }) => new Request('https://example.com/api/judge', {
  method: 'POST', headers, body: JSON.stringify(input)
});

test('429 short-circuits all upstream calls and trusts only CF-Connecting-IP', async () => {
  const upstream = mock.method(globalThis, 'fetch', () => { throw new Error('Must not call either API'); });
  const keys = [];
  try {
    for (const forwarded of ['198.51.100.1', '198.51.100.2']) {
      const response = await worker.fetch(request({ 'CF-Connecting-IP': '192.0.2.1', 'X-Forwarded-For': forwarded }), {
        TYPESAFE_API_KEY: 'jev-test', OPENAI_API_KEY: 'openai-test',
        JUDGE_RATE_LIMITER: { limit: async ({ key }) => { keys.push(key); return { success: false }; } }
      });
      assert.equal(response.status, 429);
      assert.equal(response.headers.get('Retry-After'), '60');
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      assert.deepEqual(await response.json(), { error: 'Too many requests' });
    }
    assert.deepEqual(keys, ['judge:192.0.2.1', 'judge:192.0.2.1']);
    assert.equal(upstream.mock.callCount(), 0);
  } finally { upstream.mock.restore(); }
});

test('missing IP/binding, binding errors and malformed replies fail closed', async () => {
  const upstream = mock.method(globalThis, 'fetch', () => { throw new Error('Must not call'); });
  try {
    for (const binding of [undefined, {}, { limit: async () => { throw new Error('sensitive binding details'); } },
      { limit: async () => ({}) }, { limit: async () => null }]) {
      const response = await worker.fetch(request(), { JUDGE_RATE_LIMITER: binding });
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: 'Judgment service temporarily unavailable' });
    }
    const response = await worker.fetch(request({ 'X-Forwarded-For': '192.0.2.2' }), {
      JUDGE_RATE_LIMITER: { limit: async () => { assert.fail('Missing Cloudflare IP must not use forwarded IP'); } }
    });
    assert.equal(response.status, 503);
    assert.equal(upstream.mock.callCount(), 0);
  } finally { upstream.mock.restore(); }
});

test('routing and invalid input bypass the limiter', async () => {
  const env = { JUDGE_RATE_LIMITER: { limit: async () => { assert.fail('Must not limit this request'); } } };
  for (const path of ['/', '/styles.css', '/missing']) {
    assert.equal((await worker.fetch(new Request(`https://example.com${path}`), env)).status, 404);
  }
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE']) {
    assert.equal((await worker.fetch(new Request('https://example.com/api/judge', { method }), env)).status, 405);
  }
  for (const body of ['{', '{}']) {
    assert.equal((await worker.fetch(new Request('https://example.com/api/judge', { method: 'POST', body }), env)).status, 400);
  }
});
