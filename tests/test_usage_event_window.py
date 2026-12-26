import unittest
from a2a_hub.usage_event_window import classify_usage_event_window as classify


class UsageEventWindowTests(unittest.TestCase):
    def setUp(self):
        self.base = dict(tenant_id="tenant1", event_id="event1", occurred_at=150,
                         window_start=100, window_end=200, now=250, allowed_lateness_ms=20)

    def test_accepts_event_inside_half_open_window(self):
        self.assertEqual(classify(**self.base)["status"], "accepted")

    def test_classifies_before_after_and_late_boundaries(self):
        self.assertEqual(classify(**{**self.base, "occurred_at": 99})["reason"], "before_window")
        self.assertEqual(classify(**{**self.base, "occurred_at": 200})["status"], "late")
        self.assertEqual(classify(**{**self.base, "occurred_at": 220})["status"], "late")
        self.assertEqual(classify(**{**self.base, "occurred_at": 221})["reason"], "after_window")

    def test_rejects_future_events_and_invalid_windows(self):
        self.assertEqual(classify(**{**self.base, "occurred_at": 251})["reason"], "event_from_future")
        self.assertEqual(classify(**{**self.base, "window_end": 100})["reason"], "input_invalid")

    def test_rejects_bool_negative_and_unsafe_integer_values(self):
        self.assertEqual(classify(**{**self.base, "now": True})["reason"], "input_invalid")
        self.assertEqual(classify(**{**self.base, "occurred_at": -1})["reason"], "input_invalid")
        self.assertEqual(classify(**{**self.base, "now": 2**53})["reason"], "input_invalid")


if __name__ == "__main__":
    unittest.main()
