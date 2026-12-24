CREATE TABLE IF NOT EXISTS billing_invoice_reconciliations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 128),
  provider_invoice_id TEXT NOT NULL CHECK (length(provider_invoice_id) BETWEEN 1 AND 128),
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  expected_digest TEXT NOT NULL CHECK (length(expected_digest)=64),
  provider_digest TEXT NOT NULL CHECK (length(provider_digest)=64),
  status TEXT NOT NULL CHECK (status IN ('matched','mismatch')),
  discrepancies_json TEXT NOT NULL CHECK (json_valid(discrepancies_json)),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  UNIQUE(tenant_id,provider,provider_invoice_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_invoice_reconciliation_tenant_time
  ON billing_invoice_reconciliations(tenant_id,created_at DESC,id DESC);
CREATE TRIGGER IF NOT EXISTS trg_invoice_reconciliation_no_update
  BEFORE UPDATE ON billing_invoice_reconciliations BEGIN SELECT RAISE(ABORT,'invoice reconciliation ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_invoice_reconciliation_no_delete
  BEFORE DELETE ON billing_invoice_reconciliations BEGIN SELECT RAISE(ABORT,'invoice reconciliation ledger is append-only'); END;
