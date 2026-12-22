# Agent egress security and tenant isolation (T1683–T1687)

## Outbound destination controls

Both HTTP JSON and A2A JSON-RPC adapters accept an optional exact-host allowlist. Configure Worker variable `AGENT_EGRESS_ALLOWED_HOSTS` as a comma-separated list of lowercase DNS hostnames, for example `agent-a.example.com,agent-b.example.com`. When configured, any other host is rejected before fetch. HTTPS is mandatory; credentials in URLs, fragments, IP-literal hosts, localhost/private-use suffixes, and redirects are rejected.

The allowlist is an additional egress boundary, not a substitute for infrastructure-level egress policy. DNS resolution and rebinding must also be constrained by the deployment's outbound network controls; application URL parsing alone cannot pin DNS answers.

## Tenant ownership

Task execution selects the target Agent using both `tenant_id` and Agent ID. The runtime additionally verifies the returned Agent row's tenant matches the task tenant before dispatch. All task and lease writes remain fenced by tenant ID, task ID, and execution lease token.

## Acceptance

- Exact-host allowlist rejects a non-member host before invoking fetch.
- Public HTTPS endpoint remains usable when included in the allowlist.
- A mismatched Agent tenant fails closed without adapter execution.
- Existing redirect, malformed endpoint, and private-address protections remain active.
