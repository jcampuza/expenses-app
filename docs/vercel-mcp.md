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
3. List tools. All authorized clients have `get_balance`. Call it with `{}` or
   `{"person":"Robin"}`. The seeded account owes Robin $29.11. Looking up
   Taylor should fail; only Robin shares an expense with Taylor. An unknown
   WorkOS account receives no data and no automatic account creation.
4. In ChatGPT, use Settings → Plugins → ExpenseMate Staging → Refresh tools,
   then start a fresh chat. Call `search_expenses` with
   `{"person":"Robin","search":"dinner","payer":"theirs"}`. Expect the
   synthetic $58.21 dinner and a $29.11 share. `mine` returns no match;
   Taylor must be inaccessible. Omit search for newest first. Pass `next`
   unchanged with the same filters to continue; restart after a ledger change.
   Use `get_balance` for totals because individual shares round for display.
5. Refresh and retest. Revoking the refresh token stops renewal but does
   not invalidate a live access token. To end a grant immediately, remove
   the user's Connect authorization. For a disposable test client, deleting
   that registration in WorkOS staging revokes its grants for all users.
   Confirm the previous token gets HTTP 401.

## Authorization

`shared/mcp.ts` defines the resource indicators and the first-party
exchange client. Vercel verifies the WorkOS user access token and exchanges
it on every authenticated request using the gateway's `MCP_EXCHANGE_SECRET`.
The Convex HTTP action requires a different audience and exactly one actor:
the gateway. It passes verified identity claims to internal queries.
The query resolves the existing WorkOS account and uses the same
`connectionBalances` function as the dashboard. The website's JWT provider
does not accept Connect tokens.

WorkOS default scopes apply to **all** dynamic clients in the staging
environment. Keep the only application scope read-only. Do not add write
permissions without independent, per-grant authorization.

The staging API uses GET for balances and POST for read-only expense
search on the same resource. Search additionally requires the verified
ChatGPT client ID (`chatGPTClient` in `shared/mcp.ts`) and a separate
administrator grant for one synthetic account. Set `MCP_SEARCH_SUBJECT`
only on `hearty-emu-857` to the test user's WorkOS subject. Remove it to
disable search without affecting balance access. Never accept caller-supplied
identity, connection IDs or arbitrary pagination options. The search query
matches exactly one connected name, then reuses the website's indexed query.
This staging grant is specific to the user and client and persists across
reconnections. Production will need explicit per-grant consent and revocation.

## Creating a synthetic USD expense

Register `createApi` alongside the balance resource in WorkOS staging,
leaving the gateway default and default scopes unchanged. The gateway
exchanges for this separate audience on preview and add. Only the isolated
Convex deployment serves this route. Set `MCP_CREATE_SUBJECT` for the
synthetic user and `MCP_PREVIEW_SECRET` to an independent high-entropy
secret (at least 32 random bytes) there. Removing the subject disables
both operations. Rotate the secret to invalidate outstanding previews.

1. Ask ChatGPT to preview a named expense with a unique connected person,
   date, payer, USD amount and split. `preview_expense` checks for a
   possible duplicate and returns a signed preview without writing data.
2. Check the summary, then explicitly approve in a new reply. `add_expense`
   requires the same fields, `confirmed: true` and the ten-minute preview
   token. ChatGPT may also present its tool approval dialog. The server
   verifies the preview, client, user, session, connection and revision.
   It cannot independently verify who supplied the chat confirmation.
3. Check `search_expenses` before retrying an uncertain result. Retrying
   the same token reuses the request receipt. Changed or expired previews
   need fresh review. Matching purchases are blocked in ChatGPT.

The staging authorization persists across reconnects; the preview is
session-specific. Keep this restricted to synthetic data. A production
write feature needs independent user approval and revocable write grants.

## Reproduce a deployment

- Run `bun run check` and `bun run test`. Upgrade the gateway first: it
  accepts numeric balances from the old backend and null balances for
  unavailable ledgers from the new backend. The old gateway rejects nulls.
- Configure the gateway client secret as a sensitive variable on the
  dedicated staging Vercel project's production target. This target provides
  the stable staging hostname. Never set the secret on the web application.
- `bun scripts/stage-mcp.ts` prints a temporary directory containing the
  function, its dependencies and rewrites. Change into that directory before
  running `vercel link --project expensemate-mcp-staging` and `vercel deploy
  --prod`. Running from the repository root selects the web app build.
- Verify `/.well-known/oauth-protected-resource/mcp` and `get_balance` on the
  staging host. Remove the temporary directory afterward.
- Staging has completed the expense migration. For an older deployment
  predating the expense index, first use the #51 backend
  (`7cab1ce`) for the following migration so balances remain available.
  Then deploy the current backend after verifying the migration.
- Use `bunx convex deploy --env-file <private-file>` with a deploy key
  scoped to `dev/vercel-mcp`. Verify the target against `mcpTrialUrl` with
  `--dry-run` first. Follow the [expense migration](architecture.md#expense-index-rollout)
  on that **isolated deployment**, substituting its deployment name for the
  production target. Repeat the client checks and keep the compatible gateway.

Before production: retest ChatGPT on web and mobile, add rate limits,
implement user-facing grant revocation, and review production WorkOS scopes
and resource indicators. The existing `balances:read` permission covers
balances only. Require separate authorization before exposing individual
expenses or allowing writes.
