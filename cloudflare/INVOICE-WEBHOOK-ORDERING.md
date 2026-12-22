# Invoice webhook ordering and billing consistency (T1688–T1692)

Verified invoice events now carry the provider's event creation timestamp into the invoice snapshot. The latest applied timestamp is stored in `billing_invoices.provider_event_created_at`.

The invoice upsert is tenant-fenced and only advances when the incoming provider timestamp is greater than or equal to the stored watermark. A delayed older event cannot change invoice status, amount paid, or payment timestamp. Its provider event ID and payload digest are still recorded, and the event ledger marks it rejected with `stale_invoice_event`.

Provider event time and local webhook receipt time remain separate: provider time orders invoice state; local time records receipt/processing and audit chronology. Existing invoice rows are backfilled with zero so the first signed provider event can advance them.

Validation:
- `node --test cloudflare/billing-webhook.test.mjs cloudflare/subscription-billing.test.mjs`
- `pytest -q tests/test_cloudflare_invoice_event_order_sqlite.py`
- Full migration chain on a clean SQLite database.
