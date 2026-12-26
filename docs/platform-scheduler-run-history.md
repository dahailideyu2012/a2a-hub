# Platform scheduler run history

Each scheduler run records the coordinator generation and lane that owned it, start time, terminal outcome and bounded counters. A run can transition from running to completed/failed exactly once; finalized history cannot be rewritten or deleted. Aggregates are derived from persisted runs over a bounded time range, providing operational evidence across process restarts without relying on in-memory metrics. This store does not grant coordinator ownership or alter task leases.
