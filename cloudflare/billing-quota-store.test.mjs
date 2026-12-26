import test from "node:test";
import assert from "node:assert/strict";
import {reserveBillingQuota,settleBillingQuotaReservation} from "./billing-quota-store.js";
function db({reservation=null,bucket=null,changes=1}={}) {
 const calls=[];
 return {calls,async batch(stmts){calls.push(...stmts.map(s=>({sql:s.sql,args:s.args})));return stmts.map(()=>({meta:{changes}}));},
  prepare(sql){return {sql,bind(...args){return {sql,args,async first(){calls.push({sql,args});if(sql.includes("FROM billing_quota_reservations"))return reservation;if(sql.includes("FROM billing_quota_buckets"))return bucket;return null;}};}};}
 };
}
const input={tenantId:"t1",requestKey:"req1",periodStart:100,periodEnd:200,includedUnits:10,units:3,now:120};
test("reserves quota through an atomic D1 batch with an idempotent request key",async()=>{const d=db({reservation:{id:"r1",period_start:100,units:3,status:"reserved"}});const r=await reserveBillingQuota(d,input);assert.equal(r.status,"reserved");assert.equal(d.calls.length,4);assert.match(d.calls[1].sql,/reserved_units\+consumed_units\+\?<=included_units/);assert.match(d.calls[2].sql,/changes\(\)=1/);});
test("detects request-key conflict and exhausted quota",async()=>{assert.equal((await reserveBillingQuota(db({reservation:{id:"r1",period_start:100,units:4,status:"reserved"},changes:0}),input)).status,"request_conflict");assert.equal((await reserveBillingQuota(db({bucket:{included_units:10,reserved_units:9,consumed_units:1},changes:0}),input)).status,"insufficient_quota");});
test("consumes reservation and appends ledger in the same batch",async()=>{const d=db({reservation:{id:"r1",period_start:100,units:3,status:"reserved"}});const r=await settleBillingQuotaReservation(d,{tenantId:"t1",requestKey:"req1",outcome:"consume",digest:"a".repeat(64),now:130});assert.equal(r.status,"consumed");assert.equal(d.calls.length,4);assert.match(d.calls[2].sql,/reserved_units=reserved_units-\?/);assert.match(d.calls[3].sql,/INSERT INTO billing_usage_ledger/);});
test("rejects invalid period and digest before persistence",async()=>{const d=db();await assert.rejects(()=>reserveBillingQuota(d,{...input,periodEnd:100}));await assert.rejects(()=>settleBillingQuotaReservation(d,{tenantId:"t1",requestKey:"req1",outcome:"consume",digest:"bad",now:1}));assert.equal(d.calls.length,0);});
