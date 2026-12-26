# T2178–T2182 — Bounded task lease renewal window

## Purpose
Determine whether a running task may renew its execution lease without allowing unbounded lease extension.

## Contract
- Only claimed/running tasks with the current expected generation may renew.
- Renewal is allowed only inside a configured pre-expiry window and before the task deadline.
- Requested extension, per-renewal extension, total renewal count, and safe-integer timestamp bounds are enforced.
- The proposed expiry is capped by both the extension ceiling and task deadline; each renewal advances the fencing generation.

## Production boundary
The scheduler must perform a tenant-scoped compare-and-swap that checks status, lease token/generation, cancellation state, and current expiry in one transaction. This policy does not extend leases in storage, heartbeat workers, or guarantee exclusive execution.
