// These statements are used only by the operator CLI, never by a public route.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export function privacyScope({ judgeId, mode, account }) {
  if (!uuid.test(judgeId) || !['test', 'live'].includes(mode) || !/^acct_[A-Za-z0-9]+$/.test(account)) {
    throw new Error('Invalid judge ID, payment mode or Stripe account');
  }
  return `judge_id = '${judgeId}' AND stripe_livemode = ${Number(mode === 'live')} AND stripe_account_id = '${account}'`;
}

export function privacyInspection(scope) {
  // Deliberately exclude input, output, hashes, authentication and checkout parameters.
  return `SELECT judge_id, status, stripe_account_id, stripe_livemode,
    stripe_session_id, stripe_payment_intent_id, created_at, paid_at,
    result_ready_at, completed_at, expired_at, canceled_at,
    deletion_requested_at, content_deleted_at, deletion_closed_at,
    (vehicle IS NOT NULL OR usage IS NOT NULL OR part IS NOT NULL OR
     part_description IS NOT NULL OR intent IS NOT NULL OR jev_result IS NOT NULL OR
     comment IS NOT NULL OR input_assessment IS NOT NULL) AS has_content,
    (resume_token_hash IS NOT NULL OR complete_retry_token_hash IS NOT NULL) AS has_authentication,
    (stripe_creation_params IS NOT NULL OR stripe_idempotency_key IS NOT NULL) AS has_checkout_recovery
    FROM judges WHERE ${scope}`;
}

export function privacyErasure(scope) {
  // One atomic UPDATE fences processing attempts and erases content. Keep only
  // pending-payment identifiers/timestamps until Stripe's state is known.
  // Repeat execution does not move retention dates or extend reconciliation delays.
  return `UPDATE judges SET
    deletion_requested_at = COALESCE(deletion_requested_at, unixepoch()),
    content_deleted_at = COALESCE(content_deleted_at, unixepoch()),
    deletion_closed_at = CASE WHEN status = 'pending_payment' THEN deletion_closed_at
      ELSE COALESCE(deletion_closed_at, completed_at, expired_at, canceled_at, unixepoch()) END,
    request_id = NULL, resume_token_hash = NULL, complete_retry_token_hash = NULL,
    vehicle = NULL, usage = NULL, part = NULL, part_description = NULL, intent = NULL,
    jev_result = NULL, comment = NULL, input_assessment = NULL, comment_status = NULL,
    processing_attempt_id = NULL, processing_started_at = NULL, comment_started_at = NULL,
    stripe_creation_params = NULL, stripe_idempotency_key = NULL,
    expires_at = CASE WHEN status = 'pending_payment' THEN MIN(expires_at, unixepoch()) ELSE NULL END,
    payment_reconcile_after = CASE WHEN deletion_requested_at IS NULL THEN 0 ELSE payment_reconcile_after END
    WHERE ${scope}`;
}
