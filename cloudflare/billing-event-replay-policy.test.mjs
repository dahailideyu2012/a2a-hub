import test from "node:test";
import assert from "node:assert/strict";
import { classifyProviderBillingEvent } from "./billing-event-replay-policy.js";
const digestA = "a".repeat(64);
const digestB = "b".repeat(64);
const current = {
  providerId: "stripe", watermark: { createdAt: 100, eventId: "evt-2" },
  knownEvents: [{ providerId: "stripe", eventId: "evt-1", payloadDigest: digestA, createdAt: 90 }]
};
const event = { providerId: "stripe", eventId: "evt-3", payloadDigest: digestA, createdAt: 101 };
test("applies a newer provider event and advances its provider-local watermark", () => {
  assert.deepEqual(classifyProviderBillingEvent(current, event), {
    action: "apply", reason: null, nextWatermark: { createdAt: 101, eventId: "evt-3" }
  });
});
test("ignores exact duplicate event replay and rejects payload digest conflicts", () => {
  assert.equal(classifyProviderBillingEvent(current, { ...current.knownEvents[0] }).reason, "duplicate_event");
  assert.equal(classifyProviderBillingEvent(current, { ...current.knownEvents[0], payloadDigest: digestB }).reason, "event_payload_conflict");
});
test("rejects older events and deterministic same-timestamp regressions", () => {
  assert.equal(classifyProviderBillingEvent(current, { ...event, eventId: "evt-4", createdAt: 99 }).reason, "stale_provider_event");
  assert.equal(classifyProviderBillingEvent(current, { ...event, createdAt: 100, eventId: "evt-2" }).reason, "stale_provider_event");
  assert.equal(classifyProviderBillingEvent(current, { ...event, createdAt: 100, eventId: "evt-3" }).action, "apply");
});
test("isolates provider watermarks and rejects cross-provider substitution", () => {
  assert.throws(() => classifyProviderBillingEvent(current, { ...event, providerId: "adyen" }), /mismatch/);
});
test("rejects malformed provider IDs, digests and timestamps", () => {
  assert.throws(() => classifyProviderBillingEvent(current, { ...event, eventId: "../x" }), /invalid/);
  assert.throws(() => classifyProviderBillingEvent(current, { ...event, payloadDigest: "bad" }), /invalid/);
  assert.throws(() => classifyProviderBillingEvent(current, { ...event, createdAt: -1 }), /invalid/);
});
