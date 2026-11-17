ALTER TABLE judges ADD COLUMN payment_reconcile_after INTEGER NOT NULL DEFAULT 0;

CREATE INDEX judges_by_payment_reconciliation
  ON judges (MAX(expires_at, payment_reconcile_after))
  WHERE status = 'pending_payment';

CREATE INDEX judges_by_completion_retry
  ON judges (completed_at)
  WHERE status = 'completed' AND complete_retry_token_hash IS NOT NULL;
