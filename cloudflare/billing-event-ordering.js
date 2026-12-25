const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DIGEST = /^[a-f0-9]{64}$/i;
function validEvent(event) {
  if (!event || typeof event !== "object" || Array.isArray(event)) throw new TypeError("event is invalid");
  for (const key of ["provider", "eventId"]) if (typeof event[key] !== "string" || !ID.test(event[key])) throw new TypeError(key + " is invalid");
  if (typeof event.digest !== "string" || !DIGEST.test(event.digest)) throw new TypeError("digest is invalid");
  if (!Number.isSafeInteger(event.occurredAt) || event.occurredAt < 0) throw new RangeError("occurredAt is invalid");
  if (event.sequence !== undefined && (!Number.isSafeInteger(event.sequence) || event.sequence < 0)) throw new RangeError("sequence is invalid");
}
export function compareBillingProviderEvents(a, b) {
  validEvent(a); validEvent(b);
  return a.occurredAt - b.occurredAt ||
    (a.sequence ?? -1) - (b.sequence ?? -1) ||
    a.eventId.localeCompare(b.eventId, "en");
}
export function classifyBillingProviderEvent({ current, incoming } = {}) {
  validEvent(incoming);
  if (current === null || current === undefined) return { action: "apply", reason: "first_event" };
  validEvent(current);
  if (current.provider !== incoming.provider) return { action: "reject", reason: "provider_mismatch" };
  if (current.eventId === incoming.eventId) {
    return current.digest.toLowerCase() === incoming.digest.toLowerCase()
      ? { action: "ignore", reason: "exact_duplicate" }
      : { action: "reject", reason: "event_id_digest_conflict" };
  }
  if (incoming.occurredAt < current.occurredAt) return { action: "ignore", reason: "stale_timestamp" };
  if (incoming.occurredAt === current.occurredAt) {
    const currentSequence = current.sequence ?? -1;
    const incomingSequence = incoming.sequence ?? -1;
    if (incomingSequence < currentSequence) return { action: "ignore", reason: "stale_sequence" };
    if (incomingSequence === currentSequence && incoming.eventId.localeCompare(current.eventId, "en") <= 0) return { action: "ignore", reason: "deterministic_tie_break" };
  }
  return { action: "apply", reason: "newer_event" };
}
export function orderBillingProviderEvents(events) {
  if (!Array.isArray(events) || events.length > 10000) throw new TypeError("events are invalid");
  for (const event of events) validEvent(event);
  return [...events].sort(compareBillingProviderEvents);
}
