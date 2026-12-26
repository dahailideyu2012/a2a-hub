const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** Stateless sequence check. The caller must atomically persist accepted sequence numbers. */
export function evaluateMessageOrdering({ tenantId, streamId, messageId, sequence, lastAcceptedSequence, maxGap = 1 } = {}) {
  if (![tenantId, streamId, messageId].every(value => typeof value === "string" && ID.test(value)) ||
      ![sequence, lastAcceptedSequence, maxGap].every(value => Number.isSafeInteger(value) && value >= 0) ||
      sequence === 0 || maxGap === 0) {
    return Object.freeze({ accepted: false, reason: "input_invalid" });
  }
  if (lastAcceptedSequence === Number.MAX_SAFE_INTEGER) return Object.freeze({ accepted: false, reason: "sequence_exhausted" });
  if (sequence <= lastAcceptedSequence) {
    return Object.freeze({ accepted: false, duplicate: true, reason: sequence === lastAcceptedSequence ? "sequence_replay" : "sequence_stale" });
  }
  const expectedSequence = lastAcceptedSequence + 1;
  if (!Number.isSafeInteger(expectedSequence)) return Object.freeze({ accepted: false, reason: "sequence_exhausted" });
  if (sequence !== expectedSequence) {
    const gap = sequence - expectedSequence;
    if (gap > maxGap) return Object.freeze({ accepted: false, reason: "sequence_gap_too_large", expectedSequence, gap });
    return Object.freeze({ accepted: false, reason: "sequence_gap", expectedSequence, gap });
  }
  return Object.freeze({ accepted: true, reason: "next_in_sequence", nextAcceptedSequence: sequence });
}
