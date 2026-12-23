import test from "node:test";
import assert from "node:assert/strict";
import { calculateInvoiceLineTotal, calculateInvoiceProration, sumInvoiceLines } from "./invoice-proration.js";

test("calculates line totals using integer minor units", () => {
  assert.deepEqual(calculateInvoiceLineTotal({ unitAmountMinor: 1999, quantity: 3, currency: "USD" }), {
    currency: "USD", unitAmountMinor: 1999, quantity: 3, totalMinor: 5997,
  });
});

test("prorates a half-open period with deterministic half-up rounding", () => {
  const result = calculateInvoiceProration({ unitAmountMinor: 1000, quantity: 1, currency: "USD", periodStart: 0, periodEnd: 3, effectiveAt: 1 });
  assert.equal(result.proratedAmountMinor, 667);
  assert.equal(result.creditedAmountMinor, 333);
  assert.equal(result.remainingSeconds, 2);
  assert.equal(calculateInvoiceProration({ unitAmountMinor: 1000, currency: "USD", periodStart: 0, periodEnd: 10, effectiveAt: 10 }).proratedAmountMinor, 0);
  assert.equal(calculateInvoiceProration({ unitAmountMinor: 1000, currency: "USD", periodStart: 0, periodEnd: 10, effectiveAt: 0 }).proratedAmountMinor, 1000);
});

test("sums unique invoice lines in one currency and rejects mixed currency or duplicate IDs", () => {
  const lines = [{ id: "line-1", unitAmountMinor: 120, quantity: 2, currency: "USD" }, { id: "line-2", unitAmountMinor: 50, quantity: 1, currency: "USD" }];
  assert.deepEqual(sumInvoiceLines(lines, "USD"), { currency: "USD", lineCount: 2, totalMinor: 290 });
  assert.throws(() => sumInvoiceLines([...lines, lines[0]], "USD"), /unique valid identifiers/);
  assert.throws(() => sumInvoiceLines([{ ...lines[0], currency: "EUR" }], "USD"), /invoice currency/);
});

test("rejects invalid boundaries, floats, overflow and malformed currency", () => {
  assert.throws(() => calculateInvoiceLineTotal({ unitAmountMinor: 1.2, quantity: 1, currency: "USD" }), /safe integer/);
  assert.throws(() => calculateInvoiceLineTotal({ unitAmountMinor: 1, quantity: 1, currency: "usd" }), /uppercase ISO/);
  assert.throws(() => calculateInvoiceProration({ unitAmountMinor: 10, currency: "USD", periodStart: 10, periodEnd: 10, effectiveAt: 10 }), /after periodStart/);
  assert.throws(() => calculateInvoiceProration({ unitAmountMinor: 10, currency: "USD", periodStart: 0, periodEnd: 10, effectiveAt: 11 }), /inside the billing period/);
  assert.throws(() => calculateInvoiceLineTotal({ unitAmountMinor: Number.MAX_SAFE_INTEGER, quantity: 2, currency: "USD" }), /safe integer range/);
});
