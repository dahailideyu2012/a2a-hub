const MAX_BODY_BYTES = 64 * 1024;
const SIGNATURE_TOLERANCE_SECONDS = 300;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA = /^[a-f0-9]{40}$/i;
const CI_WORKFLOWS = new Set(["CI", "Cloudflare JavaScript CI", "PR Safety Guard"]);
const CI_STATES = new Set(["queued", "in_progress", "success", "failure", "cancelled"]);
const WB_STATES = new Set(["accepted", "blocked", "rejected"]);
function validNow(value) { if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("now is invalid"); }
function hexBytes(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
function exactKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
}
async function digestHex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function verifyHmac(secret, timestamp, rawBody, signature) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode(timestamp + "." + rawBody));
}
function validateEnvelope(source, event, signedAt) {
  if (!event || typeof event !== "object" || Array.isArray(event) ||
      !ID.test(event.eventId || "") || !Number.isSafeInteger(event.prNumber) || event.prNumber < 1 ||
      !SHA.test(event.headSha || "") || !SHA.test(event.baseSha || "") ||
      !Number.isSafeInteger(event.issuedAt) || event.issuedAt < 1 ||
      Math.abs(event.issuedAt - signedAt) > SIGNATURE_TOLERANCE_SECONDS) {
    throw new TypeError("acceptance event envelope is invalid");
  }
  if (source === "github_actions") {
    if (!exactKeys(event, ["eventId","source","prNumber","headSha","baseSha","issuedAt","workflow","runId","runAttempt","status"]) ||
        event.source !== source || !CI_WORKFLOWS.has(event.workflow) ||
        !Number.isSafeInteger(event.runId) || event.runId < 1 ||
        !Number.isSafeInteger(event.runAttempt) || event.runAttempt < 1 ||
        !CI_STATES.has(event.status)) throw new TypeError("GitHub Actions evidence is invalid");
  } else if (source === "workbuddy_relay") {
    if (!exactKeys(event, ["eventId","source","prNumber","headSha","baseSha","issuedAt","verdict","commentId"]) ||
        event.source !== source || !WB_STATES.has(event.verdict) ||
        typeof event.commentId !== "string" || !/^\d{1,24}$/.test(event.commentId)) {
      throw new TypeError("WorkBuddy attestation is invalid");
    }
  } else throw new TypeError("acceptance evidence source is invalid");
}
export async function ingestSignedAcceptanceEvent(db, {
  source, secret, timestamp, rawBody, signature, now = Math.floor(Date.now() / 1000),
} = {}) {
  validNow(now);
  if (!db || typeof db.prepare !== "function") throw new TypeError("database is invalid");
  if (!["github_actions", "workbuddy_relay"].includes(source)) throw new TypeError("source is invalid");
  if (typeof secret !== "string" || secret.length < 32) throw new TypeError("source secret is invalid");
  if (typeof rawBody !== "string" || new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) throw new TypeError("rawBody is invalid");
  if (typeof timestamp !== "string" || !/^\d{1,12}$/.test(timestamp)) throw new TypeError("timestamp is invalid");
  const signedAt = Number(timestamp);
  if (!Number.isSafeInteger(signedAt) || Math.abs(now - signedAt) > SIGNATURE_TOLERANCE_SECONDS) throw new TypeError("signature timestamp is out of range");
  const signatureBytes = hexBytes(signature);
  if (!signatureBytes || !(await verifyHmac(secret, timestamp, rawBody, signatureBytes))) throw new TypeError("signature is invalid");
  let event;
  try { event = JSON.parse(rawBody); } catch { throw new TypeError("event JSON is invalid"); }
  validateEnvelope(source, event, signedAt);
  const digest = await digestHex(rawBody);
  const selectPrior = () => db.prepare(
    "SELECT payload_digest,pr_number,head_sha,base_sha FROM acceptance_ingest_receipts WHERE source=? AND event_id=? LIMIT 1",
  ).bind(source, event.eventId).first();
  const prior = await selectPrior();
  if (prior) {
    if (prior.payload_digest !== digest || prior.pr_number !== event.prNumber ||
        prior.head_sha !== event.headSha.toLowerCase() || prior.base_sha !== event.baseSha.toLowerCase()) {
      const error = new Error("acceptance event id conflicts with different content");
      error.code = "acceptance_event_conflict"; throw error;
    }
    return { accepted: true, duplicate: true, source, eventId: event.eventId };
  }
  const result = await db.prepare(
    "INSERT OR IGNORE INTO acceptance_ingest_receipts(source,event_id,pr_number,head_sha,base_sha,evidence_type,workflow_name,run_id,run_attempt,ci_status,workbuddy_verdict,workbuddy_comment_id,issued_at,received_at,payload_digest) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ).bind(source,event.eventId,event.prNumber,event.headSha.toLowerCase(),event.baseSha.toLowerCase(),
    source === "github_actions" ? "ci" : "workbuddy",
    source === "github_actions" ? event.workflow : null,
    source === "github_actions" ? event.runId : null,
    source === "github_actions" ? event.runAttempt : null,
    source === "github_actions" ? event.status : null,
    source === "workbuddy_relay" ? event.verdict : null,
    source === "workbuddy_relay" ? event.commentId : null,event.issuedAt,now,digest).run();
  if (Number(result?.meta?.changes || 0) === 1) return { accepted: true, duplicate: false, source, eventId: event.eventId };
  const raced = await selectPrior();
  if (!raced || raced.payload_digest !== digest || raced.pr_number !== event.prNumber ||
      raced.head_sha !== event.headSha.toLowerCase() || raced.base_sha !== event.baseSha.toLowerCase()) {
    const error = new Error("acceptance event id conflicts with concurrent content");
    error.code = "acceptance_event_conflict"; throw error;
  }
  return { accepted: true, duplicate: true, source, eventId: event.eventId };
}
export async function getAcceptanceIngestSnapshot(db, { prNumber, headSha, baseSha } = {}) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("database is invalid");
  if (!Number.isSafeInteger(prNumber) || prNumber < 1 || !SHA.test(headSha || "") || !SHA.test(baseSha || "")) {
    throw new TypeError("acceptance snapshot key is invalid");
  }
  const rows = await db.prepare(
    "SELECT evidence_type,workflow_name,ci_status,workbuddy_verdict,workbuddy_comment_id FROM acceptance_ingest_receipts WHERE pr_number=? AND head_sha=? AND base_sha=? ORDER BY issued_at DESC,id DESC",
  ).bind(prNumber,headSha.toLowerCase(),baseSha.toLowerCase()).all();
  const snapshot = { prNumber,headSha:headSha.toLowerCase(),baseSha:baseSha.toLowerCase(),
    pythonCiStatus:"missing",jsCiStatus:"missing",safetyGuardStatus:"missing",
    workbuddyStatus:"missing",workbuddyCommentId:null };
  const seen = new Set();
  for (const row of rows.results || []) {
    if (row.evidence_type === "workbuddy" && snapshot.workbuddyStatus === "missing") {
      snapshot.workbuddyStatus = row.workbuddy_verdict;
      snapshot.workbuddyCommentId = row.workbuddy_comment_id;
    }
    if (row.evidence_type !== "ci" || seen.has(row.workflow_name)) continue;
    seen.add(row.workflow_name);
    if (row.workflow_name === "CI") snapshot.pythonCiStatus = row.ci_status;
    if (row.workflow_name === "Cloudflare JavaScript CI") snapshot.jsCiStatus = row.ci_status;
    if (row.workflow_name === "PR Safety Guard") snapshot.safetyGuardStatus = row.ci_status;
  }
  return snapshot;
}
