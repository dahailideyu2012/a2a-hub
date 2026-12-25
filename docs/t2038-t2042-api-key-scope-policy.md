# T2038–T2042 — Non-escalating API key scope reduction

Adds a pure policy evaluator for reducing an existing API key's permission set.

- Accepts only bounded, unique, canonical scope identifiers.
- Rejects wildcard or malformed scope values.
- Requires every requested scope to already exist in the current key's scope set.
- Returns sorted effective and removed scope lists without mutating caller input.

Boundary: no API key authentication, rotation, revocation, permission persistence, tenant membership evaluation or live request authorization is implemented. The caller must bind the current scope set to an authenticated key and persist reductions atomically. No database persistence is implemented here.
