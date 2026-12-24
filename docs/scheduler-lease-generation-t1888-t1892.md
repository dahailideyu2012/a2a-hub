# T1888–T1892 — Scheduler lease generation fencing

Extends the existing unified scheduler claim path so each new lease increments a persistent `lease_generation` and returns it to the worker. Adds generation-aware renewal and completion operations that require the exact task key, lease token, generation, leased state, and unexpired lease. A successful renewal advances the generation and returns the new value; stale generations fail closed.

The existing token-only methods remain for compatibility and should be migrated to the fenced API by their callers before token-only completion is retired. The generation is stored in the existing D1 `automation_tasks` row, not in process memory. A real SQLite integration test applies the migration with foreign keys enabled and verifies stale-generation rejection. This does not itself implement a Worker alarm or claim a production queue.
