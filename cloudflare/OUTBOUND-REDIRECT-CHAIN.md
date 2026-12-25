# T1953–T1957 — Outbound redirect-chain policy

Evaluates a supplied redirect chain without performing network I/O. Only HTTPS destinations on the default/443 port are accepted; credentials, fragments, localhost/local names and IP-literal hosts are rejected. Same-origin redirects are allowed by default. Cross-origin redirects require both an explicit opt-in and an exact hostname allowlist entry. Relative locations are resolved against the immediately preceding URL, and loops or hop-limit violations fail closed.

Boundary: this is not a DNS resolver, socket pinning implementation, TLS verifier or HTTP redirect client. The caller must re-run outbound DNS pin-set verification for every hop, bind the actual socket to the verified address, and validate every subsequent redirect before following it.
