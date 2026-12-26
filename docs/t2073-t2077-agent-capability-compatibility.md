# T2073–T2077 — Agent capability compatibility

Adds a deterministic compatibility evaluator for required/optional remote capabilities and minimum semantic versions. Missing optional capabilities are reported without blocking compatibility; required capability or version failures fail closed.

Boundary: this is a pure policy function. It does not discover Agents, authenticate remote identities, fetch registry data, negotiate sessions, or persist capability snapshots. Callers must bind the result to a verified tenant/Agent identity and authoritative registry revision.
