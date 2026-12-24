# Outbound DNS address policy primitive (T1803–T1807)

This module conservatively accepts only canonical public IPv4 literals. It rejects private, loopback, link-local, shared, documentation, benchmarking, multicast and reserved IPv4 ranges; any IPv6 or malformed answer fails closed. A DNS answer set is accepted only when every answer is public and unique.

This is a pure classifier, not a resolver, DNS pinning implementation, redirect handler, or network transport. Callers must still bind the validated answer to the actual socket connection and revalidate every redirect. IPv6 is intentionally unsupported until an equivalent tested classifier is added.
