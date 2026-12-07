# JavaScript SDK

A dependency-free JavaScript client for the A2A Hub tenant API and the stateless MCP HTTP endpoint.

## Quick start

```js
import { A2AHubClient } from "./sdk/javascript/client.js";

const hub = new A2AHubClient({
  baseUrl: "https://api.example.com",
  apiKey: process.env.A2A_HUB_API_KEY,
});

const { items } = await hub.listAgents();
const submission = await hub.sendMessage({
  conversationId: "support-42",
  senderAgentId: "customer-agent",
  recipientAgentId: "support-agent",
  idempotencyKey: crypto.randomUUID(),
  payload: { text: "Please help with my order." },
});
```

## Supported methods

- Agents: `listAgents`, `discoverAgents`, `registerAgent`
- Messages: `sendMessage`, `listMessages`, `getMessage`, `cancelMessage`
- Tasks: `submitTask`, `listTasks`, `getTask`, `cancelTask`
- Usage: `getUsage`
- API keys: `listApiKeys`, `createApiKey`, `revokeApiKey`
- MCP: `initializeMcp`, `callMcp`

Message and task writes require caller-supplied idempotency keys. The SDK does not automatically retry requests: callers should retry only with the same idempotency key after network errors or 429/5xx responses. `A2AHubError` exposes `status`, `code`, `retryAfter` and `details` for application retry and error handling.

## MCP boundary

The MCP helper sends JSON-RPC over HTTP POST with `Accept: application/json, text/event-stream` and a supported `MCP-Protocol-Version`. The current server profile is stateless and does not provide server-initiated SSE messages, MCP session persistence or OAuth. The SDK does not claim those capabilities.

## Runtime and security

The SDK uses standard Fetch APIs and has no runtime dependencies. Use HTTPS for production. Keep API keys in a secret manager or server-side environment; never embed tenant API keys in public browser bundles. The client does not log credentials or retry writes automatically.

Run the SDK contract tests with `cd cloudflare && npm test`.
