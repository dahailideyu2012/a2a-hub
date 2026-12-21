import test from "node:test";
import assert from "node:assert/strict";
import { consumeRateLimit, cleanupRateLimits } from "./rate-limit.js";

test("rate limit atomically increments within tenant bucket and fixed window", async () => {
 let call;
 const db={prepare(sql){return {bind(...args){return {async first(){call={sql,args};return {count:3};}};}};}};
 const result=await consumeRateLimit(db,"tenant-1","api:v1",10,60,125);
 assert.equal(result.allowed,true);
 assert.equal(result.remaining,7);
 assert.equal(result.resetAt,180);
 assert.match(call.sql,/ON CONFLICT \(tenant_id,bucket,window_start\) DO UPDATE/);
 assert.match(call.sql,/api_rate_limits.count < \? RETURNING count/);
 assert.deepEqual(call.args,["tenant-1","api:v1",120,125,10]);
});
test("rate limit denies atomically at ceiling and returns Retry-After", async () => {
 let call;
 const db={prepare(sql){return {bind(...args){return {async first(){call={sql,args};return null;}};}};}};
 const result=await consumeRateLimit(db,"tenant-1","api:v1",2,60,139);
 assert.equal(result.allowed,false);
 assert.equal(result.remaining,0);
 assert.equal(result.retryAfter,41);
});
test("rate limit validates inputs and cleanup is tenant-safe system maintenance", async () => {
 await assert.rejects(()=>consumeRateLimit({},"tenant-1","x",0),/limit/);
 let call;
 const db={prepare(sql){return {bind(...args){return {async run(){call={sql,args};return {meta:{changes:4}};}};}};}};
 assert.equal(await cleanupRateLimits(db,100000,86400),4);
 assert.match(call.sql,/DELETE FROM api_rate_limits WHERE window_start < \?/);
 assert.deepEqual(call.args,[13600]);
});


test("rate limit rejects timestamps whose computed window end would overflow safe integers", async () => {
 let calls = 0;
 const db = { prepare() { calls += 1; throw new Error("database must not be touched"); } };
 await assert.rejects(
  () => consumeRateLimit(db, "tenant-1", "api", 10, 86400, Number.MAX_SAFE_INTEGER),
  /window end would exceed/
 );
 assert.equal(calls,0);
});
