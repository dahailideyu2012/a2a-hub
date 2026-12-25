# T1943–T1947 — Exact-head evidence manifest

Adds a canonical JSON evidence manifest bound to one PR number, exact HEAD and base SHA, three successful exact-head CI checks, and one exact-head WorkBuddy ACCEPT verdict with a comment ID. The manifest is deterministically serialized and SHA-256 digested with WebCrypto; verification recomputes the digest and revalidates the evidence.

Boundary: digest integrity is not a digital signature, trusted timestamp, GitHub API query, or immutable archive. The caller must fetch authoritative CI/WorkBuddy evidence, persist manifests append-only, and protect the archive. This module does not make a PR accepted by itself.
