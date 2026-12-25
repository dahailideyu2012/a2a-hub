const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function int(v,min=0,max=Number.MAX_SAFE_INTEGER){return Number.isSafeInteger(v)&&v>=min&&v<=max;}
function deny(reason){return {action:"reject",reason};}
function stableHash(value){let hash=2166136261;for(let i=0;i<value.length;i+=1){hash^=value.charCodeAt(i);hash=Math.imul(hash,16777619)>>>0;}return hash>>>0;}
export function planMessageDeliveryRetry({messageId,outcome,attempt,maxAttempts,now,baseDelaySeconds=2,maxDelaySeconds=3600,retryAfterSeconds=0}={}){
 if(typeof messageId!=="string"||!ID.test(messageId)||!["delivered","retryable_failure","permanent_failure"].includes(outcome))return deny("input_invalid");
 if(!int(attempt,1,1000)||!int(maxAttempts,1,1000)||attempt>maxAttempts||!int(now)||!int(baseDelaySeconds,1,3600)||!int(maxDelaySeconds,baseDelaySeconds,86400)||!int(retryAfterSeconds,0,86400))return deny("policy_input_invalid");
 if(retryAfterSeconds>maxDelaySeconds)return deny("retry_after_exceeds_policy");
 if(outcome==="delivered")return {action:"ack",reason:"delivery_confirmed",messageId,attempt};
 if(outcome==="permanent_failure")return {action:"dead_letter",reason:"permanent_failure",messageId,attempt};
 if(attempt>=maxAttempts)return {action:"dead_letter",reason:"attempt_budget_exhausted",messageId,attempt};
 const backoff=Math.min(maxDelaySeconds,baseDelaySeconds*(2**Math.min(attempt-1,30)));
 const jitterWindow=Math.max(1,Math.floor(baseDelaySeconds/5));
 const jitter=stableHash(messageId+":"+attempt)%(jitterWindow+1);
 const delaySeconds=Math.min(maxDelaySeconds,Math.max(backoff+jitter,retryAfterSeconds));
 if(!int(now+delaySeconds))return deny("retry_timestamp_overflow");
 return {action:"retry",reason:"transient_failure",messageId,attempt,nextAttempt:attempt+1,delaySeconds,retryAt:now+delaySeconds};
}
