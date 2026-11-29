import { mapJevResult } from '../../judge-api.mjs';
import { fetchJev } from './jev.js';
import { generateExplanation } from './openai.js';

export const day = 24 * 60 * 60;
export const processingStaleAfter = 20;
export const commentStaleAfter = 15;
export const now = () => Math.floor(Date.now() / 1000);

export function getJudge(db, id) {
  return db.prepare('SELECT * FROM judges WHERE judge_id = ?').bind(id).first();
}

export const clearContent = `
  request_id = NULL, resume_token_hash = NULL, vehicle = NULL, usage = NULL,
  part = NULL, part_description = NULL, intent = NULL, stripe_creation_params = NULL,
  stripe_idempotency_key = NULL, expires_at = NULL, jev_result = NULL, comment = NULL,
  input_assessment = NULL, comment_status = NULL, processing_attempt_id = NULL,
  processing_started_at = NULL, comment_started_at = NULL, payment_reconcile_after = 0,
  deletion_closed_at = CASE WHEN deletion_requested_at IS NOT NULL
    THEN COALESCE(deletion_closed_at, unixepoch()) ELSE deletion_closed_at END
`;

const inputFor = row => ({
  vehicle: row.vehicle, usage: row.usage, part: row.part,
  partDescription: row.part_description, intent: row.intent
});

export function judgmentState(row) {
  if (row.deletion_requested_at != null) return {};
  if (row.status === 'processing') return { processing_started_at: row.processing_started_at };
  if (row.status !== 'result_ready') return {};
  if (row.comment_status === 'pending') {
    return { comment_status: 'pending', comment_started_at: row.comment_started_at };
  }
  return {
    comment_status: row.comment_status,
    result: {
      ...JSON.parse(row.jev_result),
      id: row.judge_id,
      judge_id: row.judge_id,
      judgedAt: new Date(row.result_ready_at * 1000).toISOString(),
      input: inputFor(row),
      explanation: row.comment_status === 'succeeded' ? {
        status: 'completed', comment: row.comment, input_assessment: JSON.parse(row.input_assessment)
      } : { status: 'unavailable' }
    }
  };
}

export function judgmentRecovery(db, row, at) {
  if (row.deletion_requested_at != null) return null;
  const { judge_id: id, status, processing_attempt_id: attempt, comment_started_at: commentAt } = row;
  const stale = status === 'processing' && row.processing_started_at < at - processingStaleAfter;
  if ((stale || ['paid', 'retryable', 'result_ready'].includes(status)) && row.expires_at <= at) {
    const reason = status === 'result_ready' ? 'result_retention_timeout' : 'unfinished_judge_timeout';
    return db.prepare(`
      UPDATE judges SET status = 'expired', expired_at = ?, expired_reason = ?, ${clearContent}
      WHERE judge_id = ? AND status = ? AND expires_at <= ?
        AND (status != 'processing' OR (processing_attempt_id = ? AND processing_started_at < ?))
    `).bind(at, reason, id, status, at, attempt, at - processingStaleAfter);
  } else if (stale) {
    return db.prepare(`
      UPDATE judges SET status = 'retryable', processing_attempt_id = NULL, processing_started_at = NULL
      WHERE judge_id = ? AND status = 'processing' AND deletion_requested_at IS NULL AND processing_attempt_id = ?
        AND processing_started_at < ? AND expires_at > ?
    `).bind(id, attempt, at - processingStaleAfter, at);
  } else if (status === 'result_ready' && row.comment_status === 'pending' && commentAt <= at - commentStaleAfter) {
    return db.prepare(`
      UPDATE judges SET comment_status = 'failed'
      WHERE judge_id = ? AND status = 'result_ready' AND comment_status = 'pending'
        AND processing_attempt_id = ? AND comment_started_at = ? AND comment_started_at <= ?
    `).bind(id, attempt, commentAt, at - commentStaleAfter);
  }
  return null;
}

export async function refreshJudgment(db, row) {
  const recovery = judgmentRecovery(db, row, now());
  if (!recovery) return row;
  await recovery.run();
  return getJudge(db, row.judge_id);
}

async function judge(row, env, startedAt) {
  const db = env.JUDGES_DB;
  const { judge_id: id, processing_attempt_id: attempt } = row;
  const input = inputFor(row);
  const canSend = async status => {
    const current = await getJudge(db, id);
    return current?.deletion_requested_at == null && current?.status === status &&
      current.processing_attempt_id === attempt && (status !== 'result_ready' || current.comment_status === 'pending');
  };
  const deadline = startedAt + 27000;
  const jevDeadline = startedAt + 15000;
  let jev, result;
  try {
    if (!env.TYPESAFE_API_KEY || Date.now() >= jevDeadline) throw new Error();
    if (!await canSend('processing')) return;
    const upstream = await fetchJev(input, env, AbortSignal.timeout(jevDeadline - Date.now()));
    if (!upstream.ok) throw new Error();
    jev = await upstream.json();
    if (Date.now() >= jevDeadline) throw new Error();
    result = mapJevResult(jev);
    result.verdict = result.score >= 80 ? 'SUPER_NORMAL' : result.score >= 60 ? 'BORDERLINE' : 'NOT_SUPER_NORMAL';
  } catch {
    await db.prepare(`
      UPDATE judges SET status = 'retryable', processing_attempt_id = NULL, processing_started_at = NULL
      WHERE judge_id = ? AND status = 'processing' AND deletion_requested_at IS NULL AND processing_attempt_id = ?
    `).bind(id, attempt).run();
    return;
  }

  const at = now();
  const saved = await db.prepare(`
    UPDATE judges SET status = 'result_ready', jev_result = ?, result_ready_at = ?,
      expires_at = ?, comment_status = 'pending', comment_started_at = ?
    WHERE judge_id = ? AND status = 'processing' AND deletion_requested_at IS NULL AND processing_attempt_id = ?
      AND expires_at > unixepoch()
    RETURNING judge_id
  `).bind(JSON.stringify(result), at, at + day, at, id, attempt).first();
  if (!saved) return;

  // Leave time within the internal deadline for the final D1 update.
  if (!await canSend('result_ready')) return;
  const timeout = Math.min(10000, deadline - Date.now() - 1000);
  const explanation = timeout > 0 && await generateExplanation(input, jev, env, AbortSignal.timeout(timeout));
  const succeeded = explanation?.status === 'completed' && Date.now() < deadline;
  const pending = `WHERE judge_id = ? AND status = 'result_ready' AND deletion_requested_at IS NULL AND comment_status = 'pending'
    AND processing_attempt_id = ? AND comment_started_at = ?`;
  if (succeeded) {
    const commented = await db.prepare(`
      UPDATE judges SET comment_status = 'succeeded', comment = ?, input_assessment = ?
      ${pending} AND unixepoch('subsec') * 1000 < ? AND unixepoch('subsec') < comment_started_at + ${commentStaleAfter}
      RETURNING judge_id
    `).bind(explanation.comment, JSON.stringify(explanation.input_assessment), id, attempt, at, deadline).first();
    if (commented) return;
  }
  await db.prepare(`UPDATE judges SET comment_status = 'failed' ${pending}`).bind(id, attempt, at).run();
}

export async function startJudgment(env, ctx, row, expected) {
  if (row.deletion_requested_at != null || row.status !== expected) return { row, started: false };
  if (typeof ctx?.waitUntil !== 'function') throw new Error('Background execution unavailable');

  const startedAt = Date.now();
  const at = Math.floor(startedAt / 1000);
  const db = env.JUDGES_DB;
  const attempt = await db.prepare(`
    UPDATE judges SET status = 'processing', processing_attempt_id = ?, processing_started_at = ?
    WHERE judge_id = ? AND status = ? AND deletion_requested_at IS NULL AND expires_at > unixepoch()
    RETURNING *
  `).bind(crypto.randomUUID(), at, row.judge_id, expected).first();
  if (!attempt) return { row: await refreshJudgment(db, await getJudge(db, row.judge_id)), started: false };

  // Interrupted writes leave a recoverable processing or comment-pending state.
  ctx.waitUntil(judge(attempt, env, startedAt).catch(() => {}));
  return { row: attempt, started: true };
}

export async function completeJudgment(db, row, retryHash) {
  if (row.deletion_requested_at != null || row.status !== 'result_ready' || !['succeeded', 'failed'].includes(row.comment_status)) return row;
  const at = now();
  return await db.prepare(`
    UPDATE judges SET status = 'completed', completed_at = ?, complete_retry_token_hash = ?, ${clearContent}
    WHERE judge_id = ? AND status = 'result_ready' AND deletion_requested_at IS NULL AND comment_status IN ('succeeded', 'failed')
      AND expires_at > unixepoch()
    RETURNING *
  `).bind(at, retryHash, row.judge_id).first() ?? refreshJudgment(db, await getJudge(db, row.judge_id));
}
