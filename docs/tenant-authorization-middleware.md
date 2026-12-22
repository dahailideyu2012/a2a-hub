# Tenant authorization middleware

The middleware validates authenticated tenant identity, rejects a conflicting x-a2a-tenant-id override before evaluating scopes, supports exact resource:verb scopes and resource-local wildcards, and records append-only authorization decisions. The migration prevents update/delete of audit evidence.

Existing endpoint handlers remain responsible for their specific scopes and tenant-qualified repository queries. This middleware is an additional boundary, not a substitute for row-level tenant predicates. Wire it only after authentication and before route dispatch; do not trust tenant IDs from request bodies.
