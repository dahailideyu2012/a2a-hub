CREATE TABLE IF NOT EXISTS a2a_task_events (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, task_id TEXT NOT NULL,
 sequence_no INTEGER NOT NULL CHECK(sequence_no>0), event_key TEXT NOT NULL,
 event_type TEXT NOT NULL CHECK(event_type IN ('submitted','claimed','input_required','completed','failed','cancelled','retry_scheduled','recovered')),
 from_status TEXT, to_status TEXT NOT NULL CHECK(to_status IN ('submitted','working','input_required','completed','failed','canceled')),
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
 payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB '*[^0-9a-f]*'),
 occurred_at INTEGER NOT NULL CHECK(occurred_at>=0), recorded_at INTEGER NOT NULL CHECK(recorded_at>=occurred_at),
 UNIQUE(tenant_id,task_id,sequence_no), UNIQUE(tenant_id,event_key),
 FOREIGN KEY(tenant_id,task_id) REFERENCES a2a_tasks(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_a2a_task_events_history ON a2a_task_events(tenant_id,task_id,sequence_no DESC);
CREATE TRIGGER IF NOT EXISTS trg_a2a_task_events_no_update BEFORE UPDATE ON a2a_task_events BEGIN SELECT RAISE(ABORT,'task events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_a2a_task_events_no_delete BEFORE DELETE ON a2a_task_events BEGIN SELECT RAISE(ABORT,'task events are append-only'); END;
