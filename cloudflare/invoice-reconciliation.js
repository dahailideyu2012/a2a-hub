const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function validateInvoice(invoice, label) {
  if (!invoice || typeof invoice !== "object" || Array.isArray(invoice)) {
    throw new TypeError(label + " invoice is invalid");
  }
  if (typeof invoice.currency !== "string" || !/^[A-Z]{3}$/.test(invoice.currency)) {
    throw new TypeError(label + " currency is invalid");
  }
  if (!Array.isArray(invoice.lines) || invoice.lines.length > 1000) {
    throw new RangeError(label + " lines are invalid");
  }
  const seen = new Set();
  let total = 0;
  for (const line of invoice.lines) {
    if (!line || typeof line !== "object" || Array.isArray(line) ||
        typeof line.id !== "string" || !ID.test(line.id) ||
        !Number.isSafeInteger(line.amountMinor) || line.amountMinor < 0) {
      throw new TypeError(label + " line is invalid");
    }
    if (seen.has(line.id)) throw new TypeError(label + " contains duplicate line IDs");
    seen.add(line.id);
    total += line.amountMinor;
    if (!Number.isSafeInteger(total)) throw new RangeError(label + " total exceeds safe integer range");
  }
  if (!Number.isSafeInteger(invoice.totalMinor) || invoice.totalMinor < 0 || invoice.totalMinor !== total) {
    throw new TypeError(label + " total does not match line sum");
  }
  return { currency: invoice.currency, totalMinor: total, lines: new Map(invoice.lines.map(x => [x.id, x.amountMinor])) };
}

export function reconcileInvoice(expected, provider) {
  const left = validateInvoice(expected, "expected");
  const right = validateInvoice(provider, "provider");
  const discrepancies = [];
  if (left.currency !== right.currency) {
    discrepancies.push({ type: "currency_mismatch", expected: left.currency, actual: right.currency });
  }
  for (const [id, amount] of left.lines) {
    if (!right.lines.has(id)) discrepancies.push({ type: "missing_provider_line", lineId: id, expectedMinor: amount });
    else if (right.lines.get(id) !== amount) {
      discrepancies.push({ type: "amount_mismatch", lineId: id, expectedMinor: amount, actualMinor: right.lines.get(id) });
    }
  }
  for (const [id, amount] of right.lines) {
    if (!left.lines.has(id)) discrepancies.push({ type: "unexpected_provider_line", lineId: id, actualMinor: amount });
  }
  if (left.totalMinor !== right.totalMinor) {
    discrepancies.push({ type: "total_mismatch", expectedMinor: left.totalMinor, actualMinor: right.totalMinor });
  }
  discrepancies.sort((a, b) => {
    const ak = (a.lineId || "~") + ":" + a.type;
    const bk = (b.lineId || "~") + ":" + b.type;
    return ak < bk ? -1 : ak > bk ? 1 : 0;
  });
  return {
    status: discrepancies.length ? "mismatch" : "matched",
    currency: left.currency === right.currency ? left.currency : null,
    expectedTotalMinor: left.totalMinor,
    providerTotalMinor: right.totalMinor,
    discrepancies
  };
}
