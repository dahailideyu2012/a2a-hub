const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const integer = value => Number.isSafeInteger(value) && value >= 0;
export function evaluateTaskLeaseFence({tenantId,taskId,leaseOwner,expectedOwner,leaseToken,expectedToken,generation,expectedGeneration,leaseExpiresAt,now} = {}) {
  if (![tenantId,taskId,leaseOwner,expectedOwner,leaseToken,expectedToken].every(value => typeof value === "string" && ID.test(value)) ||
      ![generation,expectedGeneration,leaseExpiresAt,now].every(integer) || generation < 1 || expectedGeneration < 1)
    return Object.freeze({authorized:false,reason:"input_invalid"});
  if (leaseOwner !== expectedOwner || leaseToken !== expectedToken) return Object.freeze({authorized:false,reason:"lease_owner_mismatch"});
  if (generation !== expectedGeneration) return Object.freeze({authorized:false,reason:"fencing_generation_mismatch"});
  if (now >= leaseExpiresAt) return Object.freeze({authorized:false,reason:"lease_expired"});
  return Object.freeze({authorized:true,reason:"lease_fence_valid",generation});
}