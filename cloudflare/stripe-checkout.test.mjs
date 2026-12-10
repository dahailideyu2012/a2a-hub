import test from "node:test";
import assert from "node:assert/strict";
import {createStripeCheckoutSession,handleCheckoutRequest} from "./stripe-checkout.js";

function dbMock(plan={plan_code:"pro"}){
 const calls=[];
 return {calls,prepare(sql){return {sql,args:[],bind(...args){this.args=args;return this;},async first(){calls.push({sql,args:this.args});return plan;}};}};
}
const config={BILLING_STRIPE_SECRET_KEY:"sk_test_example123",BILLING_STRIPE_PRICE_PRO:"price_123abc",BILLING_SUCCESS_URL:"https://app.example.com/billing/success",BILLING_CANCEL_URL:"https://app.example.com/billing/cancel"};
function fakeStripe(payload={id:"cs_test_123",url:"https://checkout.stripe.com/c/pay/cs_test_123",expires_at:200}){
 const calls=[];
 const fetcher=async(url,init)=>{calls.push({url,init});return {ok:true,status:200,async json(){return payload;}};};
 return {calls,fetcher};
}

test("Stripe checkout sends subscription price, tenant metadata and idempotency key without exposing secret",async()=>{
 const fake=fakeStripe();
 const result=await createStripeCheckoutSession({secretKey:config.BILLING_STRIPE_SECRET_KEY,priceId:config.BILLING_STRIPE_PRICE_PRO,tenantId:"tenant-1",planCode:"pro",successUrl:config.BILLING_SUCCESS_URL,cancelUrl:config.BILLING_CANCEL_URL,idempotencyKey:"checkout-1",fetcher:fake.fetcher});
 assert.deepEqual(result,{id:"cs_test_123",url:"https://checkout.stripe.com/c/pay/cs_test_123",expiresAt:200,provider:"stripe"});
 const call=fake.calls[0];
 assert.equal(call.url,"https://api.stripe.com/v1/checkout/sessions");
 assert.equal(call.init.method,"POST");
 assert.equal(call.init.headers["idempotency-key"],"checkout-1");
 assert.equal(call.init.headers.authorization,"Bearer sk_test_example123");
 const form=new URLSearchParams(call.init.body);
 assert.equal(form.get("mode"),"subscription");
 assert.equal(form.get("line_items[0][price]"),"price_123abc");
 assert.equal(form.get("metadata[tenant_id]"),"tenant-1");
 assert.equal(form.get("metadata[plan_code]"),"pro");
 assert.doesNotMatch(JSON.stringify(result),/secret|sk_test/);
});

test("Stripe checkout rejects invalid URLs and identifiers before network access",async()=>{
 const fake=fakeStripe();
 const base={secretKey:config.BILLING_STRIPE_SECRET_KEY,priceId:config.BILLING_STRIPE_PRICE_PRO,tenantId:"tenant-1",planCode:"pro",successUrl:config.BILLING_SUCCESS_URL,cancelUrl:config.BILLING_CANCEL_URL,idempotencyKey:"checkout-1",fetcher:fake.fetcher};
 await assert.rejects(()=>createStripeCheckoutSession({...base,successUrl:"http://evil.example/"}),/public HTTPS/);
 await assert.rejects(()=>createStripeCheckoutSession({...base,tenantId:"bad tenant"}),/tenantId/);
 await assert.rejects(()=>createStripeCheckoutSession({...base,priceId:"price bad"}),/price ID/);
 assert.equal(fake.calls.length,0);
});

test("checkout route checks billing:write before database or provider access",async()=>{
 const db=dbMock(),fake=fakeStripe();
 const request=new Request("https://hub/v1/billing/checkout",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({planCode:"pro",idempotencyKey:"checkout-1"})});
 const response=await handleCheckoutRequest(request,db,{tenantId:"tenant-1",scopes:["billing:read"]},config,fake.fetcher);
 assert.equal(response.status,403);
 assert.equal(db.calls.length,0);
 assert.equal(fake.calls.length,0);
});

test("checkout route creates a configured active-plan session and returns only safe fields",async()=>{
 const db=dbMock(),fake=fakeStripe();
 const request=new Request("https://hub/v1/billing/checkout",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({planCode:"pro",idempotencyKey:"checkout-1"})});
 const response=await handleCheckoutRequest(request,db,{tenantId:"tenant-1",scopes:["billing:write"]},config,fake.fetcher);
 assert.equal(response.status,201);
 assert.deepEqual(await response.json(),{checkout:{id:"cs_test_123",url:"https://checkout.stripe.com/c/pay/cs_test_123",expiresAt:200,provider:"stripe"}});
 assert.deepEqual(db.calls[0].args,["tenant-1","pro"]);
 assert.equal(fake.calls.length,1);
});

test("checkout route rejects inactive or unknown plans and malformed request bodies before provider call",async()=>{
 const fake=fakeStripe();
 const inactive=dbMock(null);
 const request=new Request("https://hub/v1/billing/checkout",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({planCode:"pro",idempotencyKey:"checkout-1"})});
 const missing=await handleCheckoutRequest(request,inactive,{tenantId:"tenant-1",scopes:["billing:write"]},config,fake.fetcher);
 assert.equal(missing.status,404);
 assert.equal(fake.calls.length,0);
 const invalid=await handleCheckoutRequest(new Request("https://hub/v1/billing/checkout",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({planCode:"pro",idempotencyKey:"checkout-1",amount:1})}),dbMock(),{tenantId:"tenant-1",scopes:["billing:write"]},config,fake.fetcher);
 assert.equal(invalid.status,400);
 assert.equal(fake.calls.length,0);
});

test("provider failures and malformed provider responses fail closed without leaking payloads",async()=>{
 const base={secretKey:config.BILLING_STRIPE_SECRET_KEY,priceId:config.BILLING_STRIPE_PRICE_PRO,tenantId:"tenant-1",planCode:"pro",successUrl:config.BILLING_SUCCESS_URL,cancelUrl:config.BILLING_CANCEL_URL,idempotencyKey:"checkout-1"};
 await assert.rejects(()=>createStripeCheckoutSession({...base,fetcher:async()=>({ok:false,async json(){return {error:{message:"secret provider detail"}};}})}),e=>e.code==="checkout_provider_rejected");
 await assert.rejects(()=>createStripeCheckoutSession({...base,fetcher:async()=>({ok:true,async json(){return {id:"bad",url:"https://evil.example",expires_at:1};}})}),e=>e.code==="checkout_provider_invalid_response");
});
