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

`shared/workos.ts` chooses the WorkOS auth flow from the Convex deployment URL:

- The exact `productionUrl` deployment uses server sessions through `/api/auth`.
- Approved non-production deployments use AuthKit JS with `devMode: true` and redirect to `/callback`.

Production requires `WORKOS_APP_ORIGIN`, `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, and an independent `WORKOS_COOKIE_PASSWORD`. Use separate credentials for staging, and use test data only there. The browser development client stores refresh tokens in local storage; never point production at staging credentials.

Register the deployed origin for CORS and sign-out, and its `/callback` URL for sign-in. Configure the WorkOS JWT template with signed profile claims:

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

Set all four `WORKOS_*` variables in Vercel Production only. Never put `WORKOS_API_KEY` or `WORKOS_COOKIE_PASSWORD` in the frontend build environment. `shared/workos.ts` rejects any deployment other than the exact `productionUrl` or approved non-production deployments.

Preview uses a separate `WORKOS_PREVIEW_COOKIE_PASSWORD` secret (32 random bytes or more) and the staging public client with PKCE. Keep the production API key out of Preview. Enable Vercel system environment variables and Git Fork Protection. Approve only trusted builds. In WorkOS staging register `https://expenses-app-*-jcampuzas-projects.vercel.app/api/auth` for sign-in and the same origin without `/api/auth` for sign-out. Keep a concrete default for each. The server accepts only the current deployment URL and its branch URL. Share the branch URL for ongoing tests; Vercel Deployment Protection may require a Vercel share link for outside testers.

Production uses `CONVEX_DEPLOY_KEY` scoped to **Production**; previews skip Convex deployment. See the [Convex Vercel deployment guide](https://docs.convex.dev/production/hosting/vercel) for key setup.

`.github/workflows/build.yml` runs lint, typecheck, format check, tests, and build on pushes to `main` and pull requests. It does not deploy.

The checked-in production Vercel command runs the frontend build with the production Convex URL, deploys the Convex functions after a successful build, and then lets Vercel publish the frontend. Preview builds skip Convex deploys. Keep `bun run build` as the frontend-only command for local builds and CI. Both expense forms require `expenses.getSharedExpenses` to return `user._id` alongside `user.name`; verify that field after deploying so frontend and backend versions stay compatible.

## Production Checklist

Before deploying production, verify:

- `WORKOS_APP_ORIGIN` is the canonical origin without a trailing slash
- `WORKOS_CLIENT_ID` and `WORKOS_API_KEY` come from the production WorkOS environment. Generate `WORKOS_COOKIE_PASSWORD` independently from at least 32 random bytes.
- `VITE_CONVEX_URL` points to the production Convex deployment
- WorkOS redirects are restricted to the canonical production origin
- WorkOS redirect and post-logout URLs match the deployed origin (`/api/auth` and `/`)
- direct loads of `/`, `/dashboard`, `/dashboard/connection/:connectionId`, and `/settings` work
- Convex queries, mutations, and realtime updates work from the deployed origin

## Notes

- This repository is a client-rendered Solid 2.0 SPA, not a SolidStart SSR app.
- The Vercel deployment only serves static assets, the `/api/auth` server session endpoint, and the SPA fallback; all backend logic lives in Convex.
