import { commentStaleAfter, day, judgmentRecovery, now, processingStaleAfter } from './lifecycle.js';
import { paidMode, reconcileExpiredPayments, stripeMode } from './payments.js';

export async function cleanupJudges(env) {
  if (!paidMode(env)) return;
  const db = env.JUDGES_DB;
  if (!db) throw new Error('JUDGE cleanup is not configured');
  const at = now();
  const stripeScope = [stripeMode(env), env.STRIPE_ACCOUNT_ID];
  const stripeFilter = 'stripe_livemode = ? AND stripe_account_id = ?';

  // Keep the scheduled run within the D1 query budget even when every batch is full.
  const recoveryLimit = 7;
  const recoveryFields = 'deletion_requested_at, judge_id, status, expires_at, processing_attempt_id, processing_started_at, comment_status, comment_started_at';
  const recoveryCandidates = await db.batch([
    db.prepare(`
      SELECT ${recoveryFields} FROM judges WHERE ${stripeFilter} AND deletion_requested_at IS NULL AND status IN ('paid', 'retryable', 'result_ready') AND expires_at <= ?
      ORDER BY status, expires_at LIMIT ?
    `).bind(...stripeScope, at, recoveryLimit),
    db.prepare(`
      SELECT ${recoveryFields} FROM judges WHERE ${stripeFilter} AND deletion_requested_at IS NULL AND status = 'processing' AND processing_started_at < ?
      ORDER BY processing_started_at LIMIT ?
    `).bind(...stripeScope, at - processingStaleAfter, recoveryLimit),
    db.prepare(`
      SELECT ${recoveryFields} FROM judges WHERE ${stripeFilter} AND deletion_requested_at IS NULL AND status = 'result_ready' AND comment_status = 'pending'
        AND comment_started_at <= ? AND expires_at > ?
      ORDER BY comment_started_at LIMIT ?
    `).bind(...stripeScope, at - commentStaleAfter, at, recoveryLimit)
  ]);
  const statements = recoveryCandidates.flatMap(({ results }) =>
    results.map(row => judgmentRecovery(db, row, at)).filter(Boolean));
  if (statements.length) await db.batch(statements);

  // Limit the work per run and use the per-status retention indexes.
  const retention = [['completed', 'completed_at'], ['expired', 'expired_at'], ['canceled', 'canceled_at']];
  await db.batch([
    db.prepare(`
      UPDATE judges SET complete_retry_token_hash = NULL WHERE judge_id IN (
        SELECT judge_id FROM judges WHERE ${stripeFilter} AND deletion_requested_at IS NULL AND status = 'completed' AND complete_retry_token_hash IS NOT NULL
          AND completed_at <= ? ORDER BY completed_at LIMIT 100
      )
    `).bind(...stripeScope, at - day),
    db.prepare(`
      DELETE FROM judges WHERE judge_id IN (
        SELECT judge_id FROM judges WHERE ${stripeFilter} AND deletion_closed_at IS NOT NULL
          AND status != 'pending_payment'
          AND deletion_closed_at <= unixepoch(?, 'unixepoch', '-2 years')
          AND unixepoch(deletion_closed_at, 'unixepoch', '+2 years') <= ?
        ORDER BY deletion_closed_at LIMIT 100
      )
    `).bind(...stripeScope, at, at),
    ...retention.map(([status, column]) => db.prepare(`
      DELETE FROM judges WHERE judge_id IN (
        SELECT judge_id FROM judges WHERE ${stripeFilter} AND status = ? AND ${column} <= unixepoch(?, 'unixepoch', '-2 years')
          AND unixepoch(${column}, 'unixepoch', '+2 years') <= ?
        ORDER BY ${column} LIMIT 100
      )
    `).bind(...stripeScope, status, at, at))
  ]);
  await reconcileExpiredPayments(env, at);
}
