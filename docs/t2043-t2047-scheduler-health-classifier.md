# T2043–T2047 — Unified scheduler operational health classifier

Adds a deterministic classifier for scheduler queue, lease and dispatch outcome metrics.

- Uses configurable degraded and critical thresholds with strict validation.
- Computes failure rate in integer basis points using BigInt arithmetic.
- Applies critical precedence and emits stable metric signal names.
- Treats zero dispatches as a zero observed failure rate, not as missing telemetry.

Boundary: no metrics collection, D1 query, alert emission, worker autoscaling or scheduler behavior change is implemented. The caller must distinguish missing telemetry from an actual zero-valued sample before invoking the classifier. No persistence or production wiring is implemented here.
