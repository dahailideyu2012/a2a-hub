import test from "node:test";
import assert from "node:assert/strict";
import { classifyBillingProviderEvent, compareBillingProviderEvents, orderBillingProviderEvents } from "./billing-event-ordering.js";
const event = (eventId, occurredAt, extra = {}) => ({ provider: "pay-a", eventId, digest: "a".repeat(64), occurredAt, ...extra });
test("classifies exact replay and digest conflict without cross-provider confusion", () => {
  assert.deepEqual(classifyBillingProviderEvent({ current: event("evt-1", 10), incoming: event("evt-1", 10) }), { action: "ignore", reason: "exact_duplicate" });
  assert.deepEqual(classifyBillingProviderEvent({ current: event("evt-1", 10), incoming: event("evt-1", 10, { digest: "b".repeat(64) }) }), { action: "reject", reason: "event_id_digest_conflict" });
  assert.deepEqual(classifyBillingProviderEvent({ current: event("evt-1", 10), incoming: { ...event("evt-2", 11), provider: "pay-b" } }), { action: "reject", reason: "provider_mismatch" });
});
test("rejects stale timestamp and sequence while allowing monotonic events", () => {
  assert.equal(classifyBillingProviderEvent({ current: event("evt-2", 20), incoming: event("evt-1", 19) }).reason, "stale_timestamp");
  assert.equal(classifyBillingProviderEvent({ current: event("evt-2", 20, { sequence: 4 }), incoming: event("evt-3", 20, { sequence: 3 }) }).reason, "stale_sequence");
  assert.equal(classifyBillingProviderEvent({ current: event("evt-2", 20), incoming: event("evt-3", 21) }).action, "apply");
});
test("provides deterministic ordering for same-timestamp events", () => {
  const input = [event("evt-z", 10, { sequence: 1 }), event("evt-a", 10, { sequence: 1 }), event("evt-0", 9)];
  assert.deepEqual(orderBillingProviderEvents(input).map(x => x.eventId), ["evt-0", "evt-a", "evt-z"]);
  assert.equal(compareBillingProviderEvents(event("a", 1), event("b", 1)) < 0, true);
  assert.deepEqual(classifyBillingProviderEvent({ current: event("evt-z", 10), incoming: event("evt-a", 10) }), { action: "ignore", reason: "deterministic_tie_break" });
  assert.deepEqual(classifyBillingProviderEvent({ current: event("evt-a", 10), incoming: event("evt-z", 10) }), { action: "apply", reason: "newer_event" });
  assert.deepEqual(classifyBillingProviderEvent({ current: event("evt-a", 10, { sequence: 2 }), incoming: event("evt-z", 10, { sequence: 1 }) }), { action: "ignore", reason: "stale_sequence" });
});
test("rejects malformed identifiers, digests and timestamps", () => {
  assert.throws(() => classifyBillingProviderEvent({ incoming: event("bad id", 1) }), /eventId/);
  assert.throws(() => orderBillingProviderEvents([event("x", -1)]), /occurredAt/);
});
