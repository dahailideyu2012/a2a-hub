const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const nat=n=>Number.isSafeInteger(n)&&n>=0;
/** Determines terminal dead-letter eligibility; no queue or storage mutation occurs. */
export function evaluateDeadLetterEligibility({tenantId,messageId,attempt,maxAttempts,now,expiresAt,terminalFailure=false}={}) {
 if(typeof tenantId!=="string"||!ID.test(tenantId)||typeof messageId!=="string"||!ID.test(messageId)||
    ![attempt,maxAttempts,now,expiresAt].every(nat)||attempt<1||maxAttempts<1||attempt>maxAttempts||typeof terminalFailure!=="boolean")
  return Object.freeze({eligible:false,reason:"input_invalid"});
 if(now>=expiresAt)return Object.freeze({eligible:true,reason:"message_expired"});
 if(terminalFailure)return Object.freeze({eligible:true,reason:"terminal_failure"});
 if(attempt>=maxAttempts)return Object.freeze({eligible:true,reason:"attempts_exhausted"});
 return Object.freeze({eligible:false,reason:"retry_budget_remaining"});
}