# T2063–T2067 — API key rotation overlap window

Adds a pure policy for a bounded overlap between an active key and its replacement. It requires tenant-bound distinct key IDs, an active replacement within the configured time window, and a replacement scope set that is a subset of the current key's scopes.

Boundary: this module never receives, stores, hashes, compares, or issues secret material. It does not rotate credentials, revoke keys, update D1, or authenticate requests. Callers must implement atomic key-state transitions and secret handling separately.
