# Acceptance evidence freshness policy (T1843–T1847)

Adds a pure classifier for acceptance-evidence freshness. It requires exactly one successful Python, Cloudflare JavaScript and Safety Guard result, all bound to the same exact head and base SHAs, within a bounded age window. WorkBuddy must independently return ACCEPT for the same head and base with a comment reference and a fresh observation timestamp.

This classifier does not query GitHub, authenticate comment authors, verify workflow provenance, archive artifacts or persist evidence. Callers must independently authenticate every source and use append-only storage; this result alone is not a release authorization.
