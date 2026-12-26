# T2053–T2057 — Task deadline execution budget

Adds a deterministic execution-budget evaluator that applies the earlier of the task deadline and maximum runtime, subtracts a safety margin, and rejects expired or malformed task timing.

Boundary: this module does not schedule, start, interrupt, retry, or persist tasks. The worker must enforce the returned budget with a real cancellation mechanism and re-check authoritative task/lease state before execution.
