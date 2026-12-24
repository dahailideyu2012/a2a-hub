# Agent capability delta contract (T1798–T1802)

This standalone pure function applies a versioned capability delta to a previously validated snapshot. It requires an exact base revision, rejects stale or divergent deltas without mutation, bounds payload size, rejects duplicate/overlapping operations, applies explicit removals, and returns a deterministically sorted snapshot.

The module does not fetch Agent Cards, authenticate remote senders, persist revisions, or connect to the tenant registry. Those integrations remain separate work and must not be inferred from this primitive.
