# T2188–T2192 — Outbound Agent target policy

## Purpose
Apply a conservative URL policy before an Agent or connector attempts an outbound HTTP request.

## Contract
- Only HTTPS URLs on exact, lowercase, allowlisted DNS hostnames are accepted.
- Embedded credentials, fragments, non-standard ports, IP literals, localhost names, malformed hosts, and duplicate/invalid allowlists fail closed.
- Host matching is exact; suffix and wildcard matching are not supported.

## Production boundary
This pure parser is not an SSRF-complete network boundary. The outbound client must validate every resolved address, reject private/loopback/link-local/reserved ranges for IPv4 and IPv6, pin or revalidate DNS across redirects, disable unsafe redirects, and enforce egress policy at connection time. This module performs no DNS lookup or network request.
