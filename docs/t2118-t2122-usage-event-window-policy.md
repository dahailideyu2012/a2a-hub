# T2118–T2122 — Usage event window policy

Adds a pure classifier for tenant-scoped usage event timestamps against a half-open billing window [window_start, window_end), with an explicit inclusive late-arrival grace interval and future-event rejection.

Boundary: it does not deduplicate event IDs, establish period completeness, aggregate usage, mutate balances, or create invoices. The caller must verify tenant ownership and event authenticity, atomically deduplicate, and persist the classification before billing.