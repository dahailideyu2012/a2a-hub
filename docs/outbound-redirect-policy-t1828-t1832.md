# Outbound redirect policy (T1828–T1832)

Adds a conservative redirect-chain validator for outbound Agent discovery requests. It requires HTTPS, rejects credentials/fragments/non-default ports, limits redirect count, requires same-origin redirects and detects loops.

This is not a complete SSRF defense. It does not resolve or pin DNS, validate IP address ranges, open sockets, or guarantee that a caller's HTTP client disables automatic redirects. The transport must disable automatic redirects, validate every hop before following it, and bind validated DNS answers to the actual connection.
