# A2A JSON-RPC v0.3 response handling

The a2a-jsonrpc-v0.3 task adapter accepts only JSON-RPC 2.0 responses whose request ID matches the local task ID and whose envelope contains exactly one of result or error.

A successful result must be a Task or an Agent Message:
- A Task must have a non-empty id and a recognized v0.3 task state.
- An Agent Message must have role agent, a non-empty messageId, and a parts array.
- Wrapper objects such as { task: ... } or { message: ... } are not accepted as protocol results; the A2A result itself must be the object.

Task state handling:
- completed: persist the remote Task as the completed result.
- submitted / working: retry using the same local message ID. Delivery is at-least-once; remote Agent deduplication remains required.
- failed / canceled / rejected: permanent remote failure.
- input-required / auth-required: do not automatically replay. Interactive input and per-Agent credential injection are not implemented, so these states fail closed rather than consuming the retry budget.
- Unknown states and malformed Task/Message shapes are rejected.

A JSON-RPC error response must contain an integer code and non-empty message. Such protocol-level errors are treated as permanent; transient transport and HTTP failures retain their existing retry classification.

All response bodies remain bounded to 96 KiB and oversized streams are canceled. This does not establish live interoperability with an external A2A Agent or Cloudflare staging behavior; those remain NOT VERIFIED until isolated evidence exists.
