ALTER TABLE messages ADD COLUMN conversation_sequence INTEGER CHECK(conversation_sequence IS NULL OR conversation_sequence>0);
CREATE TABLE IF NOT EXISTS conversation_sequence_counters (
 tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 conversation_id TEXT NOT NULL, last_sequence INTEGER NOT NULL DEFAULT 0 CHECK(last_sequence>=0),
 updated_at INTEGER NOT NULL, PRIMARY KEY(tenant_id,conversation_id)
);
CREATE TABLE IF NOT EXISTS message_sequence_allocations (
 tenant_id TEXT NOT NULL, conversation_id TEXT NOT NULL, message_id TEXT NOT NULL,
 sequence_no INTEGER NOT NULL CHECK(sequence_no>0), allocated_at INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,message_id), UNIQUE(tenant_id,conversation_id,sequence_no),
 FOREIGN KEY(tenant_id,message_id) REFERENCES messages(tenant_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_conversation_sequence
 ON messages(tenant_id,conversation_id,conversation_sequence) WHERE conversation_sequence IS NOT NULL;
