// Native local binding verification, using Wrangler's installed Miniflare.
// No secrets are loaded and all external API requests are mocked.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import { mock } from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import worker from '../src/index.js';
import { questions } from '../src/questions.js';

const config = JSON.parse(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
const { name, ...binding } = config.ratelimits[0];
assert.equal(name, 'JUDGE_RATE_LIMITER');
assert.deepEqual(binding.simple, { limit: 5, period: 60 });
const src = new URL('../src/', import.meta.url);
const dependencies = (await readdir(src)).filter(file => file.endsWith('.js') && file !== 'index.js');
const runtime = new Miniflare(convertV4MiniflareOptions({ workers: [{
  name: 'rate-limit-check',
  modulesRoot: fileURLToPath(new URL('../../', import.meta.url)),
  modules: ['index.js', ...dependencies, '../../judge-api.mjs'].map(file => ({
    type: 'ESModule', path: fileURLToPath(new URL(file, src))
  })),
  compatibilityDate: config.compatibility_date,
  ratelimits: { [name]: binding }
}] }));
const calls = { jev: 0, openai: 0 };
const input = { vehicle: '車', usage: '用途', part: '部品', partDescription: '説明', intent: '意図' };
const upstream = mock.method(globalThis, 'fetch', async url => {
  if (url === 'https://api.typesafe.ai/v1/systemone') {
    calls.jev++;
    return Response.json({ model: 'jev-1.13.0', answers: Object.fromEntries(Object.keys(questions)
      .map(id => [id, { type: 'score', score: 2 }])) });
  }
  assert.equal(url, 'https://api.openai.com/v1/responses');
  calls.openai++;
  return Response.json({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{
    type: 'output_text', text: JSON.stringify({ comment: 'テスト', input_assessment: { has_caution: false, note: '' } })
  }] }] });
});
try {
  const bindings = await runtime.getBindings();
  const env = { JUDGE_RATE_LIMITER: bindings[name], TYPESAFE_API_KEY: 'test-only', OPENAI_API_KEY: 'test-only' };
  const post = ip => worker.fetch(new Request('https://example.com/api/judge', {
    method: 'POST', headers: { 'CF-Connecting-IP': ip }, body: JSON.stringify(input)
  }), env);
  for (let i = 1; i <= 5; i++) {
    assert.equal((await post('192.0.2.1')).status, 200);
  }
  assert.deepEqual(calls, { jev: 5, openai: 5 });
  const denied = await post('192.0.2.1');
  assert.equal(denied.status, 429);
  assert.deepEqual(await denied.json(), { error: 'Too many requests' });
  assert.deepEqual(calls, { jev: 5, openai: 5 });
  assert.equal((await post('192.0.2.2')).status, 200);
  assert.deepEqual(calls, { jev: 6, openai: 6 });
  const getResponse = await runtime.dispatchFetch('http://localhost/api/judge');
  assert.equal(getResponse.status, 405, await getResponse.text());
  assert.equal((await runtime.dispatchFetch('http://localhost/missing')).status, 404);
  console.log('PASS: native binding allows 5, blocks 6th, isolates IPs; no upstream calls on 429; API routing unchanged.');
  console.log('Waiting 61 seconds to verify native window expiry (no real API calls).');
  await setTimeout(61000);
  assert.equal((await post('192.0.2.1')).status, 200);
  assert.deepEqual(calls, { jev: 7, openai: 7 });
  console.log('PASS: requests are allowed again after 60 seconds. All upstream calls were mocks.');
} finally {
  upstream.mock.restore();
  await runtime.dispose();
}
