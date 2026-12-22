# Scheduler ready-queue age bands (T1648–T1650)

Read-only distribution of due-ready scheduler tasks across the five fixed lanes. Age bands are under 1 minute, 1–5 minutes, 5 minutes–1 hour, and over 1 hour. Future-scheduled tasks and tasks outside the ready state are excluded.

The caller-supplied clock, lane and result limit are validated before database access. Lane filters are allowlisted and bound; output is capped at 20 groups. Only aggregate counts, age metrics and the oldest ready timestamp are returned; task keys, payloads and lease credentials are excluded.

Validation: `node --test cloudflare/scheduler-ready-queue-age-bands.test.mjs` and `pytest -q tests/test_scheduler_ready_queue_age_bands_sqlite.py`.
