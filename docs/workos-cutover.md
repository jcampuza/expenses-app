# ExpenseMate: Clerk → WorkOS production cutover

**Compatibility release:** [PR #45](https://github.com/jcampuza/expenses-app/pull/45) defaults to Clerk. Check `rollout:current` on the target deployment for the live mode and maintenance status.

**Order:** deploy compatibility with Clerk still active → link production identities → test a small group → switch sign-in → retire Clerk in a later release. No expense import is needed. Only the exact production and rehearsal URLs accept rollout controls, with separate WorkOS clients.

| Stage                 | Sign-in shown                                | Which identities can access existing data?                                         | Safe way back                               |
| --------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------- |
| Today                 | Clerk                                        | Clerk                                                                              | No change                                   |
| Compatibility release | Clerk                                        | Clerk; WorkOS blocked by default                                                   | Leave Clerk active                          |
| Migration and pilot   | Clerk by default; selected users test WorkOS | Clerk and explicitly linked pilot identities                                       | Disable pilot                               |
| Cutover               | WorkOS                                       | Linked WorkOS identities; Clerk retained for rollback but blocked after transition | Re-enable Clerk and switch clients          |
| Cleanup release       | WorkOS                                       | WorkOS                                                                             | Requires a new deployment and recovery plan |

## Why the identity migration matters

[`users._id`](../convex/schema.ts) owns the history: `expenses.paidBy`, `user_expenses.userId`, both sides of `user_connections`, and `invitations.inviterUserId` point to it. Clerk and WorkOS issue different `tokenIdentifier` values. Today [`persist`](../convex/user.ts) inserts a user when that identifier is unknown. Switching first could give returning users empty dashboards. Overwriting the Clerk identifier first would break Clerk access.

**Keep every existing `users._id` and its Clerk identifier through rollback.** Add a second way to resolve the same user. Do not rebuild connections, recalculate currency conversions, copy preview IDs, or rewrite financial records. Disconnecting accounts can delete shared history.

The preview demonstrated two Google sessions, invitation acceptance, 35 copied development expenses, matching opposite balances, and real-time edits. It used fresh users, staging Google credentials and browser development mode. It did not test production cookies, a Clerk-to-WorkOS link on an existing user, or rollback.

## Compatibility rehearsal

`bun run test` runs the repeatable [Convex integration tests](../convex/rollout.test.ts) with synthetic identities, including USD/MXN expenses, pilot restrictions, duplicate prevention, writes after cutover and rollback. These tests exercise authorization after token verification. They do not prove Google OAuth linking or real production token verification.

The hosted rehearsal used a separate expiring Convex preview with simulated identities and a local browser connected to its live policy. The populated WorkOS preview stays independent. To repeat on a new disposable preview, update `rehearsalUrl` in [the deployment allowlist](../shared/workos-preview.ts), configure its development Clerk issuer, deploy with a key scoped to that preview, and point the local frontend at the same URL. Never reuse this staging entry for production: it enables development token storage.

Operator sequence on the disposable backend (use the Convex dashboard with the deployment selected; `deploymentUrl` must equal its exact cloud URL):

1. Start in Clerk mode. Seed synthetic users through `user:persist`, create a connection and expense, then record user IDs and balances. `rollout:current` exposes only mode and maintenance status.
2. Call internal `rollout:set` with `{deploymentUrl, mode: "clerk", frozen: true, pilots: []}`. Confirm writes fail and reads still work.
3. Call internal `identityMigration:migrate` with `{deploymentUrl, apply: false, links}`. Each entry is `{userId, clerkTokenIdentifier, workosTokenIdentifier}` using the exact issuer-qualified identifiers. Supply every user once (maximum 100). Review ownership independently: the tool checks consistency but cannot detect two valid WorkOS subjects assigned to the wrong people. Keep the manifest private. Set `apply: true` only after review. Repeat the dry run: `inserted` must be zero and `unchanged` must equal the user count.
4. While frozen, set `mode: "pilot"` with an explicit nonempty `pilots` array of linked Convex user IDs. Open `/?auth=workos` in a test tab; `/?auth=clerk` returns to Clerk. Check access for a pilot and denial for a non-pilot. The query parameter chooses a client only. Switch to `mode: "workos"` with `pilots: []`, then unfreeze in a separate call. Record a test expense.
5. Roll back with `mode: "clerk", frozen: true, pilots: []`. This blocks all WorkOS links immediately. Verify the new expense through Clerk before unfreezing. Rollback retains links and existing users. **New registrations stay paused even after rollback** while links exist. Plan an explicit recovery or cleanup release before reopening registration.

Open tabs prompt for reload when the mode changes. On dual deployments the app asks for account confirmation before mounting a signed-in ledger. Confirmation does not revoke provider sessions or prove a fresh login. Before production, enforce and test revocation, fresh sign-in and recovery from a canceled callback with the actual production cookie configuration.

## 1. Prepare production without switching traffic

### ExpenseMate production settings

Use `https://www.expensemate.fyi` as the canonical origin. Vercel redirects the apex there. Keep the OAuth client used by Clerk intact. The server session path uses the default WorkOS API domain and [WorkOS Node SDK](https://workos.com/docs/authkit/vanilla/nodejs), avoiding the [paid custom-domain add-on](https://workos.com/pricing).

| System                                  | Setting                                                                                                                                                                                                                                                                                               |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WorkOS production                       | App name `ExpenseMate`, redirect `https://www.expensemate.fyi/api/auth`, post-logout `https://www.expensemate.fyi`. The frontend `/callback` is only the landing route after the server consumes the code. No browser CORS access to WorkOS is needed for this flow.                                  |
| Google Cloud `expenses-app-prod`        | Separate web client for WorkOS. Register exactly the Google redirect URI provided by **WorkOS production**. Confirm audience, branding and test users before any publishing change; publishing affects the whole Google project.                                                                      |
| Vercel `expenses-app` → Production only | Set `WORKOS_APP_ORIGIN` to the canonical origin without trailing slash, `WORKOS_CLIENT_ID` to the production client ID, sensitive `WORKOS_API_KEY` and an independent sensitive `WORKOS_COOKIE_PASSWORD` generated from at least 32 random bytes. No `VITE_` prefix. Never reuse staging credentials. |
| Convex                                  | Keep Clerk active until pilot verification. Vercel checks the production backend URL and `dualClientId` against the build settings before deploying. Manual Convex deployments bypass that check. Never point `rehearsalUrl` at production.                                                           |

[`/api/auth`](../api/auth.ts) returns 404 without all four settings or on another origin. It exchanges PKCE codes server-side, uses a 10-minute flow cookie and a seven-day rotating sealed session cookie. The browser receives only profile fields and a short-lived access token for Convex. WorkOS session limits still apply. Check real cookie sizes, cross-tab logout, expiry, cancellation and provider revocation before activation. Use a separate staging origin and credentials to exercise the server path; the existing Vercel branch preview uses the development SDK.

### Readiness checks

- [ ] Name a release owner and a rollback operator. Record the current frontend deployment, backend revision, production Convex target, auth settings and recovery access privately. Agree on the maintenance window, rollback criteria and when to reassess removal. Notify users to use their existing Google account and expect to sign in again.
- [x] Created the separate WorkOS Production environment and renamed the application ExpenseMate. Verified the redirect, sign-out destination and [signed profile template](../README.md#workos-staging-preview). Hosted sign-in offers Google only. Public sign-up is disabled pending reviewed provisioning. No paid domain or enterprise connection was configured.
- [x] Created the **ExpenseMate WorkOS Production** web client in the existing Google project, preserving the Clerk client. Confirmed the production PKCE authorization flow reaches Google with the correct redirect and only `userinfo.email` and `userinfo.profile`. The project remains External / Testing. [Google's basic-profile exception](https://support.google.com/cloud/answer/15549945?hl=en) applies to this scope set. Reassess branding and publishing before expanding scopes.
- [x] Saved all four variables in Vercel Production. The application-specific key has only [`authn:write`](https://workos.com/docs/reference/scopes#authn), for code exchange and refresh. An operator must separately authorize any user provisioning; do not broaden the runtime key.
- [ ] Verify the support contact and production domain, and confirm a provisioned pilot can sign in with Google. Verify actual signed profile claims, including separate name parts. Keep identity matching independent of display names.
- [ ] Verify the same-origin Vercel function on the deployed domain. Check `__Host-` scope, `Secure`, `HttpOnly`, SameSite, origin rejection and refresh rotation in Safari and Chrome. Confirm `/api/auth` reaches the function and `/callback` reaches the SPA. Never fall back to staging local storage.
- [ ] Verify production issuer, subject, signing algorithm, JWKS and audience against a real production token and [Convex AuthKit guidance](https://docs.convex.dev/auth/authkit/add-to-app). Bind verification to the production client; reject staging and unrelated clients. Test expired and invalid tokens. Keep credentials, exports and token contents out of logs, PRs and browser bundles.

## 2. Build the compatibility release

- [ ] Replace the preview-only selection in [`shared/workos-preview.ts`](../shared/workos-preview.ts), [`src/lib/auth.tsx`](../src/lib/auth.tsx) and [`convex/auth.config.ts`](../convex/auth.config.ts). Configure trusted providers per environment. In production temporarily validate both issuers, with application access enforced separately. Keep Clerk configuration and credentials working. Validate environment settings before deploying; missing configuration must not silently select another environment.
- [ ] Add an operator-controlled runtime mode with a safe Clerk default, a pilot allowlist, a WorkOS mode and a maintenance/write gate. Expose only the public sign-in choice to the SPA. Enforce provider and user eligibility on the backend, including requests from old tabs and direct API clients. A hidden sign-in button is insufficient. Handle callbacks already in flight, reload on mode changes, discard stale Convex clients and prevent silent account switching.
- [ ] Add an indexed identity table mapping the exact authenticated `tokenIdentifier` to `users._id`. Retain the current required `users.tokenIdentifier` for Clerk fallback during transition. Document how the final schema will remove that fallback. Never accept a user ID, provider ID or email from the browser as proof of ownership.
- [ ] Use one resolver in [`convex/helpers.ts`](../convex/helpers.ts) and **all** queries and mutations in [`convex/user.ts`](../convex/user.ts), including `persist` and deprecated paths. Check issuer/mode before resolving or creating users. Fail closed on conflicts. During migration, block unknown identities from creating users, show a useful recovery message in [`persist-user.tsx`](../src/lib/persist-user.tsx), and keep missing profile claims from clearing fields.
- [ ] Build an internal, deployment-guarded migration with dry-run, apply and verification modes. Validate the reviewed mapping and existing rows again inside the write transaction. Enforce one subject per provider per user and one owner per subject; indexes alone do not enforce uniqueness. Identical reruns must make zero changes. Reject conflicting assignments atomically. Keep a private change record and a tested way to disable or undo only links created by this run.
- [ ] Separate or explicitly sequence frontend and backend releases. [`vercel.json`](../vercel.json) normally runs `convex deploy` as part of the build; the special preview bypasses it. Confirm the deploy key target and resulting `VITE_CONVEX_URL` for every environment. Never run an unqualified deploy or migration. Verify the old frontend works with the new backend even if frontend publication fails.

## 3. Rehearse and prove recovery

- [ ] Use a separate disposable Convex deployment seeded with Clerk-style test identities and representative history. Rehearse the entire sequence, including first WorkOS login, a repeated migration, and rollback after a new expense is written. Verify the same user IDs, history and new write remain visible through Clerk.
- [ ] Test duplicate subjects, ambiguous and changed emails, unverified accounts, unknown users, simultaneous logins, stale Clerk tabs, unauthorized cross-account access, canceled callbacks and an invitation opened before the switch. Each failed link must leave the database unchanged.
- [ ] Test production-style cookie refresh past token expiry, multi-tab logout, session revocation, account switching and return to a pending invite. Exercise add/edit/delete, split and payer changes, MXN reopening after rates refresh, search and both sides of a balance. Use disposable data for destructive tests.
- [ ] Run `bun run check`, `bun run test`, `bun run test:browser`, `bun run build` and `bun audit`; require CI and deployment checks to pass. Rehearse the operator switch independently of a rebuild.
- [ ] Establish production backups and verify a restore into an access-restricted recovery environment with outbound jobs disabled. Check IDs, relationships and balances after restore. Document who can restore and how to reconcile writes since the snapshot. Do not put production exports in the public preview.

## 4. Production release and migration

Complete in order. Stop on any failed check.

1. [ ] **Back up first.** Take a fresh restorable Convex snapshot before production changes. Save the Clerk identity inventory and provider configuration securely. Record snapshot ID, revision and restore evidence. Verify the target before every write.
2. [ ] **Deploy compatibility, Clerk active.** Deploy additive schema, indexes, resolver, access gates and provider config before relying on the new frontend. Wait for indexes. Verify a Clerk user still sees the same ledger and an unmapped WorkOS request cannot read, write or auto-create an account.
3. [ ] **Freeze changes and take the baseline.** Pause signups, profile sync and business writes server-side during final reconciliation; account for scheduled jobs. Refresh the snapshot and inventories. The earlier observation was six verified Google Clerk accounts, five Convex users, two connections and 582 expenses. Recount; these are historical observations, not expected constants. Explain the extra Clerk account before proceeding. Do not fabricate a ledger for it.
4. [ ] **Prepare the mapping.** Follow [WorkOS's Clerk migration guide](https://workos.com/docs/migrate/clerk). Match each existing Convex row to its Clerk issuer and subject. Check verified primary email and Google ownership, collisions and disabled accounts. Provision or identify the corresponding **production** WorkOS account with a stable external reference where supported. WorkOS social linking uses provider email; prove Google resolves to the intended WorkOS subject. Never auto-merge by email, strip aliases or assume staging subjects carry over. Resolve discrepancies manually with proof of ownership.
5. [ ] **Dry-run, review, apply.** Privately review each tuple of Convex user ID, Clerk identifier and production WorkOS issuer/subject. Verify the exact identifier format against observed Convex identities. Require full coverage of existing users, unique links, zero conflicts and an explicit disposition for provider-only accounts. Apply the approved links, rerun dry-run for zero changes and compare the baseline below. No financial writes are part of this step.
6. [ ] **Pilot.** Allow only reviewed pilot subjects. With consenting account holders verify both sides of an existing connection, the same Convex IDs, correct names, history, balances, reload, refresh and logout. Check Clerk access still works for everyone else. Keep writes gated until verification passes.
7. [ ] **Switch.** Make WorkOS the default, require fresh login, and block ordinary Clerk access after the defined transition. Verify old tabs cannot bypass policy. Recheck the baseline, reopen normal ledger writes and monitor both sides of a connection. Keep new account creation paused while rollback depends on every user having a Clerk identity. If a longer rollout requires signups, implement and test a recovery path for WorkOS-only users first.

### Evidence required before reopening writes

Record the same checks before migration, after linking and after the pilot. Keep detailed results private.

| Check           | Pass condition                                                                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Users and links | Same `users._id` set; each approved Clerk and WorkOS identity resolves to the same row; no duplicates, extra users or unexpected profile changes                                                              |
| Ledger          | Same expense and share IDs, counts and field values, including payer, date, category, original currency, conversion metadata, paid and owed amounts                                                           |
| Relationships   | Same connection endpoints and invitation owners/status, accounting for documented expiry jobs; no new orphan or duplicate participant rows                                                                    |
| Balances        | For every connection and each participant compare the sum of `amountPaid - amountOwed` across shared expenses at stored precision and displayed cents. Confirm opposite totals and dashboard/detail agreement |

Investigate any pre-existing anomaly separately. Never repair or discard ledger rows as part of authentication migration.

## 5. Rollback and observation

**Stop immediately** for wrong-account access, a duplicate or empty returning account, unexplained financial differences, failed refresh/logout or a sign-in outage.

1. Gate writes and signups. For suspected cross-account access, deny affected sessions immediately, revoke them with the provider and preserve restricted incident evidence. Capture current state before corrective writes.
2. Restore Clerk access in the compatibility backend and switch the public sign-in mode to Clerk. Disable WorkOS access server-side, force clients to reload and reauthenticate, and clear stale session state. Verify an old WorkOS token cannot continue to access the app.
3. Keep the additive schema and links. Verify Clerk resolves to the original IDs and reconcile legitimate writes made after cutover before reopening writes. A Vercel rollback alone does not revert Convex. Avoid redeploying pre-migration code against the expanded schema.
4. If data is damaged, restore into an isolated recovery target and reconcile later writes before an approved repair. A blanket production restore can erase valid expenses. Repeat the baseline checks and communicate recovery before retrying.

Monitor sign-in and callback failures, missing links, duplicate account attempts, refresh errors, rejected requests and user reports without logging tokens or expense contents. Require evidence from both sides of active connections, a successful refresh cycle, a tested recovery path for inactive users and owner sign-off before ending rollback.

## 6. Separate cleanup release

- [ ] Once rollback is formally closed, disable Clerk verification in Convex, test rejection of old Clerk tokens and revoke remaining Clerk sessions. Confirm WorkOS-only login, logout, account recovery and new-user creation work. Protect unresolved legacy identities from accidental signup.
- [ ] Make the identity table authoritative. Update creation paths, relax the old required column, remove legacy values in a verified migration, then drop the obsolete index/field and fallback. Remove temporary migration functions, pilot switches and stale configuration only after confirming no callers remain.
- [ ] Remove the Clerk adapter, packages, environment declarations and requirements in `convex/convex.config.ts`, Vercel and local setup. Remove preview-specific build logic and hardcoded staging configuration. Retest every environment before revoking unused secrets and retiring the Clerk Google client. Preserve the WorkOS client.
- [ ] Archive required audit evidence under restricted retention, purge temporary exports, retire unused preview resources with approval, update setup and recovery documentation, and only then close Clerk billing or delete the project with explicit owner approval. Keep ChatGPT/MCP work separate.
