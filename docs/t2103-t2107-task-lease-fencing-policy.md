# T2103–T2107 — Task lease fencing policy

Adds a pure pre-side-effect check for tenant/task identity, exact lease owner and token, matching fencing generation, and a lease that has not expired (expiry is exclusive).

Boundary: this does not acquire, renew, persist or release leases, and cannot prevent a stale worker unless the storage mutation itself atomically checks the fencing generation and lease owner. Callers must enforce the returned generation in the same transaction as each protected side effect.