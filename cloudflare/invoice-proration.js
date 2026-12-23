const CURRENCY = /^[A-Z]{3}$/;
const MAX_QUANTITY = 1_000_000;

function integer(value, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new TypeError(`${name} must be a safe integer from ${min} to ${max}`);
  return value;
}

function checkedBigInt(value, name) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError(`${name} exceeds the safe integer range`);
  return Number(value);
}

function roundHalfUp(numerator, denominator) {
  return (numerator * 2n + denominator) / (2n * denominator);
}

export function calculateInvoiceLineTotal({ unitAmountMinor, quantity, currency }) {
  integer(unitAmountMinor, "unitAmountMinor");
  integer(quantity, "quantity", { min: 1, max: MAX_QUANTITY });
  if (typeof currency !== "string" || !CURRENCY.test(currency)) throw new TypeError("currency must be a three-letter uppercase ISO code");
  const total = checkedBigInt(BigInt(unitAmountMinor) * BigInt(quantity), "line total");
  return Object.freeze({ currency, unitAmountMinor, quantity, totalMinor: total });
}

/** Prorates an integer minor-unit line amount over a half-open billing period [start,end). */
export function calculateInvoiceProration({
  unitAmountMinor, quantity = 1, currency, periodStart, periodEnd, effectiveAt,
}) {
  integer(unitAmountMinor, "unitAmountMinor");
  integer(quantity, "quantity", { min: 1, max: MAX_QUANTITY });
  integer(periodStart, "periodStart");
  integer(periodEnd, "periodEnd", { min: 1 });
  integer(effectiveAt, "effectiveAt");
  if (typeof currency !== "string" || !CURRENCY.test(currency)) throw new TypeError("currency must be a three-letter uppercase ISO code");
  if (periodEnd <= periodStart) throw new RangeError("periodEnd must be after periodStart");
  if (effectiveAt < periodStart || effectiveAt > periodEnd) throw new RangeError("effectiveAt must be inside the billing period or at its end");
  const duration = BigInt(periodEnd - periodStart);
  const remaining = BigInt(periodEnd - effectiveAt);
  const fullAmount = BigInt(unitAmountMinor) * BigInt(quantity);
  const numerator = fullAmount * remaining;
  const prorated = checkedBigInt(roundHalfUp(numerator, duration), "prorated amount");
  return Object.freeze({
    currency, unitAmountMinor, quantity, fullAmountMinor: checkedBigInt(fullAmount, "full amount"),
    proratedAmountMinor: prorated, creditedAmountMinor: checkedBigInt(fullAmount - BigInt(prorated), "credit amount"),
    periodStart, periodEnd, effectiveAt, remainingSeconds: Number(remaining), totalSeconds: Number(duration),
  });
}

export function sumInvoiceLines(lines, currency) {
  if (!Array.isArray(lines) || lines.length === 0) throw new TypeError("lines must be a non-empty array");
  if (typeof currency !== "string" || !CURRENCY.test(currency)) throw new TypeError("currency must be a three-letter uppercase ISO code");
  let total = 0n;
  const ids = new Set();
  for (const line of lines) {
    if (!line || typeof line !== "object" || Array.isArray(line)) throw new TypeError("each invoice line must be an object");
    if (typeof line.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(line.id) || ids.has(line.id)) throw new TypeError("invoice line ids must be unique valid identifiers");
    ids.add(line.id);
    if (line.currency !== currency) throw new TypeError("all invoice lines must use the invoice currency");
    const normalized = calculateInvoiceLineTotal(line);
    total += BigInt(normalized.totalMinor);
  }
  return Object.freeze({ currency, lineCount: lines.length, totalMinor: checkedBigInt(total, "invoice total") });
}
