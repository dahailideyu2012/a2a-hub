# T2088–T2092 — Request replay window

Adds a deterministic signed-request freshness evaluator with bounded clock skew, nonce TTL, identifier validation, bool rejection for integer fields, and expiry overflow protection.

Boundary: this module does not verify signatures, authenticate the tenant/audience, store or consume nonces, or provide distributed replay protection. The caller must verify the signature first and atomically reserve the tenant/audience/nonce tuple in durable storage before accepting the request.
