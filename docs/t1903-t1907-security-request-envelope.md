# T1903–T1907 — Tenant-bound Agent request/response envelope

Adds a bounded immutable request envelope carrying tenant, target Agent, request ID, method, HTTPS target origin, validity window and JSON payload size. Response validation binds the same tenant/Agent/request/origin tuple, checks the request expiry window, status shape and response byte ceiling.

Security boundary: this is correlation and input-boundary validation, not cryptographic peer authentication, request signing, DNS resolution, IP pinning, TLS certificate pinning, or a substitute for the outbound transport policy. The caller must authenticate the peer and enforce the pinned transport before accepting the response. Tests cover cross-tenant correlation rejection, expiry, URL credentials/fragments, and byte limits.
