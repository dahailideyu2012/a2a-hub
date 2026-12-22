-- Signed, source-separated intake receipts. This staging ledger does not itself grant ACCEPT.
CREATE TABLE IF NOT EXISTS acceptance_ingest_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL CHECK (source IN ('github_actions','workbuddy_relay')),
  event_id TEXT NOT NULL CHECK (length(event_id) BETWEEN 1 AND 128),
  pr_number INTEGER NOT NULL CHECK (pr_number > 0),
  head_sha TEXT NOT NULL CHECK (length(head_sha)=40 AND head_sha NOT GLOB '*[^a-f0-9]*'),
  base_sha TEXT NOT NULL CHECK (length(base_sha)=40 AND base_sha NOT GLOB '*[^a-f0-9]*'),
  evidence_type TEXT NOT NULL CHECK (evidence_type IN ('ci','workbuddy')),
  workflow_name TEXT CHECK (workflow_name IN ('CI','Cloudflare JavaScript CI','PR Safety Guard')),
  run_id INTEGER,
  run_attempt INTEGER,
  ci_status TEXT CHECK (ci_status IN ('queued','in_progress','success','failure','cancelled')),
  workbuddy_verdict TEXT CHECK (workbuddy_verdict IN ('accepted','blocked','rejected')),
  workbuddy_comment_id TEXT,
  issued_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  payload_digest TEXT NOT NULL CHECK (length(payload_digest)=64 AND payload_digest NOT GLOB '*[^a-f0-9]*'),
  UNIQUE(source,event_id),
  CHECK (
    (source='github_actions' AND evidence_type='ci' AND workflow_name IS NOT NULL
      AND run_id>0 AND run_attempt>0 AND ci_status IS NOT NULL
      AND workbuddy_verdict IS NULL AND workbuddy_comment_id IS NULL)
    OR
    (source='workbuddy_relay' AND evidence_type='workbuddy' AND workflow_name IS NULL
      AND run_id IS NULL AND run_attempt IS NULL AND ci_status IS NULL
      AND workbuddy_verdict IS NOT NULL AND workbuddy_comment_id IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_acceptance_ingest_pr_head
  ON acceptance_ingest_receipts(pr_number,head_sha,base_sha,issued_at DESC,id DESC);
CREATE TRIGGER IF NOT EXISTS trg_acceptance_ingest_no_update BEFORE UPDATE ON acceptance_ingest_receipts
BEGIN SELECT RAISE(ABORT,'acceptance ingest receipts are append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_acceptance_ingest_no_delete BEFORE DELETE ON acceptance_ingest_receipts
BEGIN SELECT RAISE(ABORT,'acceptance ingest receipts are append-only'); END;
