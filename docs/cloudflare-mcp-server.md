# Stateless JSON-RPC HTTP Subset (MCP Tool Adapter)

This is not yet the MCP Streamable HTTP transport. It is a stateless, tenant-authenticated JSON-RPC endpoint for MCP initialization, ping, tool discovery, and tool invocation.

## Supported methods

- `initialize` — negotiate protocol version and advertise the tools capability.
- `notifications/initialized` and `notifications/cancelled` — accept notifications with HTTP 202.
- `ping`
- `tools/list`
- `tools/call`

Initial tools: `agents.discover`, `messages.send`, `tasks.submit`, and `usage.summary`. Each tool has a required API-key scope. The host Worker must authenticate the caller and inject the verified tenant identity; never trust tenant IDs from MCP tool arguments. Service functions are dependency-injected so the Worker can bind existing domain services without duplicating authorization logic.

This increment is a stateless JSON-RPC HTTP adapter. It does not implement MCP session persistence, resource subscriptions, prompts, OAuth discovery, or a public Internet listener. Validate exact MCP transport conformance and supported protocol versions against the target MCP SDK before advertising broad compatibility.

Run `cd cloudflare && npm test`.
