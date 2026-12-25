import test from "node:test";
import assert from "node:assert/strict";
import { evaluateSubscriptionEntitlement as evaluate } from "./subscription-entitlements.js";
const subscription = { tenantId: "tenant-a", subscriptionId: "sub-a", status: "active", currentPeriodStart: 100, currentPeriodEnd: 200, cancelAtPeriodEnd: false, entitlements: { agentCalls: { enabled: true, limit: 10 }, audit: true, disabled: { enabled: false, limit: 2 } } };

test("grants enabled features within the current billing period", () => {
  assert.deepEqual(evaluate({ subscription, feature: "agentCalls", usage: 3, now: 150 }), { allowed: true, reason: "included_within_quota", remaining: 7 });
  assert.equal(evaluate({ subscription, feature: "audit", now: 150 }).reason, "included_unmetered");
});
test("enforces quota and feature enablement", () => {
  assert.equal(evaluate({ subscription, feature: "agentCalls", usage: 10, now: 150 }).reason, "quota_exceeded");
  assert.equal(evaluate({ subscription, feature: "disabled", now: 150 }).reason, "feature_disabled");
  assert.equal(evaluate({ subscription, feature: "unknown", now: 150 }).reason, "feature_not_included");
});
test("handles trial, past-due grace and period-end cancellation", () => {
  const trial = { ...subscription, status: "trialing", trialEndsAt: 160 };
  assert.equal(evaluate({ subscription: trial, feature: "audit", now: 159 }).allowed, true);
  assert.equal(evaluate({ subscription: trial, feature: "audit", now: 160 }).reason, "trial_expired");
  const late = { ...subscription, status: "past_due" };
  assert.equal(evaluate({ subscription: late, feature: "audit", now: 205, graceSeconds: 10 }).allowed, true);
  assert.equal(evaluate({ subscription: late, feature: "audit", now: 210, graceSeconds: 10 }).reason, "billing_period_ended");
  const cancel = { ...subscription, status: "canceled", cancelAtPeriodEnd: true };
  assert.equal(evaluate({ subscription: cancel, feature: "audit", now: 199 }).allowed, true);
  assert.equal(evaluate({ subscription: cancel, feature: "audit", now: 200 }).reason, "billing_period_ended");
});
test("fails closed on invalid periods, expired subscriptions and unsafe usage", () => {
  assert.equal(evaluate({ subscription: { ...subscription, status: "expired" }, feature: "audit", now: 150 }).reason, "subscription_expired");
  assert.equal(evaluate({ subscription: { ...subscription, currentPeriodEnd: 100 }, feature: "audit", now: 150 }).reason, "billing_period_invalid");
  assert.throws(() => evaluate({ subscription, feature: "agentCalls", usage: -1, now: 150 }), /usage/);
  assert.throws(() => evaluate({ subscription, feature: "agentCalls", usage: 1.5, now: 150 }), /usage/);
});
