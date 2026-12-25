import test from "node:test";
import assert from "node:assert/strict";
import { createExactHeadEvidenceManifest, verifyExactHeadEvidenceManifest } from "./exact-head-evidence-manifest.js";
const sha="a".repeat(40),base="b".repeat(40);
const input={prNumber:700,headSha:sha,baseSha:base,createdAt:100,checks:{
 python:{headSha:sha,conclusion:"success",runId:1},javascript:{headSha:sha,conclusion:"success",runId:2},safetyGuard:{headSha:sha,conclusion:"success",runId:3}
},workbuddy:{headSha:sha,status:"ACCEPT",commentId:"123456"}};
test("creates and verifies a canonical exact-head evidence digest",async()=>{
 const manifest=await createExactHeadEvidenceManifest(input);
 assert.equal((await verifyExactHeadEvidenceManifest(manifest)).valid,true);
 assert.equal(manifest.digestSha256.length,64);
});
test("rejects missing, failed or mismatched exact-head evidence",async()=>{
 await assert.rejects(()=>createExactHeadEvidenceManifest({...input,checks:{...input.checks,python:{...input.checks.python,headSha:base}}}),/exact-head/);
 await assert.rejects(()=>createExactHeadEvidenceManifest({...input,workbuddy:{...input.workbuddy,status:"BLOCKED"}}),/WorkBuddy/);
 await assert.rejects(()=>createExactHeadEvidenceManifest({...input,checks:{...input.checks,safetyGuard:{...input.checks.safetyGuard,conclusion:"cancelled"}}}),/exact-head/);
});
test("detects manifest tampering and non-canonical payloads",async()=>{
 const manifest=await createExactHeadEvidenceManifest(input);
 assert.deepEqual(await verifyExactHeadEvidenceManifest({...manifest,prNumber:701}),{valid:false,reason:"digest_mismatch"});
 assert.equal((await verifyExactHeadEvidenceManifest({...manifest,canonicalJson:manifest.canonicalJson+" "})).reason,"digest_mismatch");
});
test("rejects malformed identities and unsafe timestamps",async()=>{
 await assert.rejects(()=>createExactHeadEvidenceManifest({...input,prNumber:0}),/prNumber/);
 await assert.rejects(()=>createExactHeadEvidenceManifest({...input,createdAt:-1}),/createdAt/);
});
