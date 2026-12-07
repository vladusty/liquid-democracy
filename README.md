# Liquid Democracy v0.4.1 Cloud — alpha

Full-stack cloud version of the liquid-democracy prototype.

**Stack:** TypeScript + Cloudflare Workers Static Assets + Cloudflare D1.

Unlike v0.3, this version does not need a Python process, SQLite file, Cloudflare Quick Tunnel, or an always-on personal computer. One Worker deployment serves both the frontend and API, while D1 stores persistent data.

## What is preserved from v0.3

- multiple organizations;
- organization presets: Small team, Student organisation / council, NGO, Community / cooperative, Custom;
- members, nested groups/spaces, topics;
- organization-wide and group-scoped electorates;
- personal proposal endorsements before voting, when required by the constitution;
- open/attributable voting;
- `SUPPORT / OPPOSE / NO POSITION`;
- standing and one-time decisions;
- `ACTIVE / AT RISK / REVOKED` lifecycle;
- transitive, revocable delegation;
- decision-specific delegation: delegate only one named vote without changing your persistent trust settings;
- delegation priority: direct > one specific decision > group+topic > topic > group > organization;
- cycle detection;
- delegation outside a scoped electorate does not count;
- frozen snapshots of finalized one-time decisions;
- activity/audit history;
- PIN + trusted-browser tokens;
- Android-first responsive UI and desktop UI;
- alpha `Test: ignore PINs` bypass.


## v0.4.1 — delegation for one specific decision

A member can now delegate only a single live decision. This is useful when someone trusts another person on one concrete question but does not want to create a persistent topic/group/organization delegation.

Priority is:

```text
direct vote
> decision-specific delegation
> group + topic
> topic
> group
> organization-wide delegation
```

The one-decision delegation is transitive and revocable while the decision is live. A later direct vote by the member immediately overrides it. It cannot be used to delegate proposal endorsements; endorsements remain personal.

## Cloud architecture

```text
Browser / Android / iPhone / desktop
              │
              ▼
   permanent *.workers.dev URL
              │
      Cloudflare Worker
       ├─ Static Assets
       │   HTML / CSS / JS
       │
       └─ /api/* TypeScript
              │
              ▼
        Cloudflare D1
```

Static asset requests are served directly by Cloudflare. Only `/api/*` is routed through the Worker first.

A scheduled Worker trigger runs every 15 minutes to finalize due one-time decisions even if nobody currently has the site open. Requests also recalculate relevant decisions when state is loaded or changed.

## First cloud deployment on Windows

### Prerequisites

1. A Cloudflare account.
2. Current Node.js LTS installed (`node` and `npm` available in Command Prompt).
3. Extract this project to a normal writable folder.

### Easiest setup

Run:

```text
scripts\setup_cloudflare_windows.bat
```

It performs:

```text
npm install
npx wrangler login
npx wrangler d1 create liquid-democracy-db --binding DB --update-config --jurisdiction eu
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
```

`wrangler login` opens Cloudflare in your browser for authorization.

The D1 command creates the database with EU jurisdiction and **automatically updates `wrangler.jsonc` with the generated database ID**. Keep that updated config file.

At the end, Wrangler prints a public URL similar to:

```text
https://liquid-democracy.<your-workers-subdomain>.workers.dev
```

That route is stable while the Worker keeps the same name/account. Your PC can be turned off after deployment.

## Subsequent updates

Run:

```text
scripts\deploy_update_windows.bat
```

It type-checks the Worker, applies any new D1 migrations, and deploys the new frontend/API.

## Local development after D1 binding exists

Run:

```text
scripts\dev_local_windows.bat
```

or:

```bash
npm install
npx wrangler d1 migrations apply DB --local
npx wrangler dev
```

Wrangler creates a local D1 development database under `.wrangler/`.

## GitHub workflow (not GitHub Pages)

The project includes `.github/workflows/deploy.yml`.

After the **first local Cloudflare setup**, commit the updated `wrangler.jsonc` (which contains the D1 binding) to GitHub. Then add these repository secrets:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

Pushes to `main` can then apply migrations and deploy automatically.

GitHub is used here for source control and CI/CD — **not GitHub Pages**. GitHub Pages cannot run the Worker API or D1 database.

## Database migrations

Migrations:

```text
migrations/0001_initial.sql
migrations/0002_decision_delegations.sql
```

`0002` is additive and preserves existing v0.4 organizations, votes and persistent delegations.

For a later schema change:

```bash
npx wrangler d1 migrations create DB describe_the_change
```

Edit the generated SQL migration, then deploy with the update script.

## Organization presets

Presets are initial constitutional configurations, not claims about universally correct governance rules.

### Small team

- no endorsement phase;
- enact: 2/3;
- revoke: 2/3 explicit OPPOSE.

### Student organisation / council

- endorsements enabled for larger electorates;
- endorsement threshold: `max(1% of eligible members, 5)`;
- endorsement phase bypassed below 20 eligible members;
- enact: strict majority;
- revoke: 2/3 explicit OPPOSE.

### NGO

- endorsement threshold: `max(5%, 2)` for larger electorates;
- enact: strict majority;
- revoke: 2/3.

### Community / cooperative

- endorsement threshold: `max(2%, 3)` for larger electorates;
- enact: strict majority;
- revoke: 2/3.

### Custom

The creation form exposes endorsement, enactment and revocation thresholds.

## Security status — important

This is still an **alpha test build**.

PINs are PBKDF2-HMAC-SHA256 derived server-side and raw PINs are not stored in the browser. Trusted browsers receive random device tokens whose SHA-256 digests are stored in D1.

However, `wrangler.jsonc` currently contains:

```json
"TEST_PIN_BYPASS": "true"
```

That intentionally lets a tester enable `Test: ignore PINs` and switch profiles quickly. Anyone who can open the public site can use that bypass.

Before using this with real student governance or sensitive membership data, change it to:

```json
"TEST_PIN_BYPASS": "false"
```

and deploy again. A production university deployment should also replace manual self-membership with university SSO / verified student records.

## Scaling notes

The cloud version no longer performs one D1 query per represented voter when resolving a decision. It loads the direct votes and active delegations for the organization in batches, then resolves delegation chains in Worker memory. Scoped electorates use a recursive SQL CTE for nested groups.

The current `/api/state` representation is still alpha-oriented rather than a finished 10,000-student API. Before a genuinely large deployment, the next optimization should be pagination/delta feeds for activity, members, and decision lists rather than returning an entire organization's state in one response.

## Files

```text
src/index.ts           HTTP API + Worker entrypoint
src/governance.ts      electorate, delegation and decision-state engine
src/auth.ts            PIN and trusted-device authentication
src/state.ts           API state serialization
src/db.ts              D1 membership/activity helpers
src/types.ts           data model + presets
public/                mobile/desktop frontend
migrations/            D1 schema migrations
wrangler.jsonc         Cloudflare deployment configuration
scripts/               first deploy / update / local dev helpers
.github/workflows/     optional GitHub -> Cloudflare deployment
```

## Validation performed for this package

- TypeScript `tsc --noEmit` passes with the included Worker/D1 declarations;
- browser JavaScript syntax check passes;
- both SQL migrations parse successfully with SQLite-compatible SQL;
- Cloudflare configuration follows current Worker Static Assets / D1 binding conventions.

