# Durable task lease coordinator

TaskLeaseCoordinator uses Durable Object transactional storage, owner/token fencing, monotonic generations, bounded TTL, renew/release operations and alarm-driven expiry cleanup. Export the class from the Worker entrypoint and bind a Durable Object namespace plus a SQLite-class migration before deployment.

This PR does not enable a production binding or deploy. Callers must authenticate internal requests and use a stable per-task object name. The object coordinates lease ownership; canonical task and outbox state remains in D1. Queue recovery wiring is a separate rollout gate.
