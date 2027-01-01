# Read-only MCP trial

This branch uses `@convex-dev/mcp` 0.1.0 on the WorkOS preview deployment.
The HTTP routes require both `previewUrl` from `shared/workos.ts` and the
`MCP_CONSENT_URL` deployment variable. Use only staging data. Production and
the shared development deployment are excluded.

## Try the integration

1. In a browser with Vercel preview access, open the `workos-preview` branch
   and sign in with your staging account. The browser needs access to this
   preview for consent; the remote MCP client connects directly to Convex.
2. In an OAuth-capable Streamable HTTP client (for example MCP Inspector),
   add `https://blessed-cuttlefish-661.convex.site/mcp`. Use automatic
   registration and `balances:read`. No personal API keys are issued.
3. Check the account, client and redirect host on `/connect`. Only approve
   a request you started. This preview accepts HTTPS or local HTTP callbacks.
4. Ask “Who do I owe?” Then ask for a balance by exact full name. Compare
   with the dashboard. `get_balance` returns names, USD amounts and directions
   only. The client cannot select an acting user.
5. Disconnect in Settings → Connected Agents and verify a new call requires
   authorization. The app login and each agent grant have separate lifetimes.

`bunx vitest run convex/mcp.test.ts` exercises OAuth and tool calls in memory.
For a staging deployment, use a deploy key scoped to the WorkOS preview.
Set `MCP_CONSENT_URL` to the approved preview origin plus `/connect`.
To disable the trial, revoke test grants, unset the variable on that deployment,
redeploy, and check that OAuth discovery and `/mcp` are unavailable.

## Decision before expanding

Keep the dashboard and tools on `connectionBalances`. If moving to a Vercel
Function, use delegated authorization with a separate Convex audience and
resolve the caller in Convex. Never expose the internal user-ID parameter as
a public query argument.

Before any production release, test the intended hosted AI clients, add
per-user tool rate limits, and bound the dashboard scans. Before enabling
writes, implement explicit per-grant opt-in and retry protection. Version
0.1.0 grants every configured scope when a client omits scopes, and the
consent API only accepts or rejects the entire set. Adding a write scope to
this trial would invalidate its read-only consent language.
