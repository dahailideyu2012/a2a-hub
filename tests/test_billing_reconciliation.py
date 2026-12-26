import unittest
from a2a_hub.billing_reconciliation import classify_billing_reconciliation as classify


class BillingReconciliationTests(unittest.TestCase):
    def setUp(self):
        self.base = dict(tenant_id="tenant1", period_id="2026-12", expected_units=100, billed_units=100)

    def test_classifies_exact_match(self):
        self.assertEqual(classify(**self.base)["status"], "matched")

    def test_classifies_over_and_under_billing(self):
        self.assertEqual(classify(**{**self.base, "billed_units": 120})["status"], "overbilled")
        self.assertEqual(classify(**{**self.base, "billed_units": 80})["status"], "underbilled")

    def test_applies_inclusive_tolerance_boundary(self):
        self.assertEqual(classify(**{**self.base, "billed_units": 103, "tolerance_units": 3})["status"], "within_tolerance")
        self.assertEqual(classify(**{**self.base, "billed_units": 104, "tolerance_units": 3})["status"], "overbilled")

    def test_rejects_bool_negative_and_unsafe_totals(self):
        self.assertEqual(classify(**{**self.base, "billed_units": True})["reason"], "input_invalid")
        self.assertEqual(classify(**{**self.base, "expected_units": -1})["reason"], "input_invalid")


if __name__ == "__main__":
    unittest.main()
