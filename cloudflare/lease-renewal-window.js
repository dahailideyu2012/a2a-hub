const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const time = n => Number.isSafeInteger(n) && n >= 0;

/** Plans a bounded lease extension; it does not persist or renew a lease. */
export function evaluateLeaseRenewalWindow({tenantId,taskId,now,leaseExpiresAt,taskDeadlineAt,maxLeaseUntil,extensionMs}={}) {
  if (![tenantId,taskId].every(v=>typeof v==="string"&&ID.test(v)) ||
      ![now,leaseExpiresAt,taskDeadlineAt,maxLeaseUntil,extensionMs].every(time) || extensionMs===0)
    return Object.freeze({allowed:false,reason:"input_invalid"});
  if (now >= leaseExpiresAt) return Object.freeze({allowed:false,reason:"lease_expired"});
  const cap=Math.min(taskDeadlineAt,maxLeaseUntil);
  const requested=now+extensionMs;
  if (!Number.isSafeInteger(requested)) return Object.freeze({allowed:false,reason:"expiry_overflow"});
  const nextExpiresAt=Math.min(requested,cap);
  if (nextExpiresAt<=leaseExpiresAt) return Object.freeze({allowed:false,reason:"renewal_limit_reached"});
  return Object.freeze({allowed:true,reason:"renewal_allowed",nextExpiresAt});
}