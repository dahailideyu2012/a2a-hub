const PLAN_CODE=/^[a-z][a-z0-9_-]{0,31}$/;
const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function json(body,status=200){return new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});}
function error(code){return Object.assign(new Error(code),{code});}
function publicHttpsUrl(value,name){
  let url;
  try{url=new URL(value);}catch{throw new TypeError(name+" must be an absolute HTTPS URL");}
  const host=url.hostname.toLowerCase();
  if(url.protocol!=="https:"||url.username||url.password||!host.includes(".")||host==="localhost"||host.endsWith(".localhost")||host.endsWith(".local")||host.endsWith(".internal")||/^\d+(?:\.\d+){3}$/.test(host))throw new TypeError(name+" must use public HTTPS without credentials");
  return url.toString();
}

export async function createStripeCheckoutSession({secretKey,priceId,tenantId,planCode,successUrl,cancelUrl,idempotencyKey,fetcher=fetch}){
  if(typeof secretKey!=="string"||!/^sk_(test|live)_[A-Za-z0-9]+$/.test(secretKey))throw new TypeError("Stripe secret key is invalid");
  if(typeof priceId!=="string"||!/^price_[A-Za-z0-9]+$/.test(priceId))throw new TypeError("Stripe price ID is invalid");
  if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");
  if(typeof planCode!=="string"||!PLAN_CODE.test(planCode))throw new TypeError("planCode is invalid");
  if(typeof idempotencyKey!=="string"||!ID.test(idempotencyKey))throw new TypeError("idempotencyKey is invalid");
  const safeSuccess=publicHttpsUrl(successUrl,"successUrl"),safeCancel=publicHttpsUrl(cancelUrl,"cancelUrl");
  const form=new URLSearchParams();
  form.set("mode","subscription");
  form.set("line_items[0][price]",priceId);
  form.set("line_items[0][quantity]","1");
  form.set("success_url",safeSuccess);
  form.set("cancel_url",safeCancel);
  form.set("client_reference_id",tenantId);
  form.set("metadata[tenant_id]",tenantId);
  form.set("metadata[plan_code]",planCode);
  form.set("subscription_data[metadata][tenant_id]",tenantId);
  form.set("subscription_data[metadata][plan_code]",planCode);
  let response;
  try{
    response=await fetcher("https://api.stripe.com/v1/checkout/sessions",{
      method:"POST",
      headers:{"authorization":"Bearer "+secretKey,"content-type":"application/x-www-form-urlencoded","idempotency-key":idempotencyKey},
      body:form.toString(),
    });
  }catch{throw error("checkout_provider_unavailable");}
  let payload;
  try{payload=await response.json();}catch{throw error("checkout_provider_invalid_response");}
  if(!response.ok)throw error("checkout_provider_rejected");
  if(typeof payload?.id!=="string"||!/^cs_(?:test|live)_[A-Za-z0-9]+$/.test(payload.id))throw error("checkout_provider_invalid_response");
  let checkoutUrl;
  try{checkoutUrl=new URL(payload.url);}catch{throw error("checkout_provider_invalid_response");}
  if(checkoutUrl.protocol!=="https:"||checkoutUrl.hostname!=="checkout.stripe.com"||checkoutUrl.username||checkoutUrl.password)throw error("checkout_provider_invalid_response");
  if(!Number.isSafeInteger(payload.expires_at)||payload.expires_at<1)throw error("checkout_provider_invalid_response");
  return {id:payload.id,url:checkoutUrl.toString(),expiresAt:payload.expires_at,provider:"stripe"};
}

export async function handleCheckoutRequest(request,db,identity,env={},fetcher=fetch){
  if(!identity?.tenantId)return json({error:"unauthorized"},401);
  if(!(identity.scopes||[]).some(scope=>scope==="*"||scope==="billing:write"))return json({error:"insufficient_scope"},403);
  if(request.method!=="POST")return json({error:"method_not_allowed"},405);
  const contentType=request.headers.get("content-type")||"";
  if(!/^application\/json(?:\s*;|$)/i.test(contentType))return json({error:"content_type_must_be_json"},415);
  let raw;
  try{raw=await request.text();}catch{return json({error:"invalid_request"},400);}
  if(new TextEncoder().encode(raw).byteLength>4096)return json({error:"request_too_large"},413);
  let body;
  try{body=JSON.parse(raw);}catch{return json({error:"invalid_json"},400);}
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(key=>!["planCode","idempotencyKey"].includes(key)))return json({error:"invalid_request"},400);
  if(typeof body.planCode!=="string"||!PLAN_CODE.test(body.planCode)||typeof body.idempotencyKey!=="string"||!ID.test(body.idempotencyKey))return json({error:"invalid_request"},400);
  const secretKey=env.BILLING_STRIPE_SECRET_KEY;
  const priceEnv="BILLING_STRIPE_PRICE_"+body.planCode.toUpperCase().replace(/-/g,"_");
  const priceId=env[priceEnv];
  const successUrl=env.BILLING_SUCCESS_URL,cancelUrl=env.BILLING_CANCEL_URL;
  if(!secretKey||!priceId||!successUrl||!cancelUrl)return json({error:"checkout_not_configured"},503);
  try{
    const plan=await db.prepare("SELECT p.plan_code FROM plan_catalog p JOIN tenants t ON t.id=? AND t.status='active' WHERE p.plan_code=? AND p.active=1 LIMIT 1").bind(identity.tenantId,body.planCode).first();
    if(!plan)return json({error:"plan_not_available"},404);
    const session=await createStripeCheckoutSession({secretKey,priceId,tenantId:identity.tenantId,planCode:body.planCode,successUrl,cancelUrl,idempotencyKey:body.idempotencyKey,fetcher});
    return json({checkout:session},201);
  }catch(err){
    if(err instanceof TypeError)return json({error:"invalid_checkout_configuration"},503);
    if(err.code==="checkout_provider_unavailable"||err.code==="checkout_provider_invalid_response")return json({error:err.code},502);
    if(err.code==="checkout_provider_rejected")return json({error:"checkout_provider_rejected"},502);
    return json({error:"checkout_unavailable"},503);
  }
}
