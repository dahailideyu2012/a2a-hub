# Scheduler lease renewal guard (T1863–T1867)

Adds a pure lease-renewal decision policy with exact generation fencing, renewal-window checks, bounded requested TTL and a hard maximum total lease duration. A successful renewal returns a new expiry and next generation.

This does not persist or renew a lease, coordinate multiple Workers, or prove ownership of a token. Production callers must atomically compare the current generation/owner token and persist the returned expiry and generation in one transaction.
