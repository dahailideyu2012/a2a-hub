const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const integer = value => Number.isSafeInteger(value) && value >= 0;
export function evaluateDeadLetterRedrive({tenantId,messageId,status,attempts,maxAttempts,redriveCount,maxRedrives,failedAt,redriveAfter,expiresAt,now} = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId) || typeof messageId !== "string" || !ID.test(messageId) ||
      !["dead_letter","expired","delivered"].includes(status) ||
      ![attempts,maxAttempts,redriveCount,maxRedrives,failedAt,redriveAfter,expiresAt,now].every(integer) ||
      maxAttempts < 1 || attempts < 1 || attempts > maxAttempts || redriveCount > maxRedrives ||
      redriveAfter < failedAt || expiresAt < failedAt || now < failedAt)
    return Object.freeze({eligible:false,reason:"input_invalid"});
  if (status !== "dead_letter") return Object.freeze({eligible:false,reason:"status_not_redrivable"});
  if (attempts >= maxAttempts) return Object.freeze({eligible:false,reason:"attempts_exhausted"});
  if (redriveCount >= maxRedrives) return Object.freeze({eligible:false,reason:"redrive_budget_exhausted"});
  if (now >= expiresAt) return Object.freeze({eligible:false,reason:"message_expired"});
  if (now < redriveAfter) return Object.freeze({eligible:false,reason:"redrive_backoff_active",retryAt:redriveAfter});
  return Object.freeze({eligible:true,reason:"redrive_allowed",nextAttempt:attempts+1,nextRedriveCount:redriveCount+1});
}