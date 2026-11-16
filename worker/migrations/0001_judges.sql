CREATE TABLE judges (
  judge_id TEXT PRIMARY KEY NOT NULL,
  request_id TEXT,
  request_id_hmac TEXT NOT NULL,
  request_id_hmac_key_version INTEGER NOT NULL,
  resume_token_hash TEXT,
  complete_retry_token_hash TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'pending_payment', 'paid', 'processing', 'retryable',
    'result_ready', 'completed', 'expired', 'canceled'
  )),
  expired_reason TEXT,
  vehicle TEXT,
  usage TEXT,
  part TEXT,
  part_description TEXT,
  intent TEXT,
  stripe_session_id TEXT UNIQUE,
  stripe_payment_intent_id TEXT,
  stripe_creation_params TEXT,
  stripe_idempotency_key TEXT,
  stripe_account_id TEXT NOT NULL,
  stripe_api_version TEXT NOT NULL,
  stripe_livemode INTEGER NOT NULL,
  jev_result TEXT,
  comment TEXT,
  input_assessment TEXT,
  comment_status TEXT,
  processing_attempt_id TEXT,
  processing_started_at INTEGER,
  comment_started_at INTEGER,
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  result_ready_at INTEGER,
  completed_at INTEGER,
  expired_at INTEGER,
  canceled_at INTEGER,
  expires_at INTEGER,
  UNIQUE (request_id_hmac_key_version, request_id_hmac)
);
CREATE INDEX judges_by_expiration ON judges (status, expires_at);
CREATE INDEX judges_by_processing_start ON judges (status, processing_started_at);
CREATE INDEX judges_by_comment_start ON judges (status, comment_status, comment_started_at);
CREATE INDEX judges_by_completion ON judges (status, completed_at);
CREATE INDEX judges_by_expired_at ON judges (status, expired_at);
CREATE INDEX judges_by_canceled_at ON judges (status, canceled_at);
