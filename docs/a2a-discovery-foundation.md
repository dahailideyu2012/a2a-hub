# T1708–T1712: Agent discovery foundation

Adds a process-local Agent Card cache with bounded TTL, explicit invalidation, defensive copies, injectable clock/fetch, and structural validation before cache insertion. Discovery URLs must be HTTPS; cards require a non-empty name/version and well-formed skill IDs. This module is deliberately isolated and not yet wired into the registry or remote adapter. Integration requires a follow-up that defines cache invalidation on registry/config changes and confirms protocol-version compatibility.

Validation: `pytest -q tests/test_discovery_cache.py`.