// Local-only probe. Credentials arrive over stdin, never command arguments or files.
import { fetchJev } from '../worker/src/jev.js';
import { generateExplanation } from '../worker/src/openai.js';
import { questions } from '../worker/src/questions.js';

const input = {
  vehicle: '検証用の架空の小型ハッチバック。純正状態。',
  usage: '街乗りと日常の買い物。競技には使用しない。',
  part: '純正と同じ寸法の交換用ワイパーブレード',
  partDescription: '純正相当の交換部品。車体や制御の変更は伴わない。',
  intent: '消耗したワイパーを交換し、雨天時の視界を維持する。'
};

if (process.argv.includes('--dry-run')) {
  console.log('DRY RUN: no requests sent; Jev → OpenAI; synthetic input only.');
  process.exit(0);
}

try {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const env = JSON.parse(raw);
  raw = '';
  if (![env.TYPESAFE_API_KEY, env.OPENAI_API_KEY].every(v => typeof v === 'string' && v.trim())) {
    throw new Error();
  }
  const nativeFetch = globalThis.fetch;
  const observations = [];
  // Preserve production request bodies; expose only selected non-content metadata.
  globalThis.fetch = async (url, options) => {
    if (!['https://api.typesafe.ai/v1/systemone', 'https://api.openai.com/v1/responses'].includes(url)) {
      throw new Error();
    }
    const request = JSON.parse(options.body);
    const provider = url.includes('typesafe.ai') ? 'TypeSafe' : 'OpenAI';
    const response = await nativeFetch(url, options);
    let data;
    try { data = await response.clone().json(); } catch {}
    const usage = {};
    for (const key of ['input_tokens', 'output_tokens', 'total_tokens']) {
      if (Number.isFinite(data?.usage?.[key])) usage[key] = data.usage[key];
    }
    const modelMatches = typeof data?.model === 'string' &&
      (data.model === request.model || data.model.startsWith(`${request.model}-`));
    const observation = { provider, http_status: response.status, requested_model: request.model, model_matches: modelMatches, usage };
    observations.push(observation);
    console.log(JSON.stringify(observation));
    return response;
  };
  const response = await fetchJev(input, env, AbortSignal.timeout(30000));
  if (!response.ok) throw new Error();
  const jev = await response.json();
  if (!Object.keys(questions).every(id => {
    const answer = jev.answers?.[id];
    return answer?.type === 'score' && Number.isFinite(answer.score) && answer.score >= 0 && answer.score <= 3;
  })) throw new Error();
  console.log('TypeSafe response format: PASS');
  const explanation = await generateExplanation(input, jev, env);
  if (explanation.status !== 'completed') throw new Error();
  console.log('OpenAI response format: PASS');
  if (observations.length !== 2 || observations.some(item => !item.model_matches)) throw new Error();
  console.log('CONNECTION CHECK: PASS (local API calls only; deployed Worker not exercised)');
} catch {
  console.error('CONNECTION CHECK: FAIL (credentials, response bodies and raw errors suppressed)');
  process.exitCode = 1;
}
