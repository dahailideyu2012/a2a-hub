import unittest
from a2a_hub.webhook_timestamp_policy import evaluate_webhook_timestamp as evaluate


class WebhookTimestampPolicyTests(unittest.TestCase):
    def setUp(self):
        self.base = dict(tenant_id="tenant1", key_id="key1", signed_at=1000, now=1050,
                         max_skew_ms=100, key_valid_from=900, key_valid_until=1200)

    def test_accepts_fresh_timestamp_within_key_validity(self):
        self.assertEqual(evaluate(**self.base)["reason"], "timestamp_fresh")

    def test_rejects_stale_and_future_timestamps(self):
        self.assertEqual(evaluate(**{**self.base, "signed_at": 800})["reason"], "key_outside_validity")
        self.assertEqual(evaluate(**{**self.base, "signed_at": 1300})["reason"], "key_outside_validity")
        self.assertEqual(evaluate(**{**self.base, "signed_at": 800, "key_valid_from": 0})["reason"], "timestamp_stale")

    def test_uses_inclusive_start_and_exclusive_key_expiry(self):
        self.assertEqual(evaluate(**{**self.base, "signed_at": 900})["reason"], "timestamp_fresh")
        self.assertEqual(evaluate(**{**self.base, "signed_at": 1200})["reason"], "key_outside_validity")

    def test_rejects_boolean_negative_and_unsafe_timestamps(self):
        self.assertEqual(evaluate(**{**self.base, "now": True})["reason"], "input_invalid")
        self.assertEqual(evaluate(**{**self.base, "signed_at": -1})["reason"], "input_invalid")
        self.assertEqual(evaluate(**{**self.base, "now": 2**53})["reason"], "input_invalid")


if __name__ == "__main__":
    unittest.main()
