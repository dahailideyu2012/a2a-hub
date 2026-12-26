const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DIGEST = /^[0-9a-f]{64}$/;
function validTime(value, name) { if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(name + " must be a non-negative safe integer"); }
function validate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("snapshot must be an object");
  for (const key of ["tenantId", "agentId"]) if (typeof input[key] !== "string" || !ID.test(input[key])) throw new TypeError(key + " is invalid");
  if (!Number.isSafeInteger(input.revision) || input.revision < 1) throw new TypeError("revision must be a positive safe integer");
  if (typeof input.digest !== "string" || !DIGEST.test(input.digest)) throw new TypeError("digest must be lowercase SHA-256 hex");
  validTime(input.observedAt, "observedAt"); validTime(input.expiresAt, "expiresAt"); validTime(input.now, "now");
  if (input.expiresAt <= input.observedAt || input.observedAt > input.now || input.expiresAt <= input.now) throw new RangeError("snapshot time window is invalid");
  const encoded = JSON.stringify(input.capabilities);
  if (!input.capabilities || typeof input.capabilities !== "object" || Array.isArray(input.capabilities) || encoded.length > 16384) throw new TypeError("capabilities must be an object no larger than 16 KiB");
  return encoded;
}

const INSERT_REVISION = "INSERT INTO agent_capability_revisions(tenant_id,agent_id,revision,digest,capabilities_json,observed_at,expires_at,created_at) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM agents WHERE tenant_id=? AND id=? AND status!='disabled') AND NOT EXISTS(SELECT 1 FROM agent_capability_revisions WHERE tenant_id=? AND agent_id=? AND revision>=?) ON CONFLICT(tenant_id,agent_id,revision) DO NOTHING RETURNING revision";
const UPDATE_CURRENT = "UPDATE agents SET capabilities_json=?,updated_at=? WHERE tenant_id=? AND id=? AND status!='disabled' AND EXISTS(SELECT 1 FROM agent_capability_revisions WHERE tenant_id=? AND agent_id=? AND revision=? AND digest=? AND capabilities_json=?) AND NOT EXISTS(SELECT 1 FROM agent_capability_revisions WHERE tenant_id=? AND agent_id=? AND revision>?)";

export async function persistAgentCapabilityRevision(db, input) {
  const capabilitiesJson = validate(input);
  const {tenantId,agentId,revision,digest,observedAt,expiresAt,now} = input;
  const inserted = db.prepare(INSERT_REVISION).bind(tenantId,agentId,revision,digest,capabilitiesJson,observedAt,expiresAt,now,tenantId,agentId,tenantId,agentId,revision);
  const current = db.prepare(UPDATE_CURRENT).bind(capabilitiesJson,now,tenantId,agentId,tenantId,agentId,revision,digest,capabilitiesJson,tenantId,agentId,revision);
  const results = await db.batch([inserted,current]);
  if (Number(results?.[0]?.meta?.changes || 0) === 1) return {status:"stored",revision,digest};
  const existing = await db.prepare("SELECT revision,digest,capabilities_json FROM agent_capability_revisions WHERE tenant_id=? AND agent_id=? ORDER BY revision DESC LIMIT 1").bind(tenantId,agentId).first();
  if (!existing) {
    const agent = await db.prepare("SELECT status FROM agents WHERE tenant_id=? AND id=? LIMIT 1").bind(tenantId,agentId).first();
    if (!agent || agent.status === "disabled") return {status:"agent_unavailable"};
    throw new Error("capability revision insert did not complete");
  }
  if (Number(existing.revision) === revision) return existing.digest === digest && existing.capabilities_json === capabilitiesJson ? {status:"replayed",revision,digest} : {status:"revision_conflict"};
  return {status:"stale_revision",latestRevision:Number(existing.revision)};
}

export async function getAgentCapabilityRevision(db, tenantId, agentId, revision) {
  if (typeof tenantId !== "string" || !ID.test(tenantId) || typeof agentId !== "string" || !ID.test(agentId)) throw new TypeError("tenantId and agentId are invalid");
  if (!Number.isSafeInteger(revision) || revision < 1) throw new TypeError("revision is invalid");
  const row = await db.prepare("SELECT revision,digest,capabilities_json,observed_at,expires_at,created_at FROM agent_capability_revisions WHERE tenant_id=? AND agent_id=? AND revision=? LIMIT 1").bind(tenantId,agentId,revision).first();
  if (!row) return null;
  return {revision:Number(row.revision),digest:row.digest,capabilities:JSON.parse(row.capabilities_json),observedAt:row.observed_at,expiresAt:row.expires_at,createdAt:row.created_at};
}
