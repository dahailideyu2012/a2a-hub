CREATE TABLE IF NOT EXISTS message_delivery_receipts (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, message_id TEXT NOT NULL,
 receipt_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('accepted','delivered','failed','read')),
 payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB '*[^0-9a-f]*'),
 occurred_at INTEGER NOT NULL CHECK(occurred_at>=0), recorded_at INTEGER NOT NULL CHECK(recorded_at>=occurred_at),
 UNIQUE(tenant_id,receipt_id),
 FOREIGN KEY(tenant_id,message_id) REFERENCES messages(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_message_receipts_message_time ON message_delivery_receipts(tenant_id,message_id,occurred_at DESC,receipt_id);
