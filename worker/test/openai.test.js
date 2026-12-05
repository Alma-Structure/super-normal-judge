import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { generateExplanation, explanationSchema } from '../src/openai.js';
import { openaiPrompt } from '../src/openai-prompt.js';
import { questions } from '../src/questions.js';
import { mapJevResult } from '../../judge-api.mjs';

const input = { vehicle: '車', usage: '普段乗り', part: '部品', partDescription: '説明', intent: '意図' };
const env = { TYPESAFE_API_KEY: 'jev-test', OPENAI_API_KEY: 'openai-test', JUDGE_RATE_LIMITER: { limit: async () => ({ success: true }) } };
const jev = { model: 'jev-1.14.0', answers: Object.fromEntries(Object.keys(questions).map((id, i) =>
  [id, { type: 'score', score: [2.82, 2.33, 2.57, 2.38][i], confidence: 0.8, probabilities: {}, legend: {} }])), usage: {} };
const comment = { comment: '用途と評価結果が整合しています。', input_assessment: { has_caution: true, note: '効果の裏付けは示されていません。' } };
const completed = (result = comment) => ({ status: 'completed', output: [
  { type: 'reasoning', summary: [] },
  { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(result) }] }
] });

test('Jev completes first; exact model, effort, prompt, schema and isolated data; scores unchanged', async () => {
  const calls = [];
  const upstream = mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url);
    if (calls.length === 1) {
      assert.equal(url, 'https://api.typesafe.ai/v1/systemone');
      assert.deepEqual(JSON.parse(options.body).state, input);
      return Response.json(jev);
    }
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const body = JSON.parse(options.body);
    assert.equal(options.headers.Authorization, 'Bearer openai-test');
    assert.equal(body.model, 'gpt-6-luna');
    assert.deepEqual(body.reasoning, { effort: 'low' });
    assert.equal(body.instructions, openaiPrompt);
    assert.equal(body.input[0].role, 'user');
    assert.deepEqual(JSON.parse(body.input[0].content), {
      input, jev: { model: jev.model, answers: jev.answers, super_normal_score: mapJevResult(jev).score }
    });
    assert.equal(JSON.parse(body.input[0].content).jev.super_normal_score, 84);
    assert.deepEqual(body.text.format, { type: 'json_schema', name: 'judgment_explanation', strict: true, schema: explanationSchema });
    assert.equal(body.tools, undefined);
    assert.equal(body.store, false);
    return Response.json(completed());
  });
  try {
    const result = await worker.fetch(new Request('http://localhost/api/judge', { method: 'POST', headers: { 'CF-Connecting-IP': '192.0.2.1' }, body: JSON.stringify(input) }), env);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { ...jev, explanation: { status: 'completed', ...comment } });
    assert.equal(calls.length, 2);
  } finally { upstream.mock.restore(); }
});

test('OpenAI errors, refusal, truncation and invalid JSON/schema preserve Jev HTTP 200', async () => {
  const failures = [
    () => new Response('secret upstream details', { status: 401 }),
    () => new Response('rate limit', { status: 429 }),
    () => new Response('failure', { status: 500 }),
    () => { throw new Error('openai-test'); },
    () => { throw new DOMException('timeout', 'TimeoutError'); },
    () => new Response('not json'),
    () => Response.json({ status: 'incomplete', output: [] }),
    () => Response.json({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'no' }] }] }),
    () => Response.json(completed({ ...comment, score: 100 })),
    () => Response.json(completed({ ...comment, comment: '' })),
    () => Response.json(completed({ ...comment, input_assessment: { has_caution: true, note: '' } })),
    () => Response.json(completed({ ...comment, input_assessment: { has_caution: 'false', note: '' } }))
  ];
  for (const fail of failures) {
    const upstream = mock.method(globalThis, 'fetch', async url => url.includes('typesafe.ai') ? Response.json(jev) : fail());
    try {
      const response = await worker.fetch(new Request('http://localhost/api/judge', { method: 'POST', headers: { 'CF-Connecting-IP': '192.0.2.1' }, body: JSON.stringify(input) }), env);
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.deepEqual(data, { ...jev, explanation: { status: 'unavailable' } });
      assert.equal(mapJevResult(data).score, 84);
    } finally { upstream.mock.restore(); }
  }
});

test('no caution accepts empty note; missing key does not call OpenAI', async () => {
  const data = { comment: '説明', input_assessment: { has_caution: false, note: '' } };
  const upstream = mock.method(globalThis, 'fetch', async () => Response.json(completed(data)));
  try {
    assert.deepEqual(await generateExplanation(input, jev, env), { status: 'completed', ...data });
    assert.deepEqual(await generateExplanation(input, jev, {}), { status: 'unavailable' });
    assert.equal(upstream.mock.callCount(), 1);
  } finally { upstream.mock.restore(); }
});

test('failed Jev request never starts OpenAI', async () => {
  const upstream = mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, 'https://api.typesafe.ai/v1/systemone');
    return new Response('unavailable', { status: 503 });
  });
  try {
    const response = await worker.fetch(new Request('http://localhost/api/judge', { method: 'POST', headers: { 'CF-Connecting-IP': '192.0.2.1' }, body: JSON.stringify(input) }), env);
    assert.equal(response.status, 502);
    assert.equal(upstream.mock.callCount(), 1);
  } finally { upstream.mock.restore(); }
});
