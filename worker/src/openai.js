import { openaiPrompt } from './openai-prompt.js';
import { questions } from './questions.js';

export const explanationSchema = {
  type: 'object',
  properties: {
    comment: { type: 'string', description: '「1. 判定コメント」の本文のみ。見出しや「2. 入力情報についての注意」は含めない。' },
    input_assessment: {
      type: 'object',
      properties: {
        has_caution: { type: 'boolean', description: '入力情報について注意すべき点がある場合のみtrue。' },
        note: { type: 'string', description: '「2. 入力情報についての注意」の本文のみ。見出しは含めない。注意がない場合は空文字列または「注意事項なし」。' }
      },
      required: ['has_caution', 'note'],
      additionalProperties: false
    }
  },
  required: ['comment', 'input_assessment'],
  additionalProperties: false
};

// Failure of this optional step must never discard a successful Jev judgment.
export async function generateExplanation(input, jev, env, signal = AbortSignal.timeout(30000)) {
  const unavailable = { status: 'unavailable' };
  if (env.OPENAI_REQUESTS_PAUSED === 'true') return unavailable;
  if (typeof env.OPENAI_API_KEY !== 'string' || !env.OPENAI_API_KEY.trim()) return unavailable;
  try {
    const answers = Object.fromEntries(Object.keys(questions).map(id => {
      const answer = jev.answers?.[id];
      if (answer?.type !== 'score' || typeof answer.score !== 'number' ||
          !Number.isFinite(answer.score) || answer.score < 0 || answer.score > 3) {
        throw new Error('Invalid Jev score');
      }
      return [id, answer];
    }));
    // Same Phase 2 formula, solely to provide the already determined percentage
    // to OpenAI. OpenAI never supplies a score and cannot replace Jev's values.
    const superNormalScore = Math.round(Object.values(answers).reduce((sum, answer) => sum + answer.score, 0) / 12 * 100);
    const { vehicle, usage, part, partDescription, intent } = input;
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-6-luna',
        reasoning: { effort: 'low' },
        instructions: openaiPrompt,
        input: [{ role: 'user', content: JSON.stringify({
          input: { vehicle, usage, part, partDescription, intent },
          jev: { model: jev.model, answers, super_normal_score: superNormalScore }
        }) }],
        text: { format: { type: 'json_schema', name: 'judgment_explanation', strict: true, schema: explanationSchema } },
        store: false
      }),
      redirect: 'manual',
      signal
    });
    if (!response.ok) return unavailable;
    const data = await response.json();
    if (data.status !== 'completed' || !Array.isArray(data.output)) return unavailable;
    const content = data.output.filter(item => item.type === 'message' && item.role === 'assistant')
      .flatMap(item => item.content ?? []);
    if (content.some(item => item.type === 'refusal')) return unavailable;
    const output = content.filter(item => item.type === 'output_text');
    if (output.length !== 1) return unavailable;
    const result = JSON.parse(output[0].text);
    const assessment = result?.input_assessment;
    if (!result || Object.keys(result).sort().join() !== 'comment,input_assessment' ||
        typeof result.comment !== 'string' || !result.comment.trim() ||
        !assessment || Object.keys(assessment).sort().join() !== 'has_caution,note' ||
        typeof assessment.has_caution !== 'boolean' || typeof assessment.note !== 'string' ||
        (assessment.has_caution && !assessment.note.trim())) return unavailable;
    return { status: 'completed', comment: result.comment, input_assessment: assessment };
  } catch {
    // Never forward upstream bodies, exceptions, or credentials.
    return unavailable;
  }
}
