CREATE TABLE IF NOT EXISTS acceptance_artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  evidence_id INTEGER NOT NULL REFERENCES acceptance_evidence(id) ON DELETE RESTRICT,
  artifact_key TEXT NOT NULL CHECK (length(artifact_key) BETWEEN 1 AND 128),
  sha256 TEXT NOT NULL CHECK (length(sha256)=64),
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  media_type TEXT NOT NULL CHECK (length(media_type) BETWEEN 1 AND 128),
  observed_at INTEGER NOT NULL CHECK (observed_at >= 0),
  UNIQUE(evidence_id,artifact_key)
);
CREATE INDEX IF NOT EXISTS idx_acceptance_artifacts_evidence
  ON acceptance_artifacts(evidence_id,artifact_key);
CREATE TRIGGER IF NOT EXISTS trg_acceptance_artifact_conflict
  BEFORE INSERT ON acceptance_artifacts
  WHEN EXISTS (
    SELECT 1 FROM acceptance_artifacts old
    WHERE old.evidence_id=NEW.evidence_id AND old.artifact_key=NEW.artifact_key
      AND (old.sha256!=NEW.sha256 OR old.size_bytes!=NEW.size_bytes OR old.media_type!=NEW.media_type)
  )
  BEGIN SELECT RAISE(ABORT,'acceptance artifact identity conflict'); END;
CREATE TRIGGER IF NOT EXISTS trg_acceptance_artifacts_no_update
  BEFORE UPDATE ON acceptance_artifacts BEGIN SELECT RAISE(ABORT,'acceptance artifacts are append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_acceptance_artifacts_no_delete
  BEFORE DELETE ON acceptance_artifacts BEGIN SELECT RAISE(ABORT,'acceptance artifacts are append-only'); END;
