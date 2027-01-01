# ExpenseMate MCP staging prototype

The dedicated `expensemate-mcp-staging` Vercel project serves
`https://expensemate-mcp-staging.vercel.app/mcp`. It has no Git auto-deploy.
The regular app's preview and production builds do not publish the MCP handler.
The `dev/vercel-mcp` Convex deployment uses synthetic expenses and the staging
WorkOS identity of the test account. It is separate from the Convex MCP trial.

## Try it

1. Use an OAuth-capable Streamable HTTP client. Add the URL above without
   credentials, use automatic registration, and request `balances:read` and
   `offline_access`. Use a server-side client: browser requests with a foreign
   Origin are rejected.
2. Check the WorkOS consent page, requested access, client and callback.
   Only approve a client you started. Staging allows DCR and CIMD. The
   official TypeScript client was tested with DCR and a loopback callback.
3. List tools. Only `get_balance` should appear. Call it with `{}` or
   `{"person":"Robin"}`. The seeded account owes Robin $29.11. Looking up
   Taylor should fail; only Robin shares an expense with Taylor. An unknown
   WorkOS account receives no data and no automatic account creation.
4. Refresh and retest. Revoking the refresh token stops renewal but does
   not invalidate a live access token. To end a grant immediately, remove
   the user's Connect authorization. For a disposable test client, deleting
   that registration in WorkOS staging revokes its grants for all users.
   Confirm the previous token gets HTTP 401.

## Authorization

`shared/mcp.ts` defines both resource indicators and the first-party
exchange client. Vercel verifies the WorkOS user access token and exchanges
it on every authenticated request using the gateway's `MCP_EXCHANGE_SECRET`.
The Convex HTTP action requires a different audience and exactly one actor:
the gateway. It passes only the verified subject to the internal query.
The query resolves the existing WorkOS account and uses the same
`connectionBalances` function as the dashboard. The website's JWT provider
does not accept Connect tokens.

WorkOS default scopes apply to **all** dynamic clients in the staging
environment. Keep the only application scope read-only. Do not add write
permissions without independent, per-grant authorization.

## Reproduce a deployment

- Run `bun run check` and `bun run test`. To deploy the backend, use
  `bunx convex deploy --env-file <private-file>` with a deploy key scoped
  to `dev/vercel-mcp`. Verify the target against `mcpTrialUrl`.
- Configure the gateway client secret as a sensitive variable on the
  dedicated staging Vercel project's production target. This target provides
  the stable staging hostname. Never set the secret on the web application.
- `bun scripts/stage-mcp.ts` prints a temporary directory containing the
  function, its dependencies and rewrites. Change into that directory before
  running `vercel link --project expensemate-mcp-staging` and `vercel deploy
  --prod`. Running from the repository root selects the web app build.
- Verify `/.well-known/oauth-protected-resource/mcp` on the staging host,
  then repeat the client checks. Remove the temporary directory afterward.

Before production: test the intended ChatGPT/Claude clients and device flows,
add rate limits, bound the balance scans, implement user-facing grant
revocation, and review production WorkOS scopes and resource indicators.
