# T2058–T2062 — Message ordering guard

Adds a stateless sequence policy for ordered message streams. It accepts only the exact next sequence, classifies replay/stale values, and reports bounded or excessive gaps without accepting out-of-order messages.

Boundary: this module does not persist stream offsets, deduplicate durable message IDs, buffer gaps, or deliver messages. Callers must perform tenant-scoped atomic sequence updates and durable deduplication before acknowledging delivery.
