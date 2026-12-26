# T2163–T2167 — Webhook request binding

## Purpose
Bind authenticated webhook claims to the actual request dimensions before an application handler acts.

## Contract
- Requires exact tenant and audience equality.
- Requires exact uppercase HTTP method and path equality; paths with query/fragment, backslash, duplicate separators, or dot segments are rejected.
- Requires a bounded, unique, non-wildcard granted-scope list containing the required scope.
- Does not normalize a request into a different path; exact signed/received values must match.

## Production boundary
This is a post-authentication binding policy. It does not verify HMAC/signatures, parse Authorization headers, canonicalize proxy URLs, consume nonces, or provide key storage. The caller must verify the signature over the same canonical request representation and enforce tenant isolation.
