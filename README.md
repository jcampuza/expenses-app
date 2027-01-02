# ExpenseMate

ExpenseMate is a Vite + Solid 2.0 single-page app that uses WorkOS for authentication and Convex for backend data and realtime updates.

## Requirements

- Bun (CI uses 1.4.5)
- Node.js 24 for Oxlint and Vite
- A WorkOS application
- A Convex deployment
- A Vercel account for hosting

## Commands

```bash
bun install
bun run dev          # web + convex together
bun run dev:web      # Vite app only
bun run dev:convex   # Convex functions only
bun run lint
bun run typecheck
bun run check        # lint + typecheck + format check
bun run format:check
bun run format:write
bun run test
bun run build
bun run build:staging
bun run start
```

## Environment Variables

Copy `.env.example` to `.env.local` for local development and provide the required values.

### Frontend build-time variables

These values are embedded into the Vite build and must be present anywhere you run `bun run build`, including in Vercel project environment variables.

```bash
VITE_CONVEX_URL=
```

### Server variables

These are server-only and must never use a `VITE_` prefix or enter the frontend bundle.

```bash
WORKOS_APP_ORIGIN=
WORKOS_CLIENT_ID=
WORKOS_API_KEY=
WORKOS_COOKIE_PASSWORD=
# Preview only, at least 32 random bytes
WORKOS_PREVIEW_COOKIE_PASSWORD=
```

Vercel also uses `CONVEX_DEPLOY_KEY` and `CONVEX_DEPLOYMENT` for CLI deployments.

## Build Modes

This repo uses Vite env modes for frontend deployment targets:

- `bun run build` uses production values from `.env.production`
- `bun run build:staging` uses staging values from `.env.staging`

## Local Development

Install dependencies:

```bash
bun install
```

Run the app and Convex together:

```bash
bun run dev
```

Run only the frontend:

```bash
bun run dev:web
```

Run only Convex:

```bash
bun run dev:convex
```

## Tooling

`bun run typecheck` uses the TypeScript 7 native compiler. The `typescript` alias provides the TypeScript 6 API for plugins.

`bun run lint` runs type-aware Oxlint checks and loads the Solid and Convex ESLint plugins. ESLint remains a peer dependency. JavaScript plugins in Oxlint don't receive type information, which limits some [Convex lint rules](https://docs.convex.dev/linting/oxlint).

The `ws` override covers versions pinned by Convex and viem. The TypeScript parser and Solid lint plugin need newer `minimatch` and `parse5` versions respectively. Revisit the overrides when upgrading those packages and verify with `bun audit`.

## Authentication

`src/lib/auth.tsx` chooses the WorkOS auth flow. `shared/workos.ts` maps allowed Convex deployment URLs to their WorkOS client ID and issuer, also used by `convex/auth.config.ts`:

- Production (`productionUrl`) uses server sessions through `/api/auth` with the confidential production client.
- Vercel Preview (`VERCEL_ENV=preview`) also uses server sessions through `/api/auth`, with the staging public client and PKCE. It uses `WORKOS_PREVIEW_COOKIE_PASSWORD` and no WorkOS API key; cookies are host-only and sealed with a key derived from that secret and the request origin.
- Local development and other approved non-production deployments use AuthKit JS with `devMode: true` and `/callback`. That browser development client stores refresh tokens in local storage; never point production at staging credentials or use staging data in production.

Production requires `WORKOS_APP_ORIGIN`, `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, and an independent `WORKOS_COOKIE_PASSWORD`. Preview requires `WORKOS_PREVIEW_COOKIE_PASSWORD` (at least 32 random bytes) plus Vercel system URL variables, and must not have production `WORKOS_*` values or `WORKOS_API_KEY` (`api/auth` disables Preview auth when `WORKOS_API_KEY` is present). Use test data only in staging.

Register the deployed origin for CORS and sign-out, and `${origin}/api/auth` as the sign-in redirect URI for server sessions. `/callback` is the post-login client route; local AuthKit JS dev mode uses it directly. Preview staging registration is below. Configure the WorkOS JWT template with signed profile claims:

```jsonc
{
  "email": {{ user.email }},
  "name": {{ user.name }},
  "given_name": {{ user.first_name }},
  "family_name": {{ user.last_name }}
}
```

Google profiles may omit `user.name`. Convex combines the available name parts on the next authenticated profile sync. Account lookup always uses the authenticated token identifier.

## Production Build

Create the production frontend bundle:

```bash
bun run build
```

Preview the Vite production build locally:

```bash
bun run start
```

## Deployment

The app deploys to Vercel as a static SPA. WorkOS and Convex remain external services.

Frontend deployments are managed from the Vercel dashboard:

- production deploys come from `main`
- every other branch and pull request gets a Vercel preview deployment
- production build command is `bunx convex deploy --cmd 'bun run build' --cmd-url-env-var-name VITE_CONVEX_URL`, output directory is `dist/client`
- previews use the isolated `https://blessed-cuttlefish-661.convex.cloud` backend and do not run Convex auto-deploy
- SPA fallback is handled by `vercel.json`, so direct loads of routes like `/dashboard` work
- `vercel.json` also pins `framework` to `vite` so Vercel does not keep treating this as the previous TanStack Start app

If an existing Vercel project still has a TanStack Start (or other SSR) framework preset, switch it to Vite or Other and set the output directory to `dist/client`. Preview deploys need `VITE_CONVEX_URL` for the isolated preview backend.

Set `WORKOS_APP_ORIGIN`, `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, and `WORKOS_COOKIE_PASSWORD` in Vercel Production only. Never expose server secrets in the frontend build environment. `shared/workos.ts` rejects unknown Convex deployment URLs.

Preview uses only `WORKOS_PREVIEW_COOKIE_PASSWORD` (32 random bytes or more), Vercel system URL variables, the isolated staging backend, and the staging public client with PKCE; keep the production API key and production `WORKOS_*` values out of Preview. The server accepts only the current `VERCEL_URL` and `VERCEL_BRANCH_URL` hostnames matching `expenses-*-jcampuzas-projects.vercel.app` and derives the sealing key per origin. Enable Vercel system environment variables and Git Fork Protection. Approve only trusted builds. In WorkOS staging register `https://expenses-*-jcampuzas-projects.vercel.app/api/auth` for sign-in and the same origin without `/api/auth` for sign-out. Keep a concrete default for each. Share the branch URL for ongoing tests; Vercel Deployment Protection may require a Vercel share link for outside testers.

Production uses `CONVEX_DEPLOY_KEY` scoped to **Production**; previews skip Convex deployment. See the [Convex Vercel deployment guide](https://docs.convex.dev/production/hosting/vercel) for key setup.

`.github/workflows/build.yml` runs lint, typecheck, format check, tests, browser tests, and build on pushes to `main` and pull requests. It does not deploy.

The checked-in production Vercel command runs the frontend build with the production Convex URL, deploys the Convex functions after a successful build, and then lets Vercel publish the frontend. Preview builds skip Convex deploys. Keep `bun run build` as the frontend-only command for local builds and CI.

Before merging the search UI, follow the [expense index rollout](docs/architecture.md#expense-index-rollout) for the backup, backend-only deployment, migration, verification and rollback procedure. Keep the compatible Convex backend deployed if rolling back Vercel.

## Production Checklist

Before deploying production, verify:

- `WORKOS_APP_ORIGIN` is the canonical origin without a trailing slash
- `WORKOS_CLIENT_ID` and `WORKOS_API_KEY` come from the production WorkOS environment. Generate `WORKOS_COOKIE_PASSWORD` independently from at least 32 random bytes.
- `VITE_CONVEX_URL` points to the production Convex deployment
- WorkOS redirects are restricted to the canonical production origin
- WorkOS sign-in redirect and post-logout URLs match the deployed origin (`/api/auth` for server sessions and `/` for sign-out)
- direct loads of `/`, `/dashboard`, `/dashboard/connection/:connectionId`, and `/settings` work
- Convex queries, mutations, and realtime updates work from the deployed origin
- staged backend rollouts use a verified production target, backup, dry run, backfill, and compatibility verification before merge; Vercel Instant Rollback is reserved for the frontend while the forward-compatible backend stays deployed

## Notes

- This repository is a client-rendered Solid 2.0 SPA, not a SolidStart SSR app.
- The Vercel deployment only serves static assets, the `/api/auth` server session endpoint, and the SPA fallback; all backend logic lives in Convex.
