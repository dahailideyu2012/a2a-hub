const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STATUSES = new Set(["trialing", "active", "past_due", "canceled", "expired"]);
function plain(value) { return !!value && typeof value === "object" && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null); }
function integer(value, name, min = 0, max = Number.MAX_SAFE_INTEGER) { if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(name + " is invalid"); }
function deny(reason) { return Object.freeze({ allowed: false, reason, remaining: 0 }); }
export function evaluateSubscriptionEntitlement({ subscription, feature, usage = 0, now, graceSeconds = 0 } = {}) {
  if (!plain(subscription) || !ID.test(subscription.tenantId || "") || !ID.test(subscription.subscriptionId || "")) return deny("subscription_invalid");
  if (!ID.test(feature || "")) throw new TypeError("feature is invalid");
  integer(usage, "usage"); integer(now, "now"); integer(graceSeconds, "graceSeconds", 0, 604800);
  if (!STATUSES.has(subscription.status)) return deny("subscription_status_invalid");
  integer(subscription.currentPeriodStart, "currentPeriodStart"); integer(subscription.currentPeriodEnd, "currentPeriodEnd");
  if (subscription.currentPeriodEnd <= subscription.currentPeriodStart) return deny("billing_period_invalid");
  if (now < subscription.currentPeriodStart) return deny("period_not_started");
  if (now >= subscription.currentPeriodEnd && !(subscription.status === "past_due" && now < subscription.currentPeriodEnd + graceSeconds)) return deny("billing_period_ended");
  if (subscription.status === "expired") return deny("subscription_expired");
  if (subscription.status === "canceled" && !(subscription.cancelAtPeriodEnd === true && now < subscription.currentPeriodEnd)) return deny("subscription_canceled");
  if (subscription.status === "past_due" && (graceSeconds === 0 || now >= subscription.currentPeriodEnd + graceSeconds)) return deny("payment_grace_expired");
  if (subscription.status !== "active" && subscription.status !== "trialing" && subscription.status !== "past_due" && subscription.status !== "canceled") return deny("subscription_inactive");
  if (subscription.status === "trialing") {
    integer(subscription.trialEndsAt, "trialEndsAt");
    if (now >= subscription.trialEndsAt) return deny("trial_expired");
  }
  if (!plain(subscription.entitlements) || !Object.prototype.hasOwnProperty.call(subscription.entitlements, feature)) return deny("feature_not_included");
  const entitlement = subscription.entitlements[feature];
  if (entitlement === true) return Object.freeze({ allowed: true, reason: "included_unmetered", remaining: null });
  if (!plain(entitlement) || entitlement.enabled !== true) return deny("feature_disabled");
  integer(entitlement.limit, "entitlement.limit");
  if (usage >= entitlement.limit) return deny("quota_exceeded");
  return Object.freeze({ allowed: true, reason: "included_within_quota", remaining: entitlement.limit - usage });
}
