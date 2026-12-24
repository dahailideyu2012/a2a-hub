# Evidence archive integrity primitives (T1868–T1872)

Adds deterministic archive-manifest canonicalization and SHA-256 verification for supplied artifact bytes. It rejects traversal/absolute paths, duplicate entries, malformed digests, excessive file counts and aggregate size; manifest entries are sorted before hashing by a caller.

This does not download or extract GitHub artifacts, prove their provenance, verify recursive Git tree parity, or persist an evidence ledger. Callers must obtain artifacts from an authenticated source and separately verify repository identity, commit SHA and archive provenance.
