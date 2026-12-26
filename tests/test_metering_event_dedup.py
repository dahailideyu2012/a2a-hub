import unittest
from a2a_hub.metering_event_dedup import classify_metering_event_deduplication as classify


class MeteringEventDedupTests(unittest.TestCase):
    def setUp(self):
        self.base = dict(tenant_id="tenant1", event_id="evt1", payload_digest="a" * 64,
                         occurred_at=100, received_at=110, now=120, dedup_window_ms=1000)

    def test_accepts_new_and_identifies_exact_duplicate(self):
        self.assertEqual(classify(**self.base)["reason"], "new_event")
        duplicate = classify(**{**self.base, "existing_tenant_id": "tenant1",
                                "existing_event_id": "evt1", "existing_payload_digest": "a" * 64,
                                "existing_received_at": 115})
        self.assertEqual(duplicate["reason"], "duplicate_event")
        self.assertTrue(duplicate["duplicate"])

    def test_rejects_payload_conflict_cross_tenant_and_expired_record(self):
        existing = dict(existing_tenant_id="tenant1", existing_event_id="evt1",
                        existing_payload_digest="b" * 64, existing_received_at=115)
        self.assertEqual(classify(**self.base, **existing)["reason"], "event_id_payload_conflict")
        cross_tenant = {**existing, "existing_tenant_id": "tenant2", "existing_payload_digest": "a" * 64}
        self.assertEqual(classify(**self.base, **cross_tenant)["reason"], "tenant_mismatch")
        expired = {**self.base, **existing, "existing_payload_digest": "a" * 64, "now": 2000}
        self.assertEqual(classify(**expired)["reason"], "dedup_record_expired")

    def test_fails_closed_for_incomplete_records_and_bad_inputs(self):
        self.assertEqual(classify(**self.base, existing_event_id="evt1")["reason"], "existing_record_incomplete")
        self.assertEqual(classify(**{**self.base, "now": True})["reason"], "input_invalid")
        self.assertEqual(classify(**{**self.base, "payload_digest": "not-a-digest"})["reason"], "input_invalid")


if __name__ == "__main__":
    unittest.main()
