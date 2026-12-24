const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256 = /^[a-f0-9]{64}$/i;
function valid(value, name) { if (typeof value !== "string" || !ID.test(value)) throw new TypeError(name + " is invalid"); }

export async function recordInvoiceReconciliation(db, input) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("D1 database is required");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("input is invalid");
  const { tenantId, provider, providerInvoiceId, idempotencyKey, expectedDigest, providerDigest, status, discrepancies = [], now = Math.floor(Date.now()/1000) } = input;
  valid(tenantId, "tenantId"); valid(provider, "provider"); valid(providerInvoiceId, "providerInvoiceId"); valid(idempotencyKey, "idempotencyKey");
  if (!SHA256.test(expectedDigest || "") || !SHA256.test(providerDigest || "")) throw new TypeError("invoice digest is invalid");
  if (!["matched","mismatch"].includes(status)) throw new TypeError("reconciliation status is invalid");
  if (!Array.isArray(discrepancies) || discrepancies.length > 1000 || discrepancies.some(x => !x || typeof x !== "object" || Array.isArray(x))) throw new TypeError("discrepancies are invalid");
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("now is invalid");
  const detailsJson = JSON.stringify(discrepancies);
  const insert = await db.prepare(
    "INSERT INTO billing_invoice_reconciliations(tenant_id,provider,provider_invoice_id,idempotency_key,expected_digest,provider_digest,status,discrepancies_json,created_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,provider,provider_invoice_id,idempotency_key) DO NOTHING"
  ).bind(tenantId,provider,providerInvoiceId,idempotencyKey,expectedDigest.toLowerCase(),providerDigest.toLowerCase(),status,detailsJson,now).run();
  const row = await db.prepare(
    "SELECT expected_digest,provider_digest,status,discrepancies_json,created_at FROM billing_invoice_reconciliations WHERE tenant_id=? AND provider=? AND provider_invoice_id=? AND idempotency_key=? LIMIT 1"
  ).bind(tenantId,provider,providerInvoiceId,idempotencyKey).first();
  if (!row) throw new Error("invoice reconciliation was not persisted");
  if (row.expected_digest !== expectedDigest.toLowerCase() || row.provider_digest !== providerDigest.toLowerCase() || row.status !== status || row.discrepancies_json !== detailsJson) {
    const error = new Error("invoice reconciliation idempotency key conflicts with different content");
    error.code = "reconciliation_conflict";
    throw error;
  }
  return { created: Number(insert.meta?.changes || 0) === 1, replayed: Number(insert.meta?.changes || 0) !== 1, status: row.status, createdAt: row.created_at };
}
