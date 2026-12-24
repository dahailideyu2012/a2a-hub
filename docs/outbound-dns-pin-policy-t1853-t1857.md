# Outbound DNS pin-set policy (T1853–T1857)

Adds a short-lived, hostname-bound DNS pin-set policy. It accepts only canonical public IPv4 answers, rejects private/special/reserved ranges, sorts answers deterministically, limits the set to 16 addresses and caps pin lifetime at 300 seconds. A caller can verify that a resolved address remains inside the exact hostname's live pin set.

This is not a DNS resolver or socket implementation. A production transport must resolve once, validate the complete answer set, connect to one of these exact pinned addresses while preserving TLS hostname verification, and re-resolve only after expiry. Automatic redirects must remain disabled or independently revalidated.
