# T2138–T2142 — Webhook signing-key overlap

Adds an identifier-only policy for active signing keys and a bounded previous-key grace window.

Boundary: this module never handles secret bytes, verifies signatures, rotates credentials, or changes persisted key state. Signature verification must use securely retrieved key material and bind the accepted key ID to the tenant and webhook endpoint.