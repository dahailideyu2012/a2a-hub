const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DIGEST = /^[a-f0-9]{64}$/i;
function validEvent(event, label) {
  if (!event || typeof event !== "object" || Array.isArray(event) ||
      typeof event.providerId !== "string" || !ID.test(event.providerId) ||
      typeof event.eventId !== "string" || !ID.test(event.eventId) ||
      typeof event.payloadDigest !== "string" || !DIGEST.test(event.payloadDigest) ||
      !Number.isSafeInteger(event.createdAt) || event.createdAt < 0) {
    throw new TypeError(label + " event is invalid");
  }
}
export function classifyProviderBillingEvent(current, incoming) {
  validEvent(incoming, "incoming");
  if (!current || typeof current !== "object" || Array.isArray(current) ||
      typeof current.providerId !== "string" || !ID.test(current.providerId)) {
    throw new TypeError("current provider state is invalid");
  }
  if (current.providerId !== incoming.providerId) throw new TypeError("provider identity mismatch");
  const known = current.knownEvents ?? [];
  if (!Array.isArray(known) || known.length > 10000) throw new RangeError("known event set is invalid");
  for (const item of known) validEvent(item, "known");
  const prior = known.find(item => item.eventId === incoming.eventId);
  if (prior) {
    return prior.payloadDigest.toLowerCase() === incoming.payloadDigest.toLowerCase()
      ? { action: "ignore", reason: "duplicate_event" }
      : { action: "reject", reason: "event_payload_conflict" };
  }
  const watermark = current.watermark ?? null;
  if (watermark !== null) {
    if (!watermark || !Number.isSafeInteger(watermark.createdAt) || watermark.createdAt < 0 ||
        typeof watermark.eventId !== "string" || !ID.test(watermark.eventId)) {
      throw new TypeError("provider watermark is invalid");
    }
    if (incoming.createdAt < watermark.createdAt ||
        (incoming.createdAt === watermark.createdAt && incoming.eventId <= watermark.eventId)) {
      return { action: "ignore", reason: "stale_provider_event" };
    }
  }
  return {
    action: "apply",
    reason: null,
    nextWatermark: { createdAt: incoming.createdAt, eventId: incoming.eventId }
  };
}
