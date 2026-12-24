function integer(v,n,min=0,max=Number.MAX_SAFE_INTEGER){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export function decideLeaseRecovery(input){
 if(!input||typeof input!=="object"||Array.isArray(input))throw new TypeError("input is invalid");
 const {now,leaseExpiresAt,attempts,maxAttempts,generation,expectedGeneration,baseDelaySeconds=5,maxDelaySeconds=900}=input;
 integer(now,"now");integer(leaseExpiresAt,"leaseExpiresAt");integer(attempts,"attempts");integer(maxAttempts,"maxAttempts",1,100);integer(generation,"generation",1,Number.MAX_SAFE_INTEGER-1);integer(expectedGeneration,"expectedGeneration",1);integer(baseDelaySeconds,"baseDelaySeconds",1,3600);integer(maxDelaySeconds,"maxDelaySeconds",baseDelaySeconds,86400);
 if(generation!==expectedGeneration)return {action:"ignore",reason:"stale_generation",retryAt:null};
 if(leaseExpiresAt>now)return {action:"wait",reason:"lease_active",retryAt:leaseExpiresAt};
 if(attempts>=maxAttempts)return {action:"dead_letter",reason:"attempt_budget_exhausted",retryAt:null};
 const exponent=Math.min(attempts,30),raw=baseDelaySeconds*(2**exponent),jitter=(attempts*37)%17,delay=Math.min(maxDelaySeconds,raw+jitter);
 if(!Number.isSafeInteger(now+delay))throw new RangeError("retry timestamp exceeds safe integer range");
 return {action:"retry",reason:"lease_expired",retryAt:now+delay,nextAttempt:attempts+1,nextGeneration:generation+1,delaySeconds:delay};
}
