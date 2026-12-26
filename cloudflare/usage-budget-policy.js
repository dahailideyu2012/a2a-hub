const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** Computes a bounded reservation decision; atomic reservation and ledger writes belong to the caller. */
export function evaluateUsageBudget({ tenantId, periodId, limitUnits, consumedUnits, reservedUnits = 0, requestedUnits, maxRequestUnits } = {}) {
  if (![tenantId, periodId].every(value => typeof value === "string" && ID.test(value)) ||
      ![limitUnits, consumedUnits, reservedUnits, requestedUnits, maxRequestUnits].every(value => Number.isSafeInteger(value) && value >= 0) ||
      requestedUnits === 0 || maxRequestUnits === 0 || requestedUnits > maxRequestUnits) {
    return Object.freeze({ allowed: false, reason: "input_invalid" });
  }
  if (consumedUnits > limitUnits || reservedUnits > limitUnits - consumedUnits) {
    return Object.freeze({ allowed: false, reason: "budget_already_exhausted", remainingUnits: 0 });
  }
  const remainingUnits = limitUnits - consumedUnits - reservedUnits;
  if (requestedUnits > remainingUnits) return Object.freeze({ allowed: false, reason: "insufficient_budget", remainingUnits });
  return Object.freeze({ allowed: true, reason: "budget_available", tenantId, periodId, remainingUnits: remainingUnits - requestedUnits, reservationUnits: requestedUnits });
}
