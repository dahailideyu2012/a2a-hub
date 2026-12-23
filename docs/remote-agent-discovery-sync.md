# Remote Agent Card registry sync

POST /v1/agents/:agentId/discovery-sync refreshes a registered agent's public A2A Agent Card. It requires agents:write, is tenant-scoped, rejects redirects and non-public HTTP URL shapes, bounds responses to 64 KiB, validates card identity/version/skills and updates only the matching non-disabled row.

This outbound-fetch boundary is not a complete SSRF solution: hostname validation cannot prove the final DNS address is public in every resolver environment. Production rollout additionally requires enforced network egress policy and DNS rebinding protection. It does not claim global discovery is complete.
