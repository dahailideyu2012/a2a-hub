import unittest
from a2a_hub.subscription_entitlement import classify_subscription_entitlement as classify


class SubscriptionEntitlementTests(unittest.TestCase):
    def setUp(self):
        self.base = dict(tenant_id="tenant1", subscription_id="sub1", status="active",
                         starts_at=100, ends_at=200, now=150, grace_until=250)

    def test_active_and_grace_windows(self):
        self.assertEqual(classify(**self.base)["reason"], "active")
        self.assertEqual(classify(**{**self.base, "now": 220})["reason"], "grace_period")

    def test_rejects_before_start_suspended_and_expired(self):
        self.assertEqual(classify(**{**self.base, "now": 99})["reason"], "not_yet_active")
        self.assertEqual(classify(**{**self.base, "status": "suspended"})["reason"], "suspended")
        self.assertEqual(classify(**{**self.base, "now": 250})["reason"], "expired")

    def test_rejects_invalid_time_order_and_bool(self):
        self.assertEqual(classify(**{**self.base, "ends_at": 100})["reason"], "input_invalid")
        self.assertEqual(classify(**{**self.base, "now": True})["reason"], "input_invalid")


if __name__ == "__main__":
    unittest.main()
