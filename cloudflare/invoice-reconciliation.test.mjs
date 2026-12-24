import test from "node:test";
import assert from "node:assert/strict";
import { reconcileInvoice } from "./invoice-reconciliation.js";

const expected = {
  currency: "USD", totalMinor: 1500,
  lines: [{ id: "plan", amountMinor: 1000 }, { id: "usage", amountMinor: 500 }]
};

test("matches identical provider invoice lines and totals", () => {
  const result = reconcileInvoice(expected, structuredClone(expected));
  assert.equal(result.status, "matched");
  assert.deepEqual(result.discrepancies, []);
});

test("reports missing, unexpected and amount-mismatched lines deterministically", () => {
  const provider = {
    currency: "USD", totalMinor: 1600,
    lines: [{ id: "plan", amountMinor: 1100 }, { id: "tax", amountMinor: 500 }]
  };
  const result = reconcileInvoice(expected, provider);
  assert.equal(result.status, "mismatch");
  assert.deepEqual(result.discrepancies.map(x => x.type), [
    "amount_mismatch", "missing_provider_line", "total_mismatch", "unexpected_provider_line"
  ]);
});

test("reports currency mismatch without coercing amounts", () => {
  const provider = { currency: "EUR", totalMinor: 1500, lines: expected.lines };
  const result = reconcileInvoice(expected, provider);
  assert.equal(result.currency, null);
  assert.ok(result.discrepancies.some(x => x.type === "currency_mismatch"));
});

test("rejects duplicate IDs, invalid currencies and inconsistent totals", () => {
  assert.throws(() => reconcileInvoice(expected, {
    currency: "USD", totalMinor: 2000,
    lines: [{ id: "x", amountMinor: 1000 }, { id: "x", amountMinor: 1000 }]
  }), /duplicate/);
  assert.throws(() => reconcileInvoice(expected, {
    currency: "US", totalMinor: 0, lines: []
  }), /currency/);
  assert.throws(() => reconcileInvoice(expected, {
    currency: "USD", totalMinor: 999, lines: expected.lines
  }), /line sum/);
});

test("rejects unsafe integer totals and excessive line counts", () => {
  assert.throws(() => reconcileInvoice(expected, {
    currency: "USD", totalMinor: Number.MAX_SAFE_INTEGER + 1, lines: []
  }), /total/);
  assert.throws(() => reconcileInvoice(expected, {
    currency: "USD", totalMinor: 0, lines: Array(1001).fill({ id: "x", amountMinor: 0 })
  }), /lines/);
});
