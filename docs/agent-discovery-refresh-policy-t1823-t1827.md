# Agent discovery refresh policy (T1823–T1827)

Adds a deterministic cache-refresh decision for remote Agent Cards. It supports bounded freshness TTLs, conditional revalidation using an existing ETag, forced refresh, bounded retry backoff and stale-if-error only within a fixed stale window.

This is a policy primitive only. It does not perform HTTP requests, resolve DNS, authenticate remote cards, persist registry state or merge capability revisions. Callers must apply the returned decision and independently enforce outbound-request security.
