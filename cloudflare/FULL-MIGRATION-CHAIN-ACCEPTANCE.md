# Full Cloudflare migration-chain acceptance (T1675–T1677)

This suite applies every checked-in Cloudflare D1 migration, in lexical order, to a clean SQLite database with foreign-key enforcement enabled. It then checks SQLite integrity, foreign-key integrity, the required commercial/A2A/scheduler tables, the five supported scheduler lanes, and lease-fencing columns.

This is a clean-install contract, not a migration replay test: existing migration files contain ALTER TABLE operations and are expected to be applied exactly once by the migration runner.

Validation: `pytest -q tests/test_cloudflare_full_migration_chain.py`.
