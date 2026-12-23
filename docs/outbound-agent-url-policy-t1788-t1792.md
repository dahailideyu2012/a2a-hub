# Outbound Agent URL policy primitive (T1788–T1792)

Provides a conservative URL syntax and allowlist check for outbound Agent endpoints: HTTPS only, no credentials/fragments, public DNS hostnames only, no IP literals or common private/special IPv4 ranges, approved ports, optional exact/subdomain host allowlist, and same-origin-only redirect validation.

This is **not a complete SSRF defense**. It does not resolve DNS, pin addresses, defend against DNS rebinding, or control redirects performed by a caller that ignores the returned policy. Production callers must resolve and validate every address at connection time, pin the vetted address, disable automatic redirects, and reapply policy on every hop. This PR adds a standalone primitive and does not wire it into existing outbound transports.
