# T2028–T2032 — Generation-fenced task claim eligibility

Adds a pure claim-eligibility evaluator for a tenant-bound worker and ready task.

- Enforces exact tenant ownership, enabled worker state, ready status and available-at boundary.
- Requires every supplied dependency to belong to the same tenant and be completed.
- Enforces attempt budgets and monotonic claim-generation planning.
- An unexpired lease blocks a claim; an expired lease is eligible only when its generation matches the task generation.

Boundary: no lease acquisition, token issuance, row update, Worker alarm or task dispatch is implemented. The caller must use an atomic conditional write and verify the affected-row count; generation fencing must be enforced by persistence. No database persistence is implemented here.
