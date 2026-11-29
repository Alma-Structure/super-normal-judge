-- Content erasure is independent of payment/fulfillment status.
ALTER TABLE judges ADD COLUMN deletion_requested_at INTEGER;
ALTER TABLE judges ADD COLUMN content_deleted_at INTEGER;
ALTER TABLE judges ADD COLUMN deletion_closed_at INTEGER;
CREATE INDEX judges_by_deletion_closed_at ON judges (deletion_closed_at)
  WHERE deletion_closed_at IS NOT NULL;
