import unittest
from a2a_hub.request_replay_window import evaluate_request_replay_window as evaluate


class RequestReplayWindowTests(unittest.TestCase):
    def setUp(self):
        self.base = dict(tenant_id="tenant1", audience="hub-api", nonce="nonce123",
                         signed_at=1000, now=1050, max_skew_ms=100, nonce_ttl_ms=500)

    def test_accepts_fresh_timestamp_within_skew(self):
        self.assertEqual(evaluate(**self.base)["reason"], "fresh")

    def test_rejects_old_and_future_timestamps_outside_skew(self):
        self.assertEqual(evaluate(**{**self.base, "signed_at": 800})["reason"], "request_stale")
        self.assertEqual(evaluate(**{**self.base, "signed_at": 1200})["reason"], "request_stale")

    def test_rejects_expired_nonce_window_and_overflow(self):
        expired = {**self.base, "now": 1500, "max_skew_ms": 500}
        self.assertEqual(evaluate(**expired)["reason"], "nonce_window_expired")
        overflow = {**self.base, "signed_at": 2**53 - 1, "now": 0, "max_skew_ms": 2**53 - 1}
        self.assertEqual(evaluate(**overflow)["reason"], "expiry_overflow")

    def test_rejects_bool_negative_and_malformed_identifiers(self):
        self.assertEqual(evaluate(**{**self.base, "now": True})["reason"], "input_invalid")
        self.assertEqual(evaluate(**{**self.base, "tenant_id": ""})["reason"], "input_invalid")


if __name__ == "__main__":
    unittest.main()
