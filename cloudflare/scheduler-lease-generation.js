const TASK_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TOKEN = /^[a-f0-9]{32}$/i;
function validate(now, taskKey, leaseToken, generation) {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("now is invalid");
  if (typeof taskKey !== "string" || !TASK_KEY.test(taskKey) || typeof leaseToken !== "string" || !TOKEN.test(leaseToken)) throw new TypeError("lease identity is invalid");
  if (!Number.isSafeInteger(generation) || generation < 1) throw new RangeError("lease generation is invalid");
}
export async function renewAutomationTaskLeaseFenced(db, taskKey, leaseToken, generation, now = Math.floor(Date.now()/1000), leaseSeconds = 120) {
  validate(now, taskKey, leaseToken, generation);
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 15 || leaseSeconds > 3600) throw new RangeError("leaseSeconds is invalid");
  const expiresAt = now + leaseSeconds;
  if (!Number.isSafeInteger(expiresAt)) throw new RangeError("lease expiry is invalid");
  const row = await db.prepare(
    "UPDATE automation_tasks SET lease_generation=lease_generation+1,lease_expires_at=MAX(lease_expires_at,?),updated_at=? WHERE task_key=? AND status='leased' AND lease_token=? AND lease_generation=? AND lease_expires_at>? RETURNING lease_generation,lease_expires_at"
  ).bind(expiresAt,now,taskKey,leaseToken,generation,now).first();
  return row ? { renewed: true, generation: row.lease_generation, leaseExpiresAt: row.lease_expires_at } : { renewed: false, reason: "lease_lost" };
}
export async function completeAutomationTaskFenced(db, taskKey, leaseToken, generation, now = Math.floor(Date.now()/1000)) {
  validate(now, taskKey, leaseToken, generation);
  const result = await db.prepare(
    "UPDATE automation_tasks SET status='completed',completed_at=?,updated_at=?,lease_owner=NULL,lease_token=NULL,lease_expires_at=NULL,last_error_code=NULL WHERE task_key=? AND status='leased' AND lease_token=? AND lease_generation=? AND lease_expires_at>?"
  ).bind(now,now,taskKey,leaseToken,generation,now).run();
  return Number(result.meta?.changes||0)===1;
}
