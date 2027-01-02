## Expenses App – Architecture

### Overview

ExpenseMate is a Vite single-page app built with Solid 2.0 and a Convex backend. It lets authenticated users create “connections” (1:1 pairs), log shared expenses (optionally in foreign currencies), and see per-connection balances in USD. Authentication is handled by WorkOS. Currency conversion is performed using daily exchange rates stored in Convex.

### Tech Stack

- **Frontend**: Vite, Solid 2.0, `@solidjs/vite-plugin` (SPA start mode), `@solidjs/router` file routes, Tailwind CSS 4
- **Auth**: WorkOS through the server session endpoint at `/api/auth` for production and Vercel previews, and AuthKit JS (`@workos-inc/authkit-js`) with `devMode` for local or other approved non-production deployments. `src/lib/auth.tsx` selects the flow; `shared/workos.ts` maps each allowed Convex deployment URL to its WorkOS client ID and issuer.
- **Backend**: Convex (functions, database, crons)
- **Data fetching**: `ConvexClient` from `convex/browser` plus a thin Solid 2 adapter in `src/lib/convex.ts`
- **Language/Tooling**: TypeScript, ESLint, Prettier, Bun

### Session and rendering boundaries

`ConvexSessionProvider` owns one Convex client and component tree per WorkOS session ID. Token refreshes retain that tree. Logout or switching sessions closes the old client and disposes its snapshots and form state. Production and Vercel previews use sealed, rotating server session cookies. Preview uses the staging public client with PKCE (no WorkOS API key) and a separate host-bound sealing key derived from `WORKOS_PREVIEW_COOKIE_PASSWORD` (see README). Local development uses AuthKit JS development mode with local storage and `/callback`. Query snapshot keys use Convex function names and serialized Convex values; a live `null` is authoritative.

Expense lists key rows by expense ID. The browser subscribes to the first Convex page and a separate full balance. An `IntersectionObserver` starts the next request about half a viewport before the list end (up to 600 px). A Load more button supports keyboard navigation and browsers without an observer. Failed appends preserve earlier cards and offer a retry. Changing the connection, payer, debounced search, ledger version or first cursor discards the appended pages and cancels outstanding requests. Edit forms own their draft values so server updates cannot reset unsaved input. Dialogs use native `showModal()` for focus containment and background inertness.

Run `bun run test:browser` after `bunx playwright install chromium` to check modal accessibility and draft preservation against fresh query snapshots. The isolated fixture uses a fake Convex client and needs no authentication credentials; it is not part of the production route tree. CI runs these tests as well as unit tests, lint, typecheck, and build.

### Backend linting and scale

Convex environment variables are declared in `convex/convex.config.ts` and read through the generated `env` export. Run `bunx convex codegen` after changing these declarations. WorkOS issuer and JWKS settings come from the deployment-specific client selection; the FX key remains optional at deployment and is checked when the exchange-rate action runs.

Type-aware Convex linting checks access control and flags new collection scans. Existing scans that produce complete financial balances or process all invitations have documented, local exceptions. Scaling them requires maintained balance aggregates and resumable invitation batches; replacing them with a truncated `take()` would change correctness. TypeScript remains on 5.9 because the installed typescript-eslint release does not support TypeScript 7.

### High-level Flow

1. User signs in with WorkOS. On protected routes, we persist/update the user in Convex.
2. Users create connections (via invitations) to pair with another user.
3. Within a connection, either user records an expense. If the expense currency is not USD, it is converted to USD using the latest stored exchange rate.
4. The app stores line items for each participant in `user_expenses`, enabling per-user balances and connection totals.
5. Background jobs refresh exchange rates daily and clean up expired invitations.

## Directory Structure

```
convex/                 # Convex backend: schema, functions, crons, auth
  auth.config.ts        # Convex auth provider config (WorkOS issuer + JWKS)
  crons.ts              # Daily jobs (exchange rates, invitation cleanup)
  exchangeRates.ts      # Fetch/store rates; queries for supported currencies
  expenses.ts           # Expense CRUD and conversion logic
  helpers.ts            # Common utility helpers (e.g., current user)
  invitations.ts        # Invitation create/accept/expire flows
  expenseIndex.ts       # Expense search/index fields, backfill, public projections
  queries.ts            # Shared query helpers (connections, balances)
  connections.ts        # Connected users list and connection details
  schema.ts             # Database tables and indexes

src/
  App.tsx               # Providers, router, error boundary, toaster
  Document.tsx          # HTML document shell for start-mode SPA
  routes/               # File routes (landing, invite, authenticated app)
  components/           # UI components (Header, Footer, UI primitives)
  hooks/                # Client hooks (toasts, scroll direction)
  lib/                  # Convex adapter, WorkOS wrapper/session, persist-user, utilities
```

## Data Model (Convex)

Defined in `convex/schema.ts`:

- **users**: `{ name, email?, tokenIdentifier }` index: `by_token_identifier`
- **user_connections**: `{ inviterUserId, inviteeUserId, acceptedAt, ledgerVersion?, inviterBalance?: { total, correction, count } }` indexes: `by_inviter_and_invitee`, `by_invitee`
- **invitations**: `{ token, inviterUserId, expirationTime, isUsed, createdAt }` indexes: `by_token`, `by_inviter_user_id`
- **expenses**: `{ name, date, category?, totalCost, currency, paidBy, splitEqually?, originalCurrency?, originalTotalCost?, exchangeRate?, conversionDate?, updatedAt? }` plus optional derived index fields `{ pairKey?, searchText?, dateMs?, indexState? }`, where `indexState` is `"ready"` or `"quarantined"`. Indexes: `by_index_state`, `by_pair_instant`, `by_pair_payer_instant`. Search index: `search_expenses` on `searchText` with filter fields `pairKey`, `paidBy`.
- **user_expenses**: `{ userId, otherUserId?, expenseId, amountPaid, amountOwed }` indexes: `by_participants`, `by_expense`
- **exchange_rates**: `{ currency, rate, date }` index: `by_currency_and_date`

Notes:

- USD is the canonical currency for balances. If an expense is created in a foreign currency, the app looks up the most recent rate and stores both the original values and the converted USD values.
- `pairKey` is the two participant user IDs sorted and joined with `:`. `dateMs` is `Date.parse(date)`. `searchText` joins the expense name and category. `indexState` is `undefined` while pending, `"ready"` after indexing, and `"quarantined"` when source data needs repair.
- `user_expenses.otherUserId`, `expenses.pairKey`, `searchText`, `dateMs`, and `indexState` are optional during the rollout; new writes populate them in the same transaction. `publicExpense` and `publicShare` strip these internal fields from API responses. `user_expenses` rows with `otherUserId` unset mark a pair as pending for the legacy balance path.
- Indexes support participant-scoped balances and pagination (`by_participants`, `by_pair_instant`, `by_pair_payer_instant`, `search_expenses`) and targeted currency/date lookups (`by_currency_and_date`).

## Backend Modules (Convex)

### Auth and User

- `user.persist`: Creates/updates the `users` record based on the authenticated WorkOS identity (token identifier and signed profile claims).
- `user.getCurrentUserForPersistence`: Returns the user or `null` to drive persistence.
- `user.getCurrentUserAuthenticated`: Throws if unauthenticated; used on protected pages.

### Connections and Invitations

- `connections.getConnectedUsers`: Lists all paired users for the current user, with computed total balance per connection.
- `connections.getConnectionById`: Returns connection details.
- `invitations.getInvitation`: Validates an invitation token and returns inviter info.
- `invitations.acceptInvitation`: Marks invitation as used and inserts `user_connections`.
- `invitations.deleteExpiredInvitations` (internal): Used by cron to expire old invites.

### Expenses and Balances

- `expenses.addExpense`:
  - Validates the connection includes the current user.
  - If `currency !== "USD"`, finds latest `exchange_rates` for that currency.
  - Converts to USD via `usd = originalTotal / rate` (rate is foreign units per USD).
  - Inserts an `expenses` row and two `user_expenses` rows (payer and non-payer), calculating `amountPaid`/`amountOwed` depending on `splitEqually`.
- `expenses.updateExpense`:
  - Changing currency requires a new amount. An unchanged original amount and currency preserve the original conversion. Amount-only updates use the previous input currency. Writes preserve the explicit split choice even at zero.
  - Patches the `expenses` row and updates `user_expenses` amounts.
- `expenses.getMyExpenses`: Convenience query for the current user’s expenses.
- `expenses.getSharedExpenses`: Compatibility endpoint for existing clients during the search migration.
- `expenses.getSharedSummary`: Returns the other participant, full balance and `ledgerVersion`. Summary, dashboard and MCP share `pairBalance`. With no pending shares, each initialized pair costs a constant number of reads; listing connections scales with connection count. During migration, pending shares require extra checks and missing totals trigger a verified scan. The dashboard opts into nullable balances via `allowUnavailable`; a ledger needing review suppresses the net total without hiding healthy pairs. Old clients fail closed. MCP represents unavailable balances with a null amount and `unavailable` direction.
- `ledger.markLedgerChanged`: Add, edit and delete update the connection's signed USD balance and revision in the same transaction as the expense and shares. The invitee sees the inverse. The accumulated floating-point correction preserves fractional cents; rounding happens at display. Backfill invalidates affected totals. Expenses and shares remain authoritative. Direct database edits bypass maintenance: pause access for imports, invalidate affected totals first, reindex and reconcile before reopening. Run the audit below after imports, repairs or changes to accounting logic. There is no nightly scan.
- `expenses.searchSharedExpenses`: Validates membership, derives a sorted participant key, and verifies both shares on every returned expense. The app requests 25 rows; the API accepts 1–50. Following [Convex manual pagination](https://docs.convex.dev/database/pagination#paginating-manually), the client passes `continueCursor` back as `paginationOpts.cursor` until `isDone`. Each later subscription ends after its first result. The feed accepts only matching ledger versions; loaded cards stay in memory while browsing.
- Browsing sorts by timestamp, then creation time (both newest first), with a separate payer index. Search uses Convex relevance order across names and categories with the same participant and payer constraints. The final word matches prefixes. Convex can match any term and does not provide Fuse-style typo tolerance. Search input is capped at 100 characters and uses the first 16 terms, up to 32 characters each. The text index has a 1,024-result scan limit; use ordinary date pagination for complete exports.

### Expense index rollout

The rollout is additive and backwards compatible: keep `expenses.getSharedExpenses`, the optional fields, and the legacy balance path until the migration and all clients are complete. New inserts, edits, and the internal backfill write the derived fields atomically; imports that bypass mutations must populate them or run the backfill. Pending pairs show an indexing message and use the legacy calculation.

First deploy the backend to the shared preview with a preview-only key and verify the target `blessed-cuttlefish-661`. Run the migration and checks below against that deployment, substituting its name in every command. Vercel previews skip the backend deploy. The new UI requires the new backend (`allowUnavailable`, summary and search). The separate [MCP staging deployment](vercel-mcp.md#reproduce-a-deployment) has its own gateway-first sequence.

Production runbook:

1. **Pin and check the commit.** From a clean checkout of the exact commit SHA (`bun install --frozen-lockfile`), run `bun run check`, `bun run test`, and `bunx playwright test`. Keep other production releases paused during this rollout.
2. **Verify the target and back up first.** With a Production-scoped `CONVEX_DEPLOY_KEY`, run `bunx convex deploy --dry-run` and verify the printed target is `https://dutiful-elk-562.convex.cloud`. Stop on any mismatch. In a separate authenticated CLI session without a deploy key run `bunx convex export --deployment dutiful-elk-562 --path <private-path.zip>` (add `--include-file-storage` if needed). Verify the archive and keep it private. Capture baseline expense and share counts and both participants' balances. Record the current Vercel production deployment for rollback.
3. **Deploy the backend only** with the verified production key:
   ```sh
   bunx convex deploy --message "expense index backend <sha>"
   ```
   Do not pass `--cmd`: this pushes only Convex functions, indexes, and schema. Do not use a Vercel production deployment for this step because it also publishes the frontend.
   Use the separate authenticated CLI session without a deploy key for the remaining commands.
4. **Dry run.** The dry run checks the next 50 expenses missing `indexState` and writes nothing; it returns `{ count, more, invalid }`:
   ```sh
   bunx convex run --deployment dutiful-elk-562 expenseIndex:backfill '{"dryRun":true}'
   ```
5. **Backfill.** Repeat until `more` is false, recording `invalid` IDs from each batch:
   ```sh
   bunx convex run --deployment dutiful-elk-562 expenseIndex:backfill '{"dryRun":false}'
   ```
   Each batch atomically sets `otherUserId` on both shares and `pairKey`, `searchText`, `dateMs`, and `indexState: "ready"` on the expense. Invalid dates, shares, or payers are quarantined so other rows progress; repair the source data and retry each ID with `{"dryRun":false,"retryId":"<expense ID>"}`. The same targeted rebuild repairs stale derived fields after an import.
6. **Initialize and verify balances before merge.** Confirm the final index dry run returns `count: 0`, `more: false`, and `invalid: []` and the `by_index_state` range for `quarantined` is empty. Run the following audit for each connection ID in `user_connections`:
   ```sh
   bunx convex run --deployment dutiful-elk-562 balances:reconcile '{"connectionId":"<id>","dryRun":true}'
   ```
   Expect `missing` during initialization or `verified` for an existing total. Stop on an unexpected count, `mismatch`, or validation error. Investigate against the baseline and the legacy ledger before repairing. For missing totals or approved repairs, repeat with `"dryRun":false`, then dry-run again and require `verified`. Each transaction validates a single pair's expenses and both sets of shares. This audit is intended for histories that fit the [transaction limits](https://docs.convex.dev/production/state/limits#transactions); introduce a revision-checked batched audit before a pair approaches 32,000 scanned documents or 16 MiB. Confirm both participants' totals match `expenses.getSharedExpenses` and the baseline, accounting for concurrent writes. Only then merge the frontend cutover. The normal Vercel production build re-runs the production Convex deploy and publishes the frontend; preview deployments do not update Convex automatically and use the staging backend.
7. **Rollback and abort recovery.** Vercel Instant Rollback restores the previous web deployment and leaves Convex functions, schema and data in place. Retain the compatible backend and resume interrupted batches from the pinned commit. Legacy dashboards cannot represent a missing balance: one invalid ledger can make the whole dashboard unavailable to its participants. On any invalid row, pause release and repair and retry immediately, including during an abort. Verify both clients before resuming. Rebuilding the old backend can fail schema validation once derived fields exist. If a destructive data restore is unavoidable, take a fresh backup first and reconcile intervening writes; restore into the compatible backend and rerun verification and backfill.

### Exchange Rates

- `exchangeRates.fetchAndStoreExchangeRates` (internal action): Calls a 3rd-party API to fetch latest rates (base USD) for a supported set of currencies and stores them in `exchange_rates`.
- `exchangeRates.storeExchangeRates` (internal mutation): Upserts the daily batch.
- `exchangeRates.getLatestExchangeRate`: Returns `{ currency, rate, date }` for the requested currency (or `1` for USD).
- Supported currencies are defined in `exchangeRates.ts` (e.g., EUR, GBP, JPY, MXN, CAD, CNY).

### Background Jobs (Crons)

Defined in `convex/crons.ts`:

- Daily 06:00 UTC: `invitations.deleteExpiredInvitations`
- Daily 06:00 UTC: `exchangeRates.fetchAndStoreExchangeRates`

## Frontend Architecture

### Routing and Layouts

- File routes live under `src/routes` and are served through `virtual:file-routes` + `@solidjs/router`.
- `/` and `/invite/:token` are public. Authenticated pages nest under the pathless `(app)` layout.
- Authenticated rendering waits on WorkOS + Convex JWT auth, then the persist-user gate in `src/lib/persist-user.tsx`.

### Providers and Data Fetching

- `src/App.tsx` wires up:
  - AuthProvider (WorkOS server session or AuthKit JS)
  - ConvexProvider (`ConvexClient`)
  - ConvexAuth (`setAuth` with the signed WorkOS JWT template)
  - PersistGate (ensure a Convex user row exists)
- Queries use `createQuery` (live `onUpdate` subscriptions) and render with `<Loading>` / `<Errored>` / `isPending`.
- Mutations use `createMutation` plus `createPendingFn` for button pending/error/toast state.

### Key Screens

- Dashboard (`src/routes/(app)/dashboard`): Lists connected users and their `totalBalance` via `connections.getConnectedUsers`.
- Connection detail (`src/routes/(app)/dashboard/connection/[connectionId].tsx`): Shows shared expenses, search, and an Add Expense flow which calls `expenses.addExpense`.
- Settings (`src/routes/(app)/settings.tsx`): Invitation generation, management, expiration; list of connections.

## Authentication & Authorization

- `src/lib/auth.tsx` uses server sessions through `/api/auth` for the exact production Convex URL and for Vercel previews (`import.meta.env.VERCEL_PREVIEW`). Local or other approved non-production deployments use AuthKit JS with `devMode: true` and `/callback`. `shared/workos.ts` maps allowed Convex deployment URLs to their WorkOS client ID and issuer.
- Production `/api/auth` requires `WORKOS_APP_ORIGIN`, `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, and `WORKOS_COOKIE_PASSWORD` (at least 32 characters) and seals host-only session cookies. Preview `/api/auth` uses the staging public client with PKCE, no API key, and a per-origin sealing key derived from `WORKOS_PREVIEW_COOKIE_PASSWORD`; it accepts only the current `VERCEL_URL` or `VERCEL_BRANCH_URL` on an `expenses-*-jcampuzas-projects.vercel.app` host. Setting `WORKOS_API_KEY` in Preview disables the endpoint.
- The WorkOS JWT template signs `email`, `name`, `given_name`, and `family_name`. Convex combines available name parts when Google omits `user.name`; account lookup uses the authenticated token identifier.
- Server-side Convex functions check `ctx.auth.getUserIdentity()`; helper `getMeDocument` fetches the corresponding `users` row and throws on missing identity. `convex/auth.config.ts` validates the WorkOS issuer and JWKS selected from the deployment URL.
- Invitations and expense mutations validate that the current user belongs to the referenced connection.

## Environment & Configuration

Set these environment variables (local and deployment):

- `VITE_CONVEX_URL` – Convex deployment URL.
- `WORKOS_APP_ORIGIN` – canonical origin, no trailing slash (server only).
- `WORKOS_CLIENT_ID` – WorkOS client ID (server only in production).
- `WORKOS_API_KEY` – WorkOS API key (server only).
- `WORKOS_COOKIE_PASSWORD` – sealed-session cookie password, at least 32 random bytes (server only).
- `WORKOS_PREVIEW_COOKIE_PASSWORD` – Vercel Preview sealing secret, at least 32 random bytes, independent of production (server only).
- `FX_RATES_API_KEY` – API key for exchange rate provider.

Vercel Production requires `WORKOS_APP_ORIGIN`, `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, and `WORKOS_COOKIE_PASSWORD`. Preview deployments set only `WORKOS_PREVIEW_COOKIE_PASSWORD` (plus Vercel system URL variables), must not have `WORKOS_API_KEY` or production `WORKOS_*` values, use the isolated `https://blessed-cuttlefish-661.convex.cloud` staging backend, and do not run Convex auto-deploy. Never use staging credentials in production or point production at the staging backend.

Build/Deploy:

- Frontend builds run through `vite.config.ts` (`solid({ start: true })`).
- The static build output in `dist/client` is hosted on Vercel, with `/api/auth` on the same origin for production and preview server sessions.

## Scripts & Local Development

- `bun run dev` – Local dev runner (Vite + Convex via `scripts/dev.ts`).
- `bun run dev:web` / `bun run dev:convex` – Run individually.
- `bun run typecheck`, `bun run lint`, `bun run test` – Quality gates.

## Testing

- Category suggestion tests live in `src/lib/categories.test.ts`.
- Convex adapter tests live in `src/lib/convex.test.ts`; auth endpoint tests live in `src/lib/auth-endpoint.test.ts`. Run with `bun test`.

## Performance and Data Integrity Notes

- Read paths use Convex indexes for participant pairs, expenses, search, and currency/date lookups (`by_participants`, `by_pair_instant`, `by_pair_payer_instant`, `search_expenses`, `by_expense`, `by_currency_and_date`).
- For currency conversion, the canonical balance accounting is in USD; original currency data is preserved on the expense for display/auditing.

## Extending the System

- Add new currencies: extend the `SUPPORTED_CURRENCIES` array and re-deploy; rates will populate on next cron.
- Add new derived views: prefer computing from `user_expenses` so that you don’t need to traverse all expenses for a user.
- Multi-party expenses: convert the `user_connections` model to a group construct and write N `user_expenses` rows per expense.
