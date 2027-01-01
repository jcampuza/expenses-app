## Expenses App – Architecture

### Overview

ExpenseMate is a Vite single-page app built with Solid 2.0 and a Convex backend. It lets authenticated users create “connections” (1:1 pairs), log shared expenses (optionally in foreign currencies), and see per-connection balances in USD. Authentication is handled by WorkOS. Currency conversion is performed using daily exchange rates stored in Convex.

### Tech Stack

- **Frontend**: Vite, Solid 2.0, `@solidjs/vite-plugin` (SPA start mode), `@solidjs/router` file routes, Tailwind CSS 4
- **Auth**: WorkOS through a production server session endpoint at `/api/auth` and AuthKit JS (`@workos-inc/authkit-js`) for approved non-production deployments, wrapped in `src/lib/workos.ts` and `src/lib/server-session.ts`. `shared/workos.ts` selects the flow from the Convex deployment URL.
- **Backend**: Convex (functions, database, crons)
- **Data fetching**: `ConvexClient` from `convex/browser` plus a thin Solid 2 adapter in `src/lib/convex.ts`
- **Language/Tooling**: TypeScript, ESLint, Prettier, Bun

### Session and rendering boundaries

`ConvexSessionProvider` owns one Convex client and component tree per WorkOS session ID. Token refreshes retain that tree. Logout or switching sessions closes the old client and disposes its snapshots and form state. Production and Vercel previews use sealed, rotating server session cookies. Preview uses the staging public client and a separate host-bound sealing key (see README). Local development uses AuthKit JS development mode with local storage and `/callback`. Query snapshot keys use Convex function names and serialized Convex values; a live `null` is authoritative.

Expense lists key rows by expense ID. The browser subscribes to one Convex page and a separate full balance. Search input is debounced; changing the connection, payer or search resets the page. Edit forms own their draft values so server updates cannot reset unsaved input. Dialogs use native `showModal()` for focus containment and background inertness.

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
- **user_connections**: `{ inviterUserId, inviteeUserId, acceptedAt }` indexes: `by_inviter_and_invitee`, `by_inviter`, `by_invitee`
- **invitations**: `{ token, inviterUserId, expirationTime, isUsed, createdAt }` index: `by_token`
- **expenses**: `{ name, date, category?, totalCost, currency, paidBy, originalCurrency?, originalTotalCost?, exchangeRate?, conversionDate? }`
- **user_expenses**: `{ userId, expenseId, amountPaid, amountOwed }` indexes: `by_user`, `by_expense`
- **exchange_rates**: `{ currency, rate, date }` indexes: `by_currency_and_date`, `by_date`

Notes:

- USD is the canonical currency for balances. If an expense is created in a foreign currency, the app looks up the most recent rate and stores both the original values and the converted USD values.
- Indexes are used to efficiently query by user, expense, or currency/date.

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
  - Allows changing core fields and re-runs conversion if currency changes.
  - Patches the `expenses` row and updates `user_expenses` amounts.
- `expenses.getMyExpenses`: Convenience query for the current user’s expenses.
- `expenses.getSharedExpenses`: Compatibility endpoint for existing clients during the search migration.
- `expenses.getSharedSummary`: Returns the other participant and the full balance. Once migrated, this and the dashboard sum the caller's shares for just that pair via `by_participants`, independently of pagination. Cost remains linear in the pair's history.
- `expenses.searchSharedExpenses`: Validates membership, derives a sorted participant key, and verifies both shares on every returned expense. The app requests 25 rows; the API accepts 1–50. Only the current page is subscribed. Pass `continueCursor` back as `paginationOpts.cursor` until `isDone`. Cursors are specific to the query; concurrent edits can change page boundaries.
- Browsing sorts by timestamp, then creation time (both newest first), with a separate payer index. Search uses Convex relevance order across names and categories with the same participant and payer constraints. The final word matches prefixes. Convex can match any term and does not provide Fuse-style typo tolerance. Search input is capped at 100 characters and uses the first 16 terms, up to 32 characters each. The text index has a 1,024-result scan limit; use ordinary date pagination for complete exports.

### Expense index rollout

Deploy the backend before switching the frontend. Existing clients can keep using the old query while the optional fields are populated. New inserts, edits and the internal backfill use `indexFields` inside their write transactions. Imports that bypass mutations must also populate these fields or run the backfill.

```sh
bunx convex run --deployment <target> expenseIndex:backfill '{"dryRun":true}'
bunx convex run --deployment <target> expenseIndex:backfill '{"dryRun":false}'
```

The dry run validates the next 50 expenses missing `indexState`. Repeat the write until `more` is false, recording `invalid` IDs from each batch. Each write atomically indexes both shares and the expense. Pending pairs show an indexing message and use the legacy balance calculation. Invalid dates, shares or payers quarantine the expense so other rows can progress. Repair the source data and run the mutation with `{"dryRun":false,"retryId":"<expense ID>"}` for each affected expense. Use the same targeted rebuild after importing records with stale derived fields.

Before publishing the frontend, verify a dry run returns `count: 0`, the `by_index_state` range for `quarantined` is empty, and counts and balances match the compatibility endpoint. Production requires this explicit migration before the normal Vercel cutover; preview deploys do not update Convex automatically.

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

- `shared/workos.ts` selects authentication by Convex deployment URL. The exact `productionUrl` uses server sessions through `/api/auth` with sealed cookies; approved non-production deployments use AuthKit JS with `devMode: true` and `/callback`.
- The WorkOS JWT template signs `email`, `name`, `given_name`, and `family_name`. Convex combines available name parts when Google omits `user.name`; account lookup uses the authenticated token identifier.
- Server-side Convex functions check `ctx.auth.getUserIdentity()`; helper `getMeDocument` fetches the corresponding `users` row and throws on missing identity. `convex/auth.config.ts` validates the WorkOS issuer and JWKS for the selected deployment.
- Invitations and expense mutations validate that the current user belongs to the referenced connection.

## Environment & Configuration

Set these environment variables (local and deployment):

- `VITE_CONVEX_URL` – Convex deployment URL.
- `WORKOS_APP_ORIGIN` – canonical origin, no trailing slash (server only).
- `WORKOS_CLIENT_ID` – WorkOS client ID (server only in production).
- `WORKOS_API_KEY` – WorkOS API key (server only).
- `WORKOS_COOKIE_PASSWORD` – sealed-session cookie password, at least 32 random bytes (server only).
- `FX_RATES_API_KEY` – API key for exchange rate provider.

Vercel Production requires all four `WORKOS_*` settings. Preview deployments use the isolated `https://blessed-cuttlefish-661.convex.cloud` staging backend and do not run Convex auto-deploy. Never use staging credentials in production or point production at the staging backend.

Build/Deploy:

- Frontend builds run through `vite.config.ts` (`solid({ start: true })`).
- The static build output in `dist/client` is hosted on Vercel, with `/api/auth` on the same origin for production sessions.

## Scripts & Local Development

- `bun run dev` – Local dev runner (Vite + Convex via `scripts/dev.ts`).
- `bun run dev:web` / `bun run dev:convex` – Run individually.
- `bun run typecheck`, `bun run lint`, `bun run test` – Quality gates.

## Testing

- Category suggestion tests live in `src/lib/categories.test.ts`.
- Convex adapter tests live in `src/lib/convex.test.ts`; auth endpoint tests live in `src/lib/auth-endpoint.test.ts`. Run with `bun test`.

## Performance and Data Integrity Notes

- All read paths that filter by user, expense, or currency use Convex indexes where appropriate (`by_user`, `by_expense`, `by_currency_and_date`).
- For currency conversion, the canonical balance accounting is in USD; original currency data is preserved on the expense for display/auditing.

## Extending the System

- Add new currencies: extend the `SUPPORTED_CURRENCIES` array and re-deploy; rates will populate on next cron.
- Add new derived views: prefer computing from `user_expenses` so that you don’t need to traverse all expenses for a user.
- Multi-party expenses: convert the `user_connections` model to a group construct and write N `user_expenses` rows per expense.
