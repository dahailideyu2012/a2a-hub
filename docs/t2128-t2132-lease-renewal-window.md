# T2128–T2132 — Lease renewal window

Adds a deterministic lease extension decision bounded by the task deadline and an absolute maximum lease expiry.

Boundary: this policy does not renew a lease, verify ownership, or provide fencing. Callers must re-check tenant/task/lease generation and persist the extension using an atomic compare-and-set.