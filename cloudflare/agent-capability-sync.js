const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256 = /^[a-f0-9]{64}$/i;

function validId(value, name) {
  if (typeof value !== "string" || !ID.test(value)) throw new TypeError(name + " is invalid");
}
function canonicalCapabilities(value) {
  if (!Array.isArray(value) || value.length > 500) throw new RangeError("capabilities are invalid");
  const seen = new Set();
  const normalized = value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new TypeError("capability is invalid");
    validId(item.id, "capability id");
    if (typeof item.version !== "string" || !item.version || item.version.length > 128) throw new TypeError("capability version is invalid");
    if (seen.has(item.id)) throw new TypeError("duplicate capability id");
    seen.add(item.id);
    return { id: item.id, version: item.version };
  }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return normalized;
}

export async function syncRemoteCapabilitySnapshot(db, input) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new TypeError("D1 database is required");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("input is invalid");
  const { tenantId, agentId, revision, etag = null, now = Math.floor(Date.now() / 1000) } = input;
  validId(tenantId, "tenantId");
  validId(agentId, "agentId");
  if (!Number.isSafeInteger(revision) || revision < 1) throw new RangeError("revision is invalid");
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("now is invalid");
  if (etag !== null && (typeof etag !== "string" || etag.length > 512 || /[\r\n]/.test(etag))) throw new TypeError("etag is invalid");
  const capabilities = canonicalCapabilities(input.capabilities);
  const snapshotJson = JSON.stringify(capabilities);
  const removed = [];
  const current = await db.prepare(
    "SELECT remote_capability_revision,remote_capabilities_json FROM agents WHERE tenant_id=? AND id=? AND status='active' LIMIT 1"
  ).bind(tenantId, agentId).first();
  if (!current) return { applied: false, reason: "agent_not_active_or_missing", revision: null, removed };
  const currentRevision = Number(current.remote_capability_revision || 0);
  if (revision < currentRevision) return { applied: false, reason: "stale_remote_revision", revision: currentRevision, removed };
  if (revision === currentRevision) {
    const same = current.remote_capabilities_json === snapshotJson;
    return { applied: false, reason: same ? "already_current" : "revision_content_conflict", revision: currentRevision, removed };
  }
  let previous = [];
  try { previous = JSON.parse(current.remote_capabilities_json || "[]"); } catch { previous = []; }
  const nextIds = new Set(capabilities.map((item) => item.id));
  for (const item of previous) if (item && typeof item.id === "string" && !nextIds.has(item.id)) removed.push(item.id);
  removed.sort();
  const update = db.prepare(
    "UPDATE agents SET remote_capability_revision=?,remote_capabilities_json=?,remote_capability_synced_at=?,remote_capability_etag=? WHERE tenant_id=? AND id=? AND status='active' AND remote_capability_revision<?"
  ).bind(revision, snapshotJson, now, etag, tenantId, agentId, revision);
  const event = db.prepare(
    "INSERT INTO agent_capability_sync_events(tenant_id,agent_id,revision,snapshot_json,removed_ids_json,synced_at) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM agents WHERE tenant_id=? AND id=? AND status='active' AND remote_capability_revision=? AND remote_capabilities_json=?) ON CONFLICT(tenant_id,agent_id,revision) DO NOTHING"
  ).bind(tenantId, agentId, revision, snapshotJson, JSON.stringify(removed), now, tenantId, agentId, revision, snapshotJson);
  const results = await db.batch([update, event]);
  const changed = Number(results?.[0]?.meta?.changes || 0);
  if (changed !== 1) {
    const latest = await db.prepare(
      "SELECT remote_capability_revision,remote_capabilities_json FROM agents WHERE tenant_id=? AND id=? AND status='active' LIMIT 1"
    ).bind(tenantId, agentId).first();
    if (!latest) return { applied: false, reason: "agent_not_active_or_missing", revision: null, removed: [] };
    const latestRevision = Number(latest.remote_capability_revision || 0);
    return { applied: false, reason: latestRevision === revision && latest.remote_capabilities_json === snapshotJson ? "already_current" : "concurrent_revision_won", revision: latestRevision, removed: [] };
  }
  return { applied: true, reason: null, revision, removed };
}
