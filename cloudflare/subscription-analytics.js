const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function validateWindow(tenantId,{since,until,provider="",planCode=""}={}) {
  if(typeof tenantId!=="string"||!ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if(!Number.isSafeInteger(since)||since<0||!Number.isSafeInteger(until)||until<=since) throw new RangeError("subscription analytics time range is invalid");
  if(until-since>366*86400) throw new RangeError("subscription analytics range exceeds 366 days");
  if(provider!==""&&(typeof provider!=="string"||!ID.test(provider))) throw new TypeError("provider is invalid");
  if(planCode!==""&&(typeof planCode!=="string"||!ID.test(planCode))) throw new TypeError("planCode is invalid");
}
export async function getSubscriptionPlanMix(db,tenantId) {
  if(typeof tenantId!=="string"||!ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  const result=await db.prepare("SELECT plan_code,status,provider,cancel_at_period_end,COUNT(*) AS subscription_count,MIN(current_period_end) AS earliest_period_end,MAX(current_period_end) AS latest_period_end FROM subscriptions WHERE tenant_id=? GROUP BY plan_code,status,provider,cancel_at_period_end ORDER BY plan_code ASC,status ASC,provider ASC,cancel_at_period_end ASC").bind(tenantId).all();
  return {groups:(result.results||[]).map(row=>({planCode:row.plan_code,status:row.status,provider:row.provider,cancelAtPeriodEnd:Boolean(row.cancel_at_period_end),subscriptionCount:Number(row.subscription_count||0),earliestPeriodEnd:row.earliest_period_end??null,latestPeriodEnd:row.latest_period_end??null}))};
}
export async function getSubscriptionChurnDaily(db,tenantId,{since,until,provider="",planCode=""}={}) {
  validateWindow(tenantId,{since,until,provider,planCode});
  const result=await db.prepare("SELECT strftime('%Y-%m-%d',canceled_at,'unixepoch') AS day,plan_code,provider,COUNT(*) AS canceled_count FROM subscriptions WHERE tenant_id=? AND status='canceled' AND canceled_at IS NOT NULL AND canceled_at>=? AND canceled_at<? AND (?='' OR provider=?) AND (?='' OR plan_code=?) GROUP BY day,plan_code,provider ORDER BY day ASC,plan_code ASC,provider ASC")
    .bind(tenantId,since,until,provider,provider,planCode,planCode).all();
  return {period:{since,until},groups:(result.results||[]).map(row=>({day:row.day,planCode:row.plan_code,provider:row.provider,canceledCount:Number(row.canceled_count||0)}))};
}
export async function getSubscriptionActivationDaily(db,tenantId,{since,until,provider="",planCode=""}={}) {
  validateWindow(tenantId,{since,until,provider,planCode});
  const result=await db.prepare("SELECT strftime('%Y-%m-%d',created_at,'unixepoch') AS day,plan_code,provider,status,COUNT(*) AS activated_count FROM subscriptions WHERE tenant_id=? AND created_at>=? AND created_at<? AND (?='' OR provider=?) AND (?='' OR plan_code=?) GROUP BY day,plan_code,provider,status ORDER BY day ASC,plan_code ASC,provider ASC,status ASC")
    .bind(tenantId,since,until,provider,provider,planCode,planCode).all();
  return {period:{since,until},groups:(result.results||[]).map(row=>({day:row.day,planCode:row.plan_code,provider:row.provider,status:row.status,activatedCount:Number(row.activated_count||0)}))};
}
