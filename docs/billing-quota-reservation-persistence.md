# Billing quota reservation persistence

The period bucket, reservation and usage ledger are tenant-scoped. reserveBillingQuota uses a D1 batch to create the bucket if absent, insert a request-keyed reservation only when remaining quota is sufficient, then increment reserved units only if the reservation insert changed one row. Duplicate request keys never reserve twice; changed unit/period values are conflicts. settleBillingQuotaReservation consumes or releases a reservation and, for consumption, appends immutable usage evidence in the same batch. The ledger blocks UPDATE and DELETE at the database layer.

Periods are UTC half-open intervals [periodStart, periodEnd). Included units must be sourced from the authoritative entitlement/subscription layer; this module does not contact payment providers or mutate existing subscription records. SQLite tests enable foreign keys and exercise quota exhaustion and append-only evidence.
