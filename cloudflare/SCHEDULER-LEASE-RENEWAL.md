# T1938–T1942 — Generation-fenced lease renewal

Adds a renewal decision that binds the current lease owner, opaque token, and generation; refuses expired or stale leases; bounds requested extension and total lease horizon; and advances the fencing generation on success. Completion authorization uses the same fencing tuple and expiry checks.

Boundary: pure decision logic only. It does not update D1 rows, issue alarms, or acquire a distributed lock. Callers must apply the returned expiry and generation in one conditional database UPDATE whose WHERE clause includes task ID, tenant ID, owner, token, generation, and live expiry; verify affected-row count before reporting success.
