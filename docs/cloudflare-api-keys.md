# Tenant API keys

API keys use the `a2a_live_` prefix and 256 bits of cryptographic randomness. Only the SHA-256 digest, a short display prefix, scopes, and lifecycle metadata are stored in D1. The raw secret is returned only by `issueApiKey` and must be displayed once by the calling control plane.

## Scope model

Scopes are explicit strings such as `agents:read`, `agents:write`, `messages:send`, and `tasks:read`. A key may use `*` for an all-scope service identity; user-facing products should avoid wildcard keys. Tenant suspension, key revocation, expiry, malformed scope JSON, and insufficient scopes all fail closed.

## Usage

```js
const issued = await issueApiKey(env.A2A_HUB_DB, {
  tenantId, label: "CI", scopes: ["agents:read", "messages:send"]
});
// Show issued.key once; never log it.
const auth = await authenticateRequest(request, env.A2A_HUB_DB, ["messages:send"]);
if (!auth.ok) return auth.response;
const { tenantId, keyId } = auth.identity;
```

`last_used_at` is updated only after a successful scope check. The implementation does not log tokens or include them in error bodies.
