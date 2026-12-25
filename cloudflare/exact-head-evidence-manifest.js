const SHA=/^[a-f0-9]{40}$/i;
const CHECKS=["python","javascript","safetyGuard"];
function plain(value){return !!value&&typeof value==="object"&&!Array.isArray(value)&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);}
function canonical(value,seen=new Set()){
 if(value===null||typeof value==="string"||typeof value==="boolean")return JSON.stringify(value);
 if(typeof value==="number"){if(!Number.isFinite(value))throw new TypeError("non-finite number");return JSON.stringify(value);}
 if(Array.isArray(value)){if(seen.has(value))throw new TypeError("cyclic evidence");seen.add(value);const out="["+value.map(item=>canonical(item,seen)).join(",")+"]";seen.delete(value);return out;}
 if(!plain(value))throw new TypeError("evidence must contain plain JSON values");
 if(seen.has(value))throw new TypeError("cyclic evidence");seen.add(value);
 const keys=Object.keys(value).sort();const out="{"+keys.map(key=>JSON.stringify(key)+":"+canonical(value[key],seen)).join(",")+"}";seen.delete(value);return out;
}
function validate(input){
 if(!Number.isSafeInteger(input.prNumber)||input.prNumber<1)throw new RangeError("prNumber is invalid");
 if(!SHA.test(input.headSha)||!SHA.test(input.baseSha))throw new TypeError("head or base SHA is invalid");
 if(!Number.isSafeInteger(input.createdAt)||input.createdAt<0)throw new RangeError("createdAt is invalid");
 if(!plain(input.checks)||!plain(input.workbuddy))throw new TypeError("evidence checks are invalid");
 for(const name of CHECKS){
  const check=input.checks[name];
  if(!plain(check)||!SHA.test(check.headSha)||check.headSha.toLowerCase()!==input.headSha.toLowerCase()||check.conclusion!=="success")throw new TypeError("exact-head "+name+" success is required");
  if(check.runId!==undefined&&check.runId!==null&&!(Number.isSafeInteger(check.runId)&&check.runId>0)&&!(typeof check.runId==="string"&&/^[A-Za-z0-9._:-]{1,128}$/.test(check.runId)))throw new TypeError(name+" runId is invalid");
 }
 if(!SHA.test(input.workbuddy.headSha)||input.workbuddy.headSha.toLowerCase()!==input.headSha.toLowerCase()||input.workbuddy.status!=="ACCEPT")throw new TypeError("exact-head WorkBuddy ACCEPT is required");
 const comment=input.workbuddy.commentId;
 if(!(typeof comment==="string"?/^[0-9]{5,}$/.test(comment):Number.isSafeInteger(comment)&&comment>=10000))throw new TypeError("WorkBuddy commentId is invalid");
 return {schemaVersion:1,prNumber:input.prNumber,headSha:input.headSha.toLowerCase(),baseSha:input.baseSha.toLowerCase(),checks:Object.fromEntries(CHECKS.map(name=>[name,{headSha:input.checks[name].headSha.toLowerCase(),conclusion:"success",runId:input.checks[name].runId??null}])),workbuddy:{headSha:input.workbuddy.headSha.toLowerCase(),status:"ACCEPT",commentId:String(comment)},createdAt:input.createdAt};
}
async function digest(text){
 if(!globalThis.crypto?.subtle)throw new Error("WebCrypto SHA-256 is unavailable");
 const bytes=new TextEncoder().encode(text);const hash=await globalThis.crypto.subtle.digest("SHA-256",bytes);
 return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
export async function createExactHeadEvidenceManifest(input){
 const payload=validate(input);const canonicalJson=canonical(payload);const digestSha256=await digest(canonicalJson);
 return Object.freeze({...payload,canonicalJson,digestSha256});
}
export async function verifyExactHeadEvidenceManifest(manifest){
 if(!plain(manifest)||typeof manifest.canonicalJson!=="string"||typeof manifest.digestSha256!=="string")return {valid:false,reason:"manifest_shape_invalid"};
 const {canonicalJson,digestSha256,...outer}=manifest;
 let outerCanonical;try{outerCanonical=canonical(outer);}catch{return {valid:false,reason:"manifest_shape_invalid"};}
 if(outerCanonical!==canonicalJson)return {valid:false,reason:"manifest_outer_fields_mismatch"};
 let expected;try{expected=await digest(canonicalJson);}catch{return {valid:false,reason:"digest_unavailable"};}
 if(expected!==digestSha256.toLowerCase())return {valid:false,reason:"digest_mismatch"};
 let parsed;try{parsed=JSON.parse(canonicalJson);}catch{return {valid:false,reason:"canonical_json_invalid"};}
 try{const normalized=validate(parsed);if(canonical(normalized)!==canonicalJson)return {valid:false,reason:"manifest_not_canonical"};}catch{return {valid:false,reason:"evidence_incomplete"};}
 return {valid:true,reason:"digest_and_evidence_valid",digestSha256:expected};
}
