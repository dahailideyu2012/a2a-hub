# Remote A2A redirect security (T1703–T1707)

Remote Agent Card discovery and task execution must not follow HTTP redirects. A configured remote endpoint is an explicit trust boundary; automatically following a response-provided Location can silently move discovery or task payloads to a different host, including an unintended internal destination.

The adapter now creates HTTPX clients with `follow_redirects=False` for Agent Card discovery and remote task execution. It rejects 3xx responses before parsing a body or issuing a fallback request. The alternate `/.well-known/agent-card.json` discovery path is attempted only when the primary Agent Card endpoint returns 404, not for redirects or arbitrary server errors. Agent Card payloads must be JSON objects.

This control intentionally does not prohibit private or plain-HTTP endpoints: self-hosted A2A deployments may use private network addresses. Operators remain responsible for restricting configured endpoints and outbound network access. Redirect rejection is not DNS pinning or a complete SSRF defense.

Validation:

- `pytest -q tests/test_remote_a2a_redirect_security.py tests/test_remote_a2a_polling.py`
- Verify discovery redirect rejection, no alternate-path fallback after 3xx, execution redirect rejection, and exact request URL.
- Require exact-head Python CI 8/8, Cloudflare JavaScript CI 1/1, PR Safety Guard 1/1, fresh archive/tree/byte parity, and independent WorkBuddy read-only ACCEPT.

Keep this PR Draft/open/unmerged. No main changes, production deployment, secrets, or live remote Agent calls.
