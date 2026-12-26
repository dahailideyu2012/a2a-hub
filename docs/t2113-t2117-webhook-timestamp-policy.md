# T2113–T2117 — Webhook timestamp policy

Adds a deterministic freshness gate for an already authenticated webhook: tenant/key identifiers, signed timestamp within the key's validity interval, bounded clock skew, and strict safe-integer validation.

Boundary: this function does not verify HMAC/signatures, resolve a key, reserve a nonce, or prevent replay by itself. The caller must verify the signature first, resolve the tenant-bound key and atomically consume an event ID/nonce in durable storage.