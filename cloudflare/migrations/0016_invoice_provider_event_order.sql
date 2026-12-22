-- Prevent delayed invoice webhooks from overwriting a newer provider snapshot.
ALTER TABLE billing_invoices
  ADD COLUMN provider_event_created_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_billing_invoices_provider_event_order
  ON billing_invoices(tenant_id,provider,provider_invoice_id,provider_event_created_at DESC);
