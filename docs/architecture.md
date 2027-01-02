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
- New writes populate `user_expenses.otherUserId`, `expenses.pairKey`, `searchText`, `dateMs`, and `indexState` in the same transaction. Optional fields support imports and quarantine. `publicExpense` and `publicShare` strip these internal fields from API responses. Historical expenses without `splitEqually` still derive the split from their two shares.
- Indexes support participant-scoped balances and pagination (`by_participants`, `by_pair_instant`, `by_pair_payer_instant`, `search_expenses`) and targeted currency/date lookups (`by_currency_and_date`).

## Backend Modules (Convex)

### Auth and User

- `user.persist`: Creates/updates the `users` record based on the authenticated WorkOS identity (token identifier and signed profile claims).
- `user.getCurrentUserForPersistence`: Returns the user or `null` to drive persistence.
- `user.getCurrentUserAuthenticated`: Throws if unauthenticated; used on protected pages.

### Connections and Invitations

- `connections.getConnectedUsers`: Lists all paired users for the current user, with computed total balance per connection.
- `connections.deleteConnection`: Verifies the selected pair's ledger and checks for extra shares before atomically deleting the connection, expenses and shares. Repair pending or inconsistent records first.
- `invitations.getInvitation`: Validates an invitation token and returns inviter info.
- `invitations.acceptInvitation`: Marks invitation as used and inserts `user_connections`.
- `invitations.deleteExpiredInvitations` (internal): Used by cron to expire old invites.

### Expenses and Balances

- `expenses.addExpense`:
  - The web form reuses a random `requestId` and timestamp when retrying unchanged input. `expense_requests` indexes receipts by user and request ID. The same transaction checks a digest of the submitted fields and stores the resulting expense ID. A replay returns the original unchanged expense, or fails if it was edited or deleted. Receipts retain IDs and the digest after deletion to prevent resurrection. Older clients without a request ID use the original create path.
  - For a fresh request, check the pair and payer index for the same UTC day, case-insensitive trimmed name, original amount and currency. A possible duplicate requires explicit confirmation. This is a warning, since separate purchases can have identical details.
  - Validates the connection includes the current user.
  - If `currency !== "USD"`, finds latest `exchange_rates` for that currency.
  - Converts to USD via `usd = originalTotal / rate` (rate is foreign units per USD).
  - Inserts an `expenses` row and two `user_expenses` rows (payer and non-payer), calculating `amountPaid`/`amountOwed` depending on `splitEqually`.
- `expenses.updateExpense`:
  - Edits and deletes compare the `expectedRevision` captured when opening the dialog with the expense revision. Missing values mean zero. Each edit increments it atomically; stale drafts must reopen before saving or deleting. Older tabs must reload to modify an expense that already has a nonzero revision.
  - Changing currency requires a new amount. An unchanged original amount and currency preserve the original conversion. Amount-only updates use the previous input currency. Writes preserve the explicit split choice even at zero.
  - Patches the `expenses` row and updates `user_expenses` amounts.
- `expenses.getSharedExpenses`: Older tabs and frontend rollback can request the full history. The endpoint uses the same pair indexes and validation as reconciliation. New clients use the summary and cursor queries.
- `expenses.getSharedSummary`: Returns the other participant, full balance and `ledgerVersion`. Summary, dashboard and MCP share `pairBalance`. With no pending shares, each initialized pair costs a constant number of reads; listing connections scales with connection count. Pending or quarantined pairs are unavailable. When indexing is complete but a repair invalidated the saved total, a verified pair scan supplies it until reconciliation. The dashboard opts into nullable balances via `allowUnavailable`; a ledger needing review suppresses the net total without hiding healthy pairs. Old clients fail closed. MCP represents unavailable balances with a null amount and `unavailable` direction.
- `ledger.markLedgerChanged`: Add, edit and delete update the connection's signed USD balance and revision in the same transaction as the expense and shares. The invitee sees the inverse. The accumulated floating-point correction preserves fractional cents; rounding happens at display. Backfill invalidates affected totals. Expenses and shares remain authoritative. Direct database edits bypass maintenance: pause access for imports, invalidate affected totals first, reindex and reconcile before reopening. Run the audit below after imports, repairs or changes to accounting logic. There is no nightly scan.
- `expenses.searchSharedExpenses`: Validates membership, derives a sorted participant key, and verifies both shares on every returned expense. The app requests 25 rows; the API accepts 1–50. Following [Convex manual pagination](https://docs.convex.dev/database/pagination#paginating-manually), the client passes `continueCursor` back as `paginationOpts.cursor` until `isDone`. Each later subscription ends after its first result. The feed accepts only matching ledger versions; loaded cards stay in memory while browsing.
- Browsing sorts by timestamp, then creation time (both newest first), with a separate payer index. Search uses Convex relevance order across names and categories with the same participant and payer constraints. The final word matches prefixes. Convex can match any term and does not provide Fuse-style typo tolerance. Search input is capped at 100 characters and uses the first 16 terms, up to 32 characters each. The text index has a 1,024-result scan limit; use ordinary date pagination for complete exports.

### Expense index rollout

**Rollback boundary for #55:** Keep the current Convex backend and use a frontend that sends `expectedRevision` for edits and deletes. A frontend older than #55 can still read the ledger, but cannot edit or delete an expense after its first revision. Reloading that older deployment will not restore those operations. If no compatible rollback exists, fix forward or redeploy the last working UI with the #55 revision handling retained. Never disable the stale-write check to accommodate an older client.

Production and shared preview completed the [#51 rollout](https://github.com/jcampuza/expenses-app/blob/7cab1ceb426a4e6b613919a12feb54b76dca31a4/docs/architecture.md#expense-index-rollout). For an older deployment that must stay available during backfill, use that pinned backend and procedure first, substituting the intended deployment in every command. [MCP staging](vercel-mcp.md#reproduce-a-deployment) has a separate gateway-first release. Vercel frontend rollback leaves Convex and its data in place.

For imports and repairs, verify the target, take a private backup and record counts and balances before writes. Use an authenticated CLI without a deploy key. Replace `<target>` and `<id>` below.

```sh
bunx convex run --deployment <target> expenseIndex:backfill '{"dryRun":true}'
bunx convex run --deployment <target> balances:reconcile '{"connectionId":"<id>","dryRun":true}'
```

1. The first command checks the next 50 pending expenses. Investigate invalid rows. Apply approved batches with `dryRun:false` until `more:false`. Repair quarantined source rows and pass `retryId` to rebuild an individual expense. Require zero pending and quarantined expenses.
2. Audit each affected connection with the second command. Investigate unexpected counts or `mismatch` against the backup. For `missing` totals or approved repairs, rerun with `dryRun:false`, then require `verified` on a fresh dry run. Check both participants' balances against the baseline, accounting for live writes. A full pair audit must fit the [transaction limits](https://docs.convex.dev/production/state/limits#transactions) of 32,000 documents and 16 MiB.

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
