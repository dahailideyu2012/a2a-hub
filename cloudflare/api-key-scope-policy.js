const SCOPE=/^[a-z][a-z0-9_-]*(?::[a-z][a-z0-9_-]*){1,3}$/;
function validScopes(v){return Array.isArray(v)&&v.length>0&&v.length<=100&&v.every(x=>typeof x==="string"&&SCOPE.test(x))&&new Set(v).size===v.length;}
function deny(reason,addedScopes=[]){return {allowed:false,reason,addedScopes};}
export function evaluateApiKeyScopeReduction({currentScopes,requestedScopes}={}){
 if(!validScopes(currentScopes)||!validScopes(requestedScopes))return deny("scope_input_invalid");
 const current=new Set(currentScopes),addedScopes=requestedScopes.filter(x=>!current.has(x)).sort();
 if(addedScopes.length)return deny("scope_escalation_denied",addedScopes);
 return {allowed:true,reason:"scope_reduction_valid",effectiveScopes:[...requestedScopes].sort(),removedScopes:currentScopes.filter(x=>!requestedScopes.includes(x)).sort()};
}
