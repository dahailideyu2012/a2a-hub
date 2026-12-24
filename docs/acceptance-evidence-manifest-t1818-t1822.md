# Acceptance evidence manifest (T1818–T1822)

This pure helper creates a canonical, sorted evidence manifest and SHA-256 digest. Acceptance is possible only when exactly one Python, Cloudflare JavaScript, and Safety Guard result each report success for the same exact head SHA and WorkBuddy independently reports accepted for that SHA with a comment reference. Failed, queued, in-progress, cancelled, or mismatched-SHA CI evidence yields BLOCKED.

The helper does not fetch GitHub data, authenticate comments, archive artifacts, or make a production release decision. Its caller must verify provenance and persist the manifest in an append-only evidence store.
