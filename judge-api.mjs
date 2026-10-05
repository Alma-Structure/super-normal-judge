const endpoint = '/api/judge';
const axes = [
  ['original_character', 'Original character'],
  ['daily_usability', 'Daily usability'],
  ['performance_balance', 'Performance balance'],
  ['overall_integration', 'Overall integration']
];

// Jev's raw scores remain 0–3; factor.score is only the UI's 0–100 value.
export function mapJevResult(data) {
  const factors = axes.map(([id, label]) => {
    const answer = data?.answers?.[id];
    const rawScore = answer?.score;
    if (answer?.type !== 'score' || typeof rawScore !== 'number' ||
        !Number.isFinite(rawScore) || rawScore < 0 || rawScore > 3) {
      throw new Error('判定結果の形式が正しくありません。もう一度お試しください。');
    }
    return { id, label, rawScore, score: Math.round(rawScore / 3 * 100) };
  });
  return {
    source: 'jev',
    score: Math.round(factors.reduce((sum, factor) => sum + factor.rawScore, 0) / 12 * 100),
    factors
  };
}

export async function judgeModification(input) {
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(70000)
    });
  } catch {
    throw new Error('判定サービスに接続できませんでした。接続とローカルサーバーの起動を確認してください。');
  }
  if (!response.ok) {
    if (response.status === 429) {
      throw new Error('判定回数の上限に達しました。1分ほど待ってから再度お試しください。');
    }
    throw new Error(response.status === 400
      ? '入力内容を確認してください。5項目すべての入力が必要です。'
      : `判定サービスでエラーが発生しました（${response.status}）。時間をおいて再度お試しください。`);
  }
  let data;
  try { data = await response.json(); } catch {
    throw new Error('判定結果を読み取れませんでした。もう一度お試しください。');
  }
  return { ...mapJevResult(data), explanation: data.explanation };
}
