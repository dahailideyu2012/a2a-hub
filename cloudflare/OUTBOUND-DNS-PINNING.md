# T1928–T1932 — Outbound DNS pin-set verification

Adds a fail-closed DNS pin snapshot for outbound Agent destinations. It canonicalizes hostnames, accepts only canonical public IPv4 addresses, bounds answer count and TTL, rejects duplicate answers, and requires the live resolution set to match the exact pinned set before use.

Security boundary: IPv6 is intentionally unsupported and rejected rather than partially classified. This is a policy primitive, not a resolver, socket connector, TLS verifier, or substitute for checking every redirect target. The caller must resolve immediately before connection, bind the socket to the verified address set, and repeat validation after redirects.
