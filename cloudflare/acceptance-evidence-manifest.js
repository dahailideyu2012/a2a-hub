const SHA=/^[a-f0-9]{40}$/i;
const REQUIRED=["python","cloudflare_js","safety_guard"];
function safe(v){return Number.isSafeInteger(v)&&v>=0;}
export async function createAcceptanceManifest(input){
 if(!input||typeof input!=="object"||Array.isArray(input))throw new TypeError("input is invalid");
 const {prNumber,headSha,baseSha,observedAt,checks,workbuddy}=input;
 if(!Number.isSafeInteger(prNumber)||prNumber<1||!SHA.test(headSha||"")||!SHA.test(baseSha||""))throw new TypeError("PR or commit identity is invalid");
 if(!safe(observedAt)||!Array.isArray(checks)||checks.length!==3)throw new TypeError("observation or checks are invalid");
 const normalized=checks.map(c=>{if(!c||!REQUIRED.includes(c.name)||!SHA.test(c.headSha||"")||!safe(c.runId)||!safe(c.attempt)||c.attempt<1||!["success","failure","queued","in_progress","cancelled"].includes(c.status))throw new TypeError("check evidence is invalid");return {name:c.name,headSha:c.headSha.toLowerCase(),runId:c.runId,attempt:c.attempt,status:c.status};}).sort((a,b)=>a.name.localeCompare(b.name));
 if(new Set(normalized.map(c=>c.name)).size!==REQUIRED.length)throw new TypeError("required check set is incomplete");
 if(!workbuddy||workbuddy.status!=="accepted"||workbuddy.headSha?.toLowerCase()!==headSha.toLowerCase()||typeof workbuddy.commentId!=="string"||!workbuddy.commentId.trim())throw new TypeError("WorkBuddy exact-head acceptance is missing");
 const eligible=normalized.every(c=>c.status==="success"&&c.headSha===headSha.toLowerCase());
 const manifest={schemaVersion:1,prNumber,headSha:headSha.toLowerCase(),baseSha:baseSha.toLowerCase(),observedAt,checks:normalized,workbuddy:{status:workbuddy.status,headSha:workbuddy.headSha.toLowerCase(),commentId:workbuddy.commentId.trim()},decision:eligible?"ACCEPT":"BLOCKED"};
 const bytes=new TextEncoder().encode(JSON.stringify(manifest));
 const digest=await crypto.subtle.digest("SHA-256",bytes);
 const sha256=[...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");
 return {manifest,sha256};
}
