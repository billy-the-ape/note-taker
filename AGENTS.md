This file is the guide for whoever edits the code next — human or agent. The product itself is documented in
[`README.md`](README.md); the shape of the code is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md); the *reasons*
are in [`docs/adr/`](docs/adr/README.md). Read those before this file's rules, then keep this file true: it is the
one place that lists every command and every invariant a reviewer will point at.

- When making changes, keep any relevant docs & agent instructions correct, in the same PR where changes are made.
  The doc half of that rule is per-area: a payload/status/`ETag` change edits
  `docs/API.md` **and** `packages/contracts` in the same PR; a table/index/constraint change edits
  `docs/DATA-MODEL.md`; a name-rule change edits `docs/NAME-RULES.md`; a new `docs/adr/` decision gets a number and a
  row in that folder's index; anything that changes a *decision* also updates `docs/plans/mvp/MVP-FULL-PLAN.md`
  **and** the affected `docs/plans/mvp/MVP-NN.md` brief(s) — the plan and the briefs are docs too, not read-only
  background.
- **Where the work orders live: `docs/plans/mvp/`.** `MVP-FULL-PLAN.md` is the plan of record (marked
  *implemented*; it is now the historical record of decisions and the traceability matrix), `MVP-01.md` …
  `MVP-20.md` are self-contained briefs (index: [`docs/plans/mvp/README.md`](docs/plans/mvp/README.md)), and each
  brief's `Acceptance criteria` is what a PR must satisfy. Work the briefs in dependency order, keep them in sync
  with the plan when a decision changes, and never start the post-MVP backlog (PR-21+) before PR-20 merges — which
  is what the `docs/ARCHITECTURE.md` §8 delta table is for: a PR that changes one of those deltas — ships the missing
  affordance, replaces the substituted library, restores the plan's choice — deletes its row there, updates
  `README.md`'s "what this build does not do" if the change is user-visible, and marks the brief implemented. Do not
  "simplify" a documented delta into an existing PR, and do not leave a row standing for code that has since landed:
  §8 is a diff against the plan, and a stale row is as much a bug as a stale command.

## Commands

Two files define every command in this repository: the root `package.json`'s `scripts` (16) and the `Makefile`'s
targets (16, `help` included, which is also the default). **The tables below are exhaustive against those two
files, and that is a diff, not a vibe** — add a script or target without adding its row, or let a row describe a
script that has changed, and it is a stale-command bug (PR-20's acceptance criterion). The workspace packages'
own scripts are in the third table. Node 22 (see `.nvmrc`) and pnpm (pinned by `packageManager`), available since
PR-01.

### `pnpm` — the root `package.json` scripts

| Command             | What it does                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm i`            | install the workspace (`apps/server`, `apps/web`, `packages/contracts`).                                                              |
| `pnpm dev`          | `build:packages` (compiles `packages/contracts` to `dist`, which both apps import), then every app's `dev` in parallel: API on `:3000` (`tsx watch`), Vite on `:5173` proxying `/api`. |
| `pnpm build`        | `build:packages` first, then `tsc` → `apps/server/dist` (no bundler), `vite build` → `apps/web/dist`.                                   |
| `pnpm build:packages` | `tsc` → `packages/contracts/dist`, and nothing else. Load-bearing rather than a warm-up: the package resolves from its `dist` (§ below), so `typecheck`, `test` and `coverage` all need it to have run, and CI runs it as the first step of every job that typechecks or tests app code. While iterating on contracts, `pnpm --filter @note-taker/contracts build -- --watch` in a spare terminal. |
| `pnpm lint`         | Biome checks: lint + formatting + import sorting.                                                                                       |
| `pnpm format`       | Biome rewrites the same.                                                                                                               |
| `pnpm typecheck`    | `tsc --noEmit` in every package; resolves `@note-taker/contracts` from its `dist`, so it only passes once `build:packages` has run. |
| `pnpm test`         | Vitest unit suites (`src/**/*.test.{ts,tsx}`, `*.int.test.ts` excluded).                                                                |
| `pnpm coverage`     | The same with v8 coverage — this is what the `unit` CI job (PR-03) runs, so keep its thresholds in the Vitest configs, not in CI flags. Its scopes are at plan §14's **post-PR-19 column**: `packages/contracts` 95/95/95/95, `apps/server/src/{crypto,domain}` (and `src/db/rows.ts`, measured with them) 85/85/85/85, `apps/web/src/lib` 85/85/85/85 and overall `apps/web/src` 65/65/65/65. PR-06 armed the first at 80/80/75/80 and PR-19 raised all of them; a scope that cannot meet its floor gets tests, never a lower number. |
| `pnpm test:integration` | The `*.int.test.ts` suite (`apps/server/vitest.integration.config.ts`, PR-04) — the only suite that touches a database, so `make db-up` first. `src/test/setup.ts` applies the committed migration, then `resetDb()` truncates between tests, and the files run one at a time. It boots the app under test, which imports `@note-taker/contracts` from its `dist`, so `pnpm build:packages` (PR-05) has to have run. |
| `pnpm coverage:integration` | The same with `--coverage`. This is what the `integration` CI job (PR-04) runs, and the `apps/server/src/{db,services,routes}` thresholds (plan §14's 80/80/75/80 — `db` armed by PR-04, `services`/`routes` by PR-09, **all raised to 85/85/85/85 by PR-19**) live in that config too, never in a CI flag. |
| `pnpm test:e2e` | The Playwright suite and the MVP acceptance proof (PR-19 — `apps/web/playwright.config.ts`, `apps/web/e2e/*.spec.ts`): `pnpm build` first, then `NODE_ENV=test node apps/server/dist/index.js` is started as the `webServer`, so the browser is driven against the **compiled** app on the **one port** PR-18 ships (the SPA is served by PR-12's `static-spa`, the migration runs before `listen()`), against a throwaway Postgres. It needs a database and a browser: `make db-up` plus `pnpm --filter @note-taker/web exec playwright install chromium`. Local settings come from `process.env` → the gitignored repo-root `.env.test` (`DATABASE_URL`, `NOTE_ENCRYPTION_KEY`) → the throwaway defaults in `e2e/env.ts`; the CI `e2e` job supplies the same two values as job env, because the key is a non-secret test constant, not a secret. See the rules below before adding a spec. |
| `pnpm db:generate` / `pnpm db:migrate` | drizzle-kit (PR-04), run in `apps/server`: generate the SQL into the committed `apps/server/migrations/`, or apply it. Both need a running Postgres; neither needs a `.env`. There is **no `db:push`**, by design (plan §5): the migration history is what ships. `db:generate` on an unchanged schema prints "No schema changes, nothing to migrate" and writes no file — a run that writes one is a schema change, and its `.sql` must be committed. |
| `pnpm db:seed` | The demo tree, idempotently (PR-09 — `apps/server/src/scripts/seed-demo.ts`, run with `NODE_ENV=development tsx`): a `demo` **member** account (`member`, never `owner` — `users_one_owner_uidx` allows exactly one owner and `/api/auth/setup` claims it, so a seeded owner would make the first-run wizard impossible), the nested folders and the notes, **sealed with the keyring of the process that runs it** rather than a test key, and readable by the app afterwards. Needs a running Postgres; refuses `NODE_ENV=production` before it builds a keyring or opens a pool. It never truncates and never reseeds — a run reports `created`/`kept` per folder and note, so a second run on edited content is a no-op — and the password it prints (`demo` / `note-taker-demo`) is stored only as its argon2 hash. `src/scripts/seed-demo.int.test.ts` proves both halves. |
| `pnpm generate:key` | Prints a fresh 32-byte note-encryption key as base64 on stdout, for `NOTE_ENCRYPTION_KEY` (PR-06, dev/CI only — root `scripts/generate-keys.ts`, run through the server workspace's `tsx`). A production host generates its key with the `docker run --rm node:22-slim node -e '…randomBytes(32)…'` one-liner instead, which PR-18's runbook documents. |
| `pnpm check:env` | The production `.env` preflight (PR-18 — root `scripts/check-env.ts`, `NODE_ENV=production tsx`, which reads `DOTENV_PATH ?? <repo root>/.env` **as text with its own parser**). It is a linter, not a boot path: `loadDevEnvFile()` is a no-op in `production` by design and it would judge the shell rather than the file, so the preflight could not tell an operator anything about the file they were deploying. Its rules are `env.ts`'s production invariants plus the DSN carve-out (`check-env.ts`'s header): the file may carry `DATABASE_URL` **or** the `POSTGRES_*` trio, fails only with neither, warns when both disagree. Exit 1 on any problem. Nothing it reports is a secret: every value is reported by shape and length (`previewValue`, `previewLine`, `safeName`, `safeTag`, behind `looksLikeMaterial`), **whatever variable the value was typed into** — a key pasted into `SECURE_COOKIES`, or left on a line of its own (which parses as a variable *named* after the key), is still a key, and the failure output is pasted into tickets. `docs/DEPLOY.md` §4 is the table it enforces, and CI asserts all four fixtures, including that the two redaction ones still *fail* while printing neither the fixture key nor its first 20 characters. Because it reads only `.env`, an installation on §3's mounted-key variant is reported as keyless **by design**; §3 states the two ways to reconcile that, and which one you are on. |

### `make` — the `Makefile`, one interface over the same things

| Target | What it does |
| ------ | ------------ |
| `make` (default: `help`) | Prints the list of targets. It is the interface's own table; if it and this file disagree, the `Makefile` is right and this file is a bug. |
| `make bootstrap-env` | `test -f .env \|\| cp .env.example .env`. Every target that passes `--env-file .env` (`db-up`, `db-down`, `db-reset`, `dev`) depends on it. |
| `make db-up` / `db-down` / `db-reset` | Dev Postgres 16 (`postgres:16-alpine`, `docker/compose.dev.yml`, PR-02): start it (and wait for healthy), stop it, or recreate it with its volume. |
| `make dev` / `build` / `test` / `coverage` | `pnpm dev` / `build` / `test` / `coverage`, so the repo root has a single interface. |
| `make check-env` | `pnpm check:env`. It judges the *file*, so it is at its most useful when the shell has nothing in it. |
| `make prod-config` / `prod-build` / `prod-up` / `prod-down` / `prod-ps` / `prod-logs` | The production stack (`docker/compose.yml` + `docker/Dockerfile`, PR-18): `db` + `app`, **one** published port (`${HOST_PORT:-3000}:3000`), database unpublished, migrations run inside the app before `listen()`. `prod-config` is the parse-time preflight that fails naming `NOTE_ENCRYPTION_KEY` without contacting the daemon. `docs/DEPLOY.md` is the runbook and pins the same invocation; these targets are that command behind `make`, and unlike `db-*` they do **not** depend on `bootstrap-env`, because a production `.env` is generated (§2) and a copied `.env.example` has no key. |

There is **no `make` target for migrations or the seed** (`pnpm db:generate`, `pnpm db:migrate`, `pnpm db:seed`),
and no `make test:integration`/`test:e2e`: those are pnpm scripts, and a `make` alias that quietly wrapped a
half-command is worse than no alias. `pnpm coverage:integration` and `pnpm test:e2e` have no target either, on
purpose — CI is their primary consumer, and both need a database the operator has to have started deliberately.

### The workspace scripts (what the root scripts delegate to)

Run any of these with `pnpm --filter <package> <script>`; the root scripts above are what CI and `make` run. There
are **20** package scripts in all — 10 in `apps/server`, 6 in `apps/web`, 4 in `packages/contracts` — under the 11
distinct names below.

| Script | Where it exists | What it is |
| ------ | ------------- | ---------- |
| `dev` | `apps/server` (`NODE_ENV=development tsx watch src/index.ts`), `apps/web` (`vite`) | The two processes `pnpm dev` starts in parallel. |
| `build` | all three — `apps/server` (`tsc -p tsconfig.build.json`, no bundler), `apps/web` (`vite build`), `packages/contracts` (`tsc -p tsconfig.json`) | `pnpm build` runs `build:packages` first, then the apps' `tsc`/`vite build`. |
| `typecheck` | all three (`tsc --noEmit`; `packages/contracts` checks `tsconfig.test.json`) | Resolves `@note-taker/contracts` from its `dist`, so it only passes once `build:packages` has run. |
| `test` | all three (`vitest run`) | The package's own unit config; `*.int.test.ts` excluded. |
| `coverage` | all three (`vitest run --coverage`) | `apps/web` prefixes `VITEST_COVERAGE=1`, the switch `FolderTree.test.tsx`'s render-budget assertion reads — a repo-owned flag, not an environment to sniff. |
| `db:generate` / `db:migrate` / `db:seed` | `apps/server` only | drizzle-kit generate/migrate and the demo seed, each with `NODE_ENV=development` on its own command line. No `db:push`. |
| `test:integration` / `coverage:integration` | `apps/server` only | The `*.int.test.ts` suite and its `--coverage` twin, both `NODE_ENV=test`, both on `vitest.integration.config.ts`. |
| `test:e2e` | `apps/web` only (`playwright test --config playwright.config.ts`) | The Playwright tier; the root script builds first, so this package-level one does **not**, and it expects the compiled app to exist. |

The only knob on `apps/web`'s dev command is `VITE_API_TARGET` (the `/api` proxy target, default
`http://127.0.0.1:3000`); the dev server itself is pinned to `:5173` with `strictPort: true`, and `HOST`/`PORT`
belong to the **API** process (`apps/server/src/env.ts`), which is the one that has an env contract at all.

## Layout conventions

The ones a reviewer points at, from the repo map in the plan (§7) and from every PR's review so far:

* **One id generator.** `newId()` in `apps/server/src/db/ids.ts` (UUIDv7 via `uuid`'s `v7`). Nothing else mints an
  id, and `gen_random_uuid()` stays unused (`docs/DATA-MODEL.md` §1, §8).
* **A DB-backed test is `*.int.test.ts` and nothing else.** The unit configs exclude that suffix and the integration
  config includes nothing but it. Name a file that way and it needs a database; name it that way *by accident* and
  the `unit` CI job goes red, which is the point.
* **Anything a UI test needs has a `data-testid`.** Rows are `<row>` / `<row>-<field>` / `<field>-error`; Playwright
  specs select through hooks and never by structure. A missing hook gets added in the PR that needs it.
* **Docs change in the same PR as the thing they describe** — see the doc-half rule at the top of this file.
  `docs/API.md` and `docs/NAME-RULES.md` are the prose half of the same contract as `packages/contracts`.
* **Merge-conflict hotspots take add-only edits**: `apps/server/src/app.ts` (route registration), the root
  `package.json` (`scripts`), `apps/server/src/db/schema.ts`, `apps/web/src/components/ui/*`,
  `apps/web/src/styles/globals.css`. One route module per PR, one script per PR, one new token per CSS file.
* **`apps/web/src/routeTree.gen.ts` is generated** by the TanStack Router plugin (`pnpm dev`/`pnpm build`): commit
  its diff, never hand-edit it, and keep the `*` route last.

## Invariants

These are the rules the existing code exists to enforce. Each one is load-bearing and most have a test that names
them; breaking one is a review comment you can predict.

- **Compose is always invoked with both flags, from the repo root**:
  `docker compose --env-file .env -f docker/compose.dev.yml <up|down|…>` (and, since PR-18,
  `… -f docker/compose.yml <up|ps|exec|run|config|…>`). Compose resolves its project directory from the
  compose file's location, so `-f docker/compose.dev.yml` alone would load `.env` from `docker/` instead of
  the repo root, and a missing `--env-file` path is a hard error. The `Makefile` pins the invocation so nobody
  has to remember it, and PR-18 copies the rule verbatim: `docker/compose.yml`'s header, `docs/DEPLOY.md` and
  `make prod-*` all spell the same command, so a runbook cannot quietly grow a one-flag version of it.
- **`.env` is bootstrapped, never assumed**: `make bootstrap-env` runs `test -f .env || cp .env.example .env`,
  and every target that passes `--env-file .env` (`db-up`, `db-down`, `db-reset`, `dev`) depends on it. Only
  `.env.example` is committed — dev defaults (`POSTGRES_*`, `HOST_PORT`) and, deliberately, **no
  `DATABASE_URL`**, so `databaseUrl()` derives it and one `POSTGRES_PORT` edit moves the container and every
  host process together.
- **No `.env` is needed.** `pnpm dev` boots from a bare clone; `cp .env.example .env` is only for overriding something.
- **`NODE_ENV` is required and never defaulted** (`env.ts` fails in every mode without it). Every host script that reads
  env declares its own mode on its own command line (`NODE_ENV=development tsx …`, `NODE_ENV=test vitest …`); a line in
  `.env` can never supply it. Never paper over a missing value with a default.
- **There is no plaintext mode, and `crypto/keys.ts` is the only way to get a key** (PR-06): `buildKeyring()`
  reads `NOTE_ENCRYPTION_KEY` (base64, 32 bytes) — or `NOTE_ENCRYPTION_KEY_FILE`, so a mounted secret file works
  without shell interpolation — plus `NOTE_ENCRYPTION_KEY_PREVIOUS` (JSON `{"1":"<base64>"}`, decrypt-only) and
  **`NOTE_ENCRYPTION_KEY_VERSION`** (default `1`). The current version *is* that variable and is never derived as
  `max(previous)+1`, which would silently orphan every row tagged 2 the moment the map is emptied. A
  configured-but-broken key is a boot failure in **every** mode; only development and test, with nothing
  configured at all, may generate a key and persist it to `.dev/note-key` (mode `0600`, gitignored, so dev rows
  survive a restart), and `production` refuses to start. The keyring logs a fingerprint (first 8 hex of its
  sha256) so an operator can tell which key a database was written with. `apps/server/src/crypto/envelope.ts`
  owns the envelope's shape (`AES-256-GCM`, AAD `note:<uuid>`, tag appended); `notes.repo.ts` stores the sealed
  triple it is handed and never sees plaintext or a key.
- **Key rotation is one script, and it ships inside the image** (PR-06):
  `apps/server/src/scripts/rotate-note-key.ts` (`--dry-run`, `--verify`) lives under the server workspace on
  purpose, so `pnpm build` emits `apps/server/dist/scripts/rotate-note-key.js` for PR-18's image to run inside
  the container. Its dependencies are the shipped ones — `env.ts`, `db/client.ts`, `crypto/*`, `logger.ts` — and
  never `src/test/**` or the root `scripts/`. Per batch it takes `SELECT … FOR UPDATE`, then writes conditionally
  (`WHERE id AND version AND key_version`), re-reads instead of re-using a buffered ciphertext when that write
  matches nothing, and **never bumps `notes.version`** — rotation is not a content edit. In integration tests it
  is driven as a `tsx` subprocess with `NOTE_ENCRYPTION_KEY_VERSION=2` and the old key in `_PREVIOUS`, because
  editing `.env` and restarting the app are operator steps a script cannot do to its own container.
- **The e2e suite drives the compiled app, and says what it cannot drive** (PR-19): specs select only through
  `data-testid`s (the rule from the testing strategy — every element a UI test needs has a hook; if one is
  missing, **add the hook in the PR that needs it**, never a structural selector), the `webServer` is the compiled
  entry with `NODE_ENV=test` (not `tsx`, not Vite dev), `workers: 1` because the suite owns one database and
  `e2e/reset.ts` truncates it per file the way `resetDb()` does for the integration suite, and `e2e/db.ts` — the
  scenario-7 reader, on `postgres` (postgres.js) at **PR-04's pinned version** as a devDependency of `apps/web`,
  because pnpm does not expose one workspace's dependencies to another and the assertion must not drift onto a
  second driver — is read-only down to `SET TRANSACTION READ ONLY`, so nothing that reads a row can write one.
  A scenario that has no element to happen to is `test.fixme` with the missing file named in its title, never a
  passing test that asserts nothing and never a deletion. PR-13 deleted its own (`notes.spec.ts`'s
  heading/toolbar/preview case and both `autosave.spec.ts` cases), so **the only `fixme` left in the suite is
  the new-note dialog's own fields** — `useNewNoteDialog()` is merged and mounted by nothing, and until a PR
  puts a trigger on the chrome that spec has no element to click. Deleting a `fixme` is the same edit as
  before: the assertion changes only where the control says PR-19 chose the wrong phrase, and the spec says so
  (PR-13 changed three of them from `toContainText` to `toHaveValue`, because a textarea's text is its
  `value`; and its first round of fixes changed two more to what the control actually renders — the conflict
  banner's `v`-prefixed version, and one `<h1>` plus one `<strong>` rather than two `<strong>`s, because a
  heading is not emphasis). **Read the component before deleting the word**: an assertion written against a
  control you have not read is the same bug as an unrun test. Two harness rules the same round taught:
  **one account per sign-in inside a `describe`** (`resetTestInstance()` runs once in `beforeAll` and
  `POST /api/auth/register` is unique on `username`, so a shared `ACCOUNT` key is a guaranteed `409` for
  whichever test signs in second — the `409` in a CI log is the second test, not the retry), and **a
  `data-testid` mode switch is an actionability constraint** — `mode-preview` hides the source pane in CSS,
  so a spec that goes on to click `editor` must switch back and assert `toBeVisible`, or Playwright waits
  out its 60 s timeout on a hidden textarea. Scenario 7 — "DB rows are ciphertext", the DB leg of the MVP
  proof — may never be skipped or `fixme`'d, and a run where it does not execute is a red build: it is the
  exception to the `test.fixme` rule above, and the only one.
- **Scripts that do not exist yet stay that way**: nothing is outstanding — `check:env` arrived with PR-18 and
  `test:e2e` with PR-19, each in the PR that created the files it runs. Adding a script before those exist is a
  plan violation, and so is adding one that cannot go green.
- **Folder mutations are serialized per user, and ids in bodies are checked before they are written** (PR-09):
  every `create`/`rename`/`move`/`delete` in `services/folder.service.ts` runs in one transaction that starts with
  `takeFolderMoveLock(userId)` — `pg_advisory_xact_lock(hashtext('folder_move'), hashtext(user_id::text))` — and
  only then runs `isDescendantOrSelf()` plus the depth arithmetic. A new folder write that skips the lock is not
  "the same thing minus a line": two moves of disjoint pairs commit a four-node cycle through it, which is asserted
  both ways in `services/folder.service.int.test.ts`. Second half: a `folderId`/`parentId` that arrives in a **body**
  is resolved with `folderById`/`noteById` scoped to the caller *before* the insert or update, and answered
  `404 NOT_FOUND` — never a `500` from `23503`, and never a `403` that would confirm the id exists. The route
  handlers stay thin: ownership, cycles, the 100-level cap and the envelope failures are decided in the service,
  and `plugins/error-handler.ts`'s `mapError()` is the one place a status is chosen.
- **A delete's emptiness gate locks the folder row, and a generated name never conflicts** (PR-09): the advisory
  lock above serializes folder mutations against each other, but a note `INSERT` takes no such lock — it takes the
  `KEY SHARE` on the folder row that every foreign-key insert takes. So `remove()` in `services/folder.service.ts`
  calls `lockFolderRow()` (`SELECT … FOR UPDATE`, which answers the ownership question with `404` in the same
  statement) **before** `countChildren()`/`countNotesInFolder()`. Count first and the gate can answer "empty" about
  a folder someone is writing into; the `DELETE` then waits on that same `KEY SHARE` only after the gate opened, and
  cascades over the row that won — a `204` for a delete that destroyed a note whose `POST` had returned `201`. Do
  not "simplify" that read back into `folderById`. Both races are asserted in
  `services/folder.service.int.test.ts`. Second half: a unique violation on a **generated** `new-file-<msepoch>`
  name is re-picked with a fresh read (`GENERATED_NAME_ATTEMPTS` in `services/note.service.ts`) and never answered
  `409` with a stranger's id, because a generated name is the one name the server may change (§5.5); a name the
  client typed still clashes on purpose. Concurrent creates are asserted in `services/note.service.int.test.ts`.
- **The production image is four stages and the last one runs `node` and nothing else** (PR-18):
  `docker/Dockerfile` installs (dev deps included), builds **inside the image** (`rm -rf` the copied `dist`
  dirs, then the root `pnpm build`), prunes with `pnpm --filter @note-taker/server deploy --prod`, and the
  runtime stage copies only `node_modules`, `apps/server/{package.json,dist,migrations}` and `apps/web/dist`.
  It bakes `ENV NODE_ENV=production` (so the `env.ts` guard is always armed and nobody hand-sets a mode),
  runs as `USER node`, `EXPOSE 3000`, and healthchecks with a **Node `fetch`** — this image installs no download
  tool of its own, and the base's own layers are not knowable from `docker history` (whose layer *commands*
  mention `curl` because `node:22-slim`'s ancestors installed it), so "no toolchain in the runtime layer" is
  verified by walking `/app` inside a container (`docs/DEPLOY.md` §2 step 5: no tool by name anywhere; no `.ts`—
  source of ours, scoped to the payload paths the image ships, because third-party packages legitimately
  ship hundreds of their own; nothing under `/app` owned by the app user). A `command -v` loop is the tempting wrong version — it searches
  `$PATH`, which contains nothing under `/app`, so it prints `clean` whatever the image contains. **No `COPY` in
  the runtime stage takes `--chown=node:node`**: application code arrives root-owned and world-readable, so the
  process cannot rewrite the code it executes, and the runtime stage asserts `find /app -user node` is empty —
  which CI's `docker build` therefore checks, while §2 step 5 of the runbook is the same three checks for a
  human with a daemon. `docker/entrypoint.sh` is `exec node apps/server/dist/index.js` and nothing else: no pnpm,
  no tsx, no `.ts`. Env checking and migrations therefore happen **inside** the compiled bootstrap, before the
  port is bound. The pruned install must carry the **compiled** `@note-taker/contracts`
  (`package.json` + `dist/`, reached through `exports`) and the stage asserts that with Node's own resolver.
  `docker/compose.yml` publishes exactly one port (`${HOST_PORT:-3000}:3000`), pins `PORT=3000` and
  `NODE_ENV=production` in the app's `environment:` (which beats `env_file:`), composes
  `DATABASE_URL` with host `db`, and **the database publishes nothing** — `pg_dump`, `createdb` and `psql`
  all run through `docker compose exec -T db`. Operator scripts run as
  `exec app node apps/server/dist/scripts/rotate-note-key.js`; if one ever needs pnpm, tsx, a `.ts` entry or
  a published DB port, the fix is to move it under `apps/server/src/scripts/` and rebuild, never to add dev
  tooling to the runtime stage. **`.dockerignore` patterns are anchored at the context root** (learned in
  PR-16's review): unlike `.gitignore` they do *not* repeat at every level, so plain `node_modules` and `dist`
  matched only the root's while a workspace's real ones live under `apps/*/`, and `COPY . .` poured them over
  the image's own install — hence `**/node_modules`, `**/dist`, `**/*.tsbuildinfo`, with the Dockerfile's
  `rm -rf` of the dists demoted to the second line of defence. `docs/DEPLOY.md` is the runbook PR-18 owns: backups (with the key), the
  restore drill, rotation, password recovery, and the troubleshooting table. Its own commands are review
  targets, not decoration: they source `.env` before using `$VARS` (`--env-file` fills Compose's interpolation,
  never your shell), they print whole pino lines (pino writes `msg` last, so `grep -o 'keyring ready.*'` throws
  away `keyVersion` and `keyFingerprint`, the fields the text then tells you to compare), and §3 says up front
  what the section does to `pnpm check:env`.
- **The schema lives in one file and the docs follow it.** `apps/server/src/db/schema.ts` is the source of truth;
  a new column ships with its generated SQL in `apps/server/migrations/` in the same PR, and
  `docs/DATA-MODEL.md` (created by PR-04) is rewritten in that same PR — it is what PR-06/07/09/10 read.
  `pnpm db:generate` alone is not "shipped": the journal and the `.sql` must be committed, and the one hand-added
  statement above the generated block (`CREATE EXTENSION IF NOT EXISTS pgcrypto`, which drizzle-orm 0.45 cannot
  declare in `schema.ts`) must survive regeneration — drizzle-kit hashes applied files, so never rewrite one.
- **A DB-backed test is `.int.test.ts` and nothing else.** Unit configs exclude that suffix; the integration
  config is the only Vitest config that reads the DSN, its setup file applies the committed migration, and its
  files never run concurrently (one database, `resetDb()` in `beforeEach`) — concurrency *inside* one test is
  deliberate, because that is how the optimistic-locking race is proven.
- **The web unit env stays `node`; a DOM test opts in per file** (PR-16): `apps/web/vitest.config.ts` keeps
  `environment: 'node'` and every component test opens with `// @vitest-environment jsdom`, so PR-05's `lib/api.ts`
  suite keeps proving it needs no `document` — and keeps failing the moment one appears. The instruments a DOM test
  needs live in `apps/web/src/test/**` (excluded from coverage, like the server's `src/test/**`): a
  session-accurate fake API (a cookie jar per tab, its own `Set-Cookie` obeyed, and `holdNextPatch()` to keep a
  request in flight, which is the only honest way to assert "effective immediately"), a drivable `matchMedia`, and a
  `window.location` that records instead of navigating — "lands on `/login`" is asserted as the `assign('/login')`
  *instruction*, not an arrival, which keeps a settings test out of the router (PR-08's real `/login` and PR-19's e2e
  are where an arrival is worth proving). `apps/web/src/test/editor-harness.tsx` is a **stand-in for PR-14's autosave
  engine**: it is the only consumer of `useAutosaveEnabled()` inside these tests, and the round-trip assertions beside it
  are PR-16's acceptance evidence. PR-14 has since merged with its real engine (`features/notes/useAutosave.ts`, fed by
  `settingsOptions()` from `features/settings/settings.api.ts`); the harness stayed because these tests assert the *flag
  contract*, and the open follow-up is to cover those rows with the engine rather than keep two implementations.
- **A screen gates its error state on `isError && !hasData`, never `isError` alone** (PR-16): React Query v5 raises
  `isError` when a *background refetch* fails and keeps `data`, and settings invalidates after every patch — so
  `isError` usually means "these values may be stale", not "nothing loaded". Replace a working form with an error
  screen only when there is no row to show; otherwise say the refresh failed beside the controls (`/app/settings`'s
  `settings-refresh-error`). Silently stale is the other half of that same bug.
- **A `401` from a route that takes a credential in its body does not say what it means** (PR-16):
  `POST /api/auth/password` sits behind `guard.requireAuth`, so the *same* `401 UNAUTHORIZED` covers an
  expired session, a wrong `currentPassword`, and a session deleted mid-write (`docs/API.md` #9) — the code
  is derived from the status and only PR-07's prose differs, so neither a route exemption nor a message match
  is correct. `apps/web/src/lib/api.ts` asks `GET /api/auth/session` instead (`sessionGoneError`; #8 answers
  `{user:null}`, not `401`, so it cannot loop) and fires the app-wide expiry hook only when that says gone —
  an unanswered probe (network, `5xx`) is *not* evidence, per PR-08's "a dead API is explained by the page".
  A new authenticated credential route is added to `isCredentialBodyRoute`; a route whose `401` is only ever
  about the session must stay out, and the login family stays out because it has no session to be about.
- **Two mechanisms state a theme; one rule decides** (PR-16 + PR-08, settled at merge): PR-08's
  `components/layout/ThemeToggle.tsx` writes `data-theme` on `<html>` for *this* browser (localStorage, works signed
  out), and PR-16's `features/settings/theme.ts` writes `class="dark"`/`"light"` from the **account** setting —
  **one of the two, always written**, because the media-query block ends in `:not(.light)`: an absent `dark` is
  "ask the operating system", not light, so a stored `light` that only removed `dark` loses to a dark OS. They are
  different attributes, so CSS decides the tie-break: `styles/globals.css` lists the precedence (media query < class <
  `data-theme`) and the dark rule carries `:root.dark:not([data-theme="light"])` so an explicit per-browser choice is
  never silently beaten by the stored default. `SettingsEffects` is mounted by `routes/app/route.tsx`, not the root:
  only an authed page has a settings row, and PR-12 says the root owns no furniture. That mount is also why
  `useThemeSync` **removes both classes in its cleanup** — sign-out is a client-side navigation, and an account's
  `.dark` left on the document paints `/login` dark over the OS and the knob until a hard reload. Adding a third
  mechanism, or mounting the effects somewhere else, reopens the fight.


- `apps/web/src/routeTree.gen.ts` is generated by the TanStack Router plugin (by `pnpm dev`/`pnpm build`). Commit its
  diff; never hand-edit it.
- **`@note-taker/contracts` resolves from its `dist`, never from `src`** (PR-05): no `paths` mapping, no Vitest alias, no
  `development` export condition, so dev, CI, tests and the production image all resolve it the same way. Delete
  `packages/contracts/dist` and both apps stop resolving it, which is the proof that the step is load-bearing rather than
  a no-op: `pnpm build:packages` runs before `pnpm typecheck`, `pnpm test` and `pnpm coverage` (the root scripts do not
  prefix it themselves; CI's jobs run it as their first step, plan §14). While iterating on contracts, run
  `pnpm --filter @note-taker/contracts build -- --watch` in a fourth terminal. A
  contract test imports its own module side by side (`./names.js`), because a package cannot be the thing it tests.
- **The server's error plumbing exists once** (PR-05): `apps/server/src/domain/errors.ts` and
  `apps/server/src/plugins/error-handler.ts`, registered inside `buildApp()`. A route PR that needs a new mapping adds a
  case to `mapError()`; it never registers its own handler, and never throws a bare `Error` at the transport.
- **`docs/API.md` and `docs/NAME-RULES.md` are the prose half of the same contract** as `packages/contracts` (PR-05):
  change a payload, a code, or a name rule and change the doc in the same PR.
- **Dev knobs** (all optional, none of them a mode): `HOST` (default `0.0.0.0`, the container needs the wildcard),
  `PORT` (default `3000`), and `VITE_API_TARGET` when `:3000` is already taken on the machine, e.g.
  `HOST=127.0.0.1 PORT=3111 VITE_API_TARGET=http://127.0.0.1:3111 pnpm dev`.
- **Biome formats code, not prose or markup**: Markdown and YAML are excluded from `pnpm lint`/`pnpm format` on purpose
  (plan §6.4 keeps prose reformatting out of every later PR's diff), so `AGENTS.md`, `docs/plans/**` and any
  `*.yml` stay byte-for-byte as written.
- **Route guards live in the root route, once** (PR-08): `apps/web/src/routes/__root.tsx`'s `beforeLoad` awaits
  `guardNavigation(pathname)` in `src/features/auth/session.tsx`, which reads the auth snapshot out of the
  **`queryClient` singleton** under `queryKeys.authStatus` / `queryKeys.authSession` and applies the §4 table
  (`decideNavigation` is that table as a pure function — add a row there, never a per-page check). A page
  component never redirects: **PR-12 deleted `routes/welcome.tsx`**, PR-08's stand-in home page, so every signed-in
  landing and redirect is `/app` and a bookmark to `/welcome` is just another unknown path that lands there. The
  guard failing is not an error — a dead API reads "signed out, nothing installed", which lands on `/login`,
  the one page that can then explain the dead network by trying.
- **`/app` is guarded as a subtree, and its layout is `routes/app/route.tsx`** (PR-12): the guard matches the
  prefix plus `/` (`isAppPath`), so a child of `/app` needs no route of its own to be let through — today that is
  `routes/app/index.tsx`, `routes/app/settings.tsx`, `routes/app/note.$noteId.tsx` (PR-13) and
  `routes/app/search.tsx` (PR-17) — and it is the reason the last two needed no guard edit at all when they landed;
  a per-page check for each child is what that rule exists to prevent. `routes/app/route.tsx`
  is TanStack Router's directory layout route (`__layout.tsx` is the Next.js habit the router does not read); it
  renders `AppShell` + `Sidebar` and every child renders `<Outlet/>` inside it. The `*` route must stay last in
  `routeTree.gen.ts` and `/apple` is asserted not to match `/app`.
- **`__root.tsx` owns no furniture** (PR-12 review, round two): the root layout is providers and a bare
  `<Outlet/>`. The centered column, wordmark and theme toggle that the three credential pages want live in the
  **pathless** `routes/_auth.tsx`, and `login/setup/signup` are its children (`routes/_auth/*.tsx`, paths still
  `/login` etc.). Root chrome over the shell squeezed `AppShell`'s full-viewport grid into a `max-w-2xl` column
  under a second header with a second `ThemeToggle` and a `<main>` inside a `<main>`; the fix is a sibling
  layout route, not a `pathname.startsWith('/app')` in the root, because that file's whole job is to make
  route-shaped decisions happen once. `routes/chrome.test.tsx` pins the count (one chrome wrapper, one header,
  one knob, one `<main>`, on both doors) because jsdom cannot see a width.
- **The API process serves the built SPA, and only when there is a build to serve** (PR-12):
  `apps/server/src/plugins/static-spa.ts` registers `@fastify/static` at `defaultWebDistRoot()` (or the
  `buildApp({ webDist })` override) **only if `<root>/index.html` exists**, and reports `{ served, root }` either
  way, so "no build yet" is an observable state rather than a crash. Three things are load-bearing there: it is
  registered **last** in `buildApp()` so route-shape conflicts fail loudly against the API's own routes; the
  fallback is `wildcard: false` (because `@fastify/static`'s default `prefixMatching: true` swallows every
  non-GET request whose path starts with a served path, `POST /api/notes` included) over
  **`SPA_SHELL_ROUTES`** — `/app` plus its subtree, and the top-level auth pages `/login`, `/setup`, `/signup`.
  That list is the server-side copy of the SPA's route surface and must match `apps/web/src/routes/`: a new
  *child* of `/app` needs nothing here, a new **top-level** route is added to the list or its reload answers a
  JSON envelope in a browser tab. It is a list rather than "any non-`/api` GET that accepts `text/html`"
  because everything outside it must keep answering the §9.1 envelope (a crawler and a mistyped `/app.ssh` both
  accept HTML), and `static-spa.test.ts` asserts both edges — every listed path serves the shell, and
  `/login/deep/child` is still a 404; and the fallback handler is `async` with an `await`ed `reply.send(readFileSync(index.html))`,
  because `send(createReadStream(file))` commits `200 text/html` before the file is opened, so an `index.html`
  that vanishes under a running process would arrive as an empty document *called* the app instead of the error
  envelope the handler still owns. A production host with no web build still boots and still answers `/api/*` —
  that is the self-host story PR-18 inherits.
- **The tree's rules live in selectors, not in components** (PR-12): `features/tree/tree.selectors.ts` owns the
  comparator (folders before notes, case-insensitive `name`, `id` tiebreak — the same three keys as
  `GET /api/tree`'s `ORDER BY`), the nesting (orphans are hoisted, never dropped; a cycle is a row that is not a
  folder), the visible flatten with its indent arithmetic (one `INDENT_REM` of padding per level, and the level
  is the server's `depth`: a 100-level chain costs 100 indents, which is the §9.2 #13 cap's problem, not the
  sidebar's, and nothing here re-derives it), the descendant set (legal-move pruning and the count a delete
  warning owes), the
  breadcrumbs and `recentNotes` (recency read from `GET /api/tree`'s `contentUpdatedAt`, newest first — PR-11 shipped
  no `/api/search/recent`, so the shell has one source for "which note is newest" and never re-derives it).
  `tree.mutations.ts` imports `moveIsBlocked` from that same module, so **an illegal move is refused before
  `fetch`** — the server stays the authority and still answers 409. Optimistic writes are
  `react-query`'s `onMutate` on `['tree', userId]`; each of `applyRename`/`applyMove`/`applyDelete` returns the
  *same object* when the id is not in the cache, which is what lets a mutation over live data stay a no-op
  rollback rather than inventing a row from the dialog's stale snapshot. A row is named by `<row>-<field>` and
  the field's problem by `<field>-error`, inline, always. A row is the only tab stop and the only key target,
  which is why the chevron inside a folder row calls `preventDefault()` on its **mousedown**: a `<button>` that
  takes focus on a click would park the keyboard on a `tabindex={-1}` control that answers nothing, and ↓/`F2`/
  `Delete` go silent until another row is clicked. `opensDeletedNote` is in the same module because the
  shell, not the tree, holds the opened note: a note delete clears it **only** when it names that note, and a
  folder delete clears it when the note sits in that folder or anywhere under it — the same closed set the
  cascade request destroys.
- **A 500-node sidebar has a render budget, and the tree pays for it in DOM nodes** (PR-12): §6's number is
  "500 nodes in < 150 ms", and `FolderTree.test.tsx` measures it honestly — the mount of the sidebar alone
  (`act`/`fireEvent`, never `userEvent`'s pointer polling or a `waitFor` tick), three cycles, **fastest** wins,
  beside a 50-row mount of the same component in the same process. Two things are asserted: the scaling of
  mount and of `flattenTree` against their 50-row figures (every environment, since instrumentation multiplies
  both sides of those divisions equally), and §6's absolute 150 ms on an **uninstrumented** run only — the
  `unit` CI job runs this file through `pnpm coverage`, where v8 instrumentation charges every function a row
  calls and the same tree reads ~1.9× slower (CI measured 191.7 ms of what this machine calls ~100 ms). Under
  coverage the absolute number is still logged with its verdict, so it is reported and never asserted falsely.
  `VITEST_COVERAGE=1` is set by `apps/web`'s own `coverage` script — a switch this repo owns, not a runner
  environment to sniff. 500 rows is ~100 ms in jsdom with three rules kept: a row is a plain `<div>` (`TreeRow`
  is not a component boundary), a **closed** row menu is `rowMenuTrigger(...)` — a called function, not a mounted
  Radix root — and a note row passes `leading={null}` instead of a spacer span per row. Adding a per-row
  component, context or wrapper node costs 500 of whatever it is; measure before adding one.
- **Tree UI tests drive a stateful fake, not a stub table** (PR-12): `src/test/treeApi.ts` is a folder/note model
  that enforces the server's rules — sibling uniqueness (409), the cycle block (409), the emptiness gate (409
  `that folder is not empty` unless `?cascade=true`), the generated `new-file-…` name — and exposes
  `tree()/set()/failOnce()/hold()/created()`. `bootAuth(path, { user, tree })` installs it as the **`fallback`**
  of `fakeApi`, so a test fails loudly when the client asks for a route that does not exist (a `null` stub would
  hang instead), and `hold()` is what lets a test watch the optimistic paint before the failure arrives. A plain
  route stub is still correct for the auth forms: the fake is for the one surface whose rules are worth failing
  over.
- **Web tests boot the whole app against a stubbed `fetch`** (PR-08): `src/test/{setup.ts,fakeApi.ts,authHarness.tsx,renderApp.tsx}`
  — `renderApp(path)` is `main.tsx` with a memory history, `bootAuth(path, install)` adds the auth routes with a
  *mutable* session (so a sign-out really ends it), and `noReply: ['login']` is how a test says "nobody answers
  that". The install stubs answer the way a server does, not the way the client hopes: a successful `setup` makes
  `GET /api/auth/status` report `needsSetup: false` **only on the next read**, so a form that keeps its cached
  answer for `staleTime` fails a test instead of shipping. Assert on `callsTo(fake, path)` when the *request* is
  the point. Default env is `node`, so every DOM file needs
  `// @vitest-environment jsdom` on line 1; `@testing-library/jest-dom` is deliberately **not** a dependency —
  assert on `textContent`/`getAttribute`/`.value`. Server state is TanStack Query, routing is the router, and
  `src/lib/uiStore.ts` is the tiny persisted-UI box (`nt.`-prefixed `localStorage`); there is no global client
  store, and PR-12 added its keys there (`theme`, `sidebarCollapsed`, `treeCollapsed`, `editorMode` — the third a **sparse**
  `Set<folderId>` where a collapsed folder is a member and the root is always expanded, so a new folder is open
  and no empty folder costs a stored id) rather than inventing a fifth.
- **Autosave is one pure machine, and its in-flight snapshot is the contract** (PR-14): `apps/web/src/lib/autosave.ts`
  owns the note buffer (the editor renders `snapshot().buffer`) so a `VERSION_CONFLICT` can only ever be compared with
  **the exact request that went on the wire** — a retry re-sends those bytes and that `baseVersion`, never a fresh
  capture of the buffer, and an equal payload means "the write landed and the reply was lost": adopt the returned
  `version`, go `clean` or `dirty`, show no banner. Plain `CONFLICT` (a sibling-name clash, same 409) is never reacted
  to. **Nothing leaves while a reply is owed:** any flush arriving during a backoff — the debounce, the 10 s cap,
  `blur`, a note switch, an unmount, `Ctrl/Cmd+S` — re-sends that same request rather than capturing the buffer again,
  because newer text written against the abandoned `baseVersion` comes back as a `VERSION_CONFLICT` carrying *our own*
  earlier write (the phantom conflict this file exists to prevent) and would hand the spent retry budget back; such a
  flush only moves the replay earlier; a `Ctrl/Cmd+S` or `Retry` from the spent-budget `error` state is the
  one exception, because that row of §4 *is* a person deciding to try again — it re-funds the schedule and
  drops the stale failure, while a `blur` that lands there gets one more try and nothing else, and either
  way the message goes, since `saveStatusText` reads `failure` before `state` and would otherwise keep
  saying "Not saved — …" over a request that is on its way out. `adopt`/`keepMine`/`useServer` drop the owed replay, since each has just
  answered what the row holds. No second debounce window and no 10 s deadline is armed beside a scheduled replay,
  either, or §4's `1s,2s,4s,8s,30s` schedule stops being exact. And because `snapshot()` is cached with `notify()` the
  only thing that republishes it, **every** path that changes the buffer publishes — including the `stopped` and
  `conflict` paths, where an editor bound to `snapshot().buffer` would otherwise swallow the keystroke that woke it —
  while `dirty` keeps meaning "newer than the row", so undoing back to the saved text lands on `clean` instead of a
  pill reading `Unsaved changes` over a write that will never start.
  `features/notes/useAutosave.ts` is the only DOM-touching half — one machine per note id in a ref-`Map`, so a
  note switch runs the *outgoing* machine's cleanup and flushes the right buffer — and it installs `blur`,
  `visibilitychange`, `pagehide`, `beforeunload` and `Ctrl/Cmd+S`; `saveNow()` (the flag is a preference, not a
  disable-switch for saving) writes even with `settings.autosave === false`. The unload flush is
  `fetch(…, { keepalive: true })` with the ordinary CSRF header, and **`visibilitychange → hidden` uses that
  transport too** whenever the body fits **and nothing is owed** (a hidden trigger whose page survives the
  tab switch must not be the one that pre-empts a replay: the newest buffer on the old `baseVersion` comes
  back as a conflict about our own lost reply, on a page that is still open to show it). A closing tab hides
  *before* `pagehide`, so an ordinary `PUT` started on `hidden` would occupy rule 1, get aborted by the
  unload, and leave `pagehide` with nothing it may start — the keepalive path would then never run on a
  normal close, which is why the transport exists at all. §6's 60 KiB is a budget on the **request body**, measured
  with `contentWriteBytes` (`JSON.stringify({content, baseVersion})`), because escaping turns a 58 KiB buffer of
  quotes into a ~116 KiB body that `fetch` rejects before it leaves; `note.mutations.test.ts` pins the two-key shape
  that measure assumes. Over the budget nothing is attempted and the `beforeunload` guard — armed by exactly the
  negation of `unloadCarriesBuffer()`: clean, or the buffer leaving on `keepalive`, or `pagehide` still able to start
  it — is what protects the text, and an **ordinary** in-flight `PUT` never counts as carried, because the unload
  aborts it. **Never add `navigator.sendBeacon`:** it cannot set `X-CSRF-Token` (§6). The crash mirror is
  `lib/draft.ts` under `localStorage['note-draft:<id>']` — deliberately *not* a `uiStore` key, since it is a note body
  rather than a preference — and it is cleared only when it still holds the text being discarded, because the key is
  per-browser and tabs share it. That rule covers the *discard* button and the `404` "save as a new note" path too:
  the prompt does not lock the editor, so by the time either acts the mirror may hold a newer paragraph than the one
  being discarded or saved, and clearing it unconditionally would delete a crash fallback nobody has saved. `SaveStatus`/`ConflictBanner`/`DraftPrompt` in `components/editor` are allowed to say
  only what the machine knows: never `Saved` for a buffer that could not be flushed, and never a silent overwrite.
- **The editor is a textarea, the preview is a sanitiser, and the mode is CSS** (PR-13):
  `apps/web/src/routes/app/note.$noteId.tsx` (flat filename; the URL is `/app/note/$noteId`) is the page PR-12's
  stand-in index was waiting for, and it owns the wiring
  order rather than the behaviour — `useAutosave` per note id (`key={noteId}`), the buffer from `snapshot.buffer` and nothing
  else, the note's *facts* (`app-note-facts`) from whichever of `['note', id]` and `['tree', userId]` has the newer
  `updatedAt` (a rename bumps the tree row and never touches the note's `version`, which is the whole reason the header reads
  the tree cache: `note-title` is a **heading**, not a field — the tree owns rename and a second input writing that row is
  AGENTS' one-renderer bug). `components/editor/MarkdownEditor.tsx` is a `<textarea>`, deliberately: §5 named CodeMirror, and
  PR-14's contract (the buffer is one string owned by the machine; `blur`/`visibilitychange`/`pagehide` own the flush; PR-19's
  specs read the control with `toHaveValue`) is a contract about a *text control*, so a 60 KB editor library would have been
  bought to re-wrap the field that already worked — `lib/markdown.ts` is pure, transform-per-`data-testid`, surrogate-safe, and
  unit-tested (15 toolbar items — `toolbar-h1/h2/h3` are three buttons over one `heading(level)` factory — and 3 chords),
  and the DOM half is one `applyToElement` that writes through `execCommand` where
  the browser has one and through the **prototype's** `value` setter where it does not (React's own value tracker swallows a
  plain `element.value = x` + `input` pair, which would repaint the pane and never dirty the note).
  `PreviewPane.tsx` is `react-markdown` + `remark-gfm` + `rehype-sanitize` with **no `rehype-raw`, ever** — raw HTML in a note
  is not markup, `<script>`/`on*`/`javascript:` never reach a node, and the two `components` overrides name the attributes they
  set (`rel="noopener noreferrer"`) instead of spreading props, because they run *after* the sanitiser. Modes are
  `lib/editorMode.ts` (`split|write|preview`, persisted in `uiStore`, default from `matchMedia('(min-width: 1024px)')`) applied
  as `hidden` on both panes — **never a conditional mount**, which is what keeps the caret, the browser undo stack and the
  scroll-sync pair alive across a switch; the byte counter is `lib/note-size.ts` reading the contract's own caps (900 KiB warns,
  1 MiB is the server's), so no fixture near a megabyte is needed and the one DOM test that uses a real one is skipped under
  `VITEST_COVERAGE=1` like PR-12's absolute timing number. `Ctrl/Cmd+B/I/K` are bound **on the textarea only**, with
  `stopPropagation()` — that single call is PR-17's precedence rule (the editor wins `Ctrl/Cmd+K` while it has focus), so
  no *other component* may handle these chords; the one shell-wide `Ctrl/Cmd+K` is PR-17's
  `features/search/useSearchChord.ts`, a `document` listener in the **bubble phase** — the phase that call can beat — which
  additionally refuses to act while a text control has focus (see the PR-17 rule below); `Ctrl/Cmd+S` is not bound here
  (PR-14's document listener is the only owner). `useNavigationGuard.ts` blocks *client-side* navigation with `Save / Discard / Stay` and passes
  `enableBeforeUnload: false`, because the unload prompt is PR-14's and two owners of it is two prompts on a tab close.
  `test/treeApi.ts` now answers `GET /api/notes/:id` (row + `content`, from a body map the tree rows cannot see),
  `PUT /api/notes/:id/content` (optimistic lock: `200` with a bumped `version`, `404` for a gone row, `409
  VERSION_CONFLICT` carrying the row's content/version) and `POST /api/notes` (no name ⇒ generated
  `new-file-<msepoch>`), so the whole-app web tests can boot at a note URL and drive a *write*;
  `test/match-media.ts` answers the width query too. Two invariants that only exist across a file boundary, so they are
  named here once: **`useAutosave.saveAsNewNote` adopts the row it created** (`adopt(created.content,
  created.version)`) before its caller navigates — the machine that typed the text is `dirty` until something
  adopts, `dirty` is what PR-13's guard blocks on, and the `404` escape hatch is the one flow where the rescue
  *is* a navigation, so without the adopt the person who just saved their text is answered with "Save or
  discard?" over a note that no longer exists (`stopped` is deliberately not cleared: that row is gone and must
  never be written to again; `note-editor.test.tsx` clicks the banner and asserts the arrival). And
  **`lib/markdown.ts`'s task-list button only ticks in `'check'` mode** — `'add'` ("not every touched line has a
  box") leaves an existing box exactly as it is, marker and all, because a half-converted list is a person
  mid-edit and ticking their open item is the button deciding the work is done.

- **A note name is only ever as long as `lib/name.ts`** (PR-15): every name rule — the character set, the 120-char
  cap, `stripMd`/`withMd`, `uniquify`, the `new-file-<msepoch>.md` format — stays in `@note-taker/contracts`
  `names.ts`, and `apps/web/src/lib/name.ts` is the app's single import site for them (it re-exports the contract API
  and adds exactly three compositions: the field's error sentence, the prefill, and the request body's name). A
  component that restates a rule is the second authority PR-05 exists to prevent. In the new-note dialog the `.md`
  is a **sibling element, never a character**: the input's value is the editable name, so "the suffix cannot be
  edited or deleted" needs no `keydown` guard enumerating every way a character leaves a field — and the submitted
  name is `stripMd`'d anyway, because a pasted `report.md` is the one thing that can still get an extension into the
  value (`notes.name` is extension-free). Uniqueness is a **debounced read of `['tree', userId]`, with no extra
  endpoint**: a tab that has not fetched the tree simply has no opinion, which is why the `409 CONFLICT` — dialog
  stays open, text intact, the server's own sentence inline — is part of the feature. The created row enters the tree
  cache **on confirmation**, not on submit: `POST /api/notes` mints the UUIDv7, and an optimistic row with a
  client-invented id would put a `/app/note/<id>` link in the sidebar that 404s until the response lands.
  `NewNoteDialog.tsx` is driven by `useNewNoteDialog()` (`{ openFor, close, dialog }`), which is what PR-12's
  `TopBar`/`StatusBar`/tree-context-menu buttons call — those files are PR-12's, so PR-15 shipped the affordance and
  the three trigger shapes in `src/test/new-note-harness.tsx` rather than an app shell.
- **`Ctrl/Cmd+N` is bound by nothing, and a test proves it** (PR-15): Chromium opens a window/tab before any page
  handler sees the chord (Firefox/Edge reserve it likewise), so binding it would ship a shortcut that works in
  Firefox and silently does nothing in Chrome. `new-note-dialog.test.tsx` greps every non-test `.ts`/`.tsx` under
  `apps/web/src` for the chord and drives the key combination to show it opens, closes, and submits nothing.
  Keyboard users reach the dialog through its focusable buttons; a chord for it belongs with the palette backlog.
- **The caret after a create crosses the router through the cache** (PR-15): `openNoteInEditor()` marks
  `queryKeys.editorFocus` (`['editor-focus']`, holding the id this tab just created) and navigates, and
  PR-13's `routes/app/note.$noteId.tsx` asks `takesEditorFocus(client, noteId)` on mount. It is a **read, not a
  consume** — a one-shot take is eaten by the first pass of `main.tsx`'s `StrictMode` double mount, and a caret that
  only appears in production is the worse bug — and it is not a query parameter, because "created seconds ago" is a
  fact about the visit rather than about the note. The route exists (PR-13) and the call site is still
  `navigate({ href: noteEditorHref(id) })` — `to` is typed against the generated tree, so switching it is a
  deliberate edit, not a free one; `NOTE_EDITOR_PATH` is exported for that one-line swap, and the comment in
  `features/notes/open-note.ts` is the rule.
- **Search is two passes, and one documented asymmetry** (PR-11): `GET /api/search` answers metadata hits from SQL,
  which tests the *whole* corpus — `notes.repo.ts`'s `searchNotesByMetadata`, `ILIKE` on `lower(name)` and on every
  folder-name **segment** of the breadcrumb (not the joined path: `/` is a forbidden name character, so `a/b` should
  match nothing rather than every note under `a`), with `%`, `_` and `\` escaped by `likeContainsPattern()` so a
  search for `100%` means the discount — and body hits from `listRecentNotesForSearch`, which hands
  `services/search.service.ts` up to **500** of the caller's most recently updated notes *with their envelopes* so
  it can decrypt and match name, path and body. Both statements scope by `user_id`, so cross-user results are
  structurally impossible rather than filtered out, and the breadcrumb both of them join is
  `folders.repo.ts`'s `folderPathCte` — one walk, one definition of "this note's path", shared with `listFolderTree`.
  The window is the **scan bound**, not a page: `limit` cannot raise it (the contract caps results at 25, and the
  service re-bounds for a caller that reached it past the schema). The metadata statement has its own **row bound**
  too — at most 500 *matching* rows come back — and the only reason that can be said out loud is that the statement
  `order by name_matched DESC` **before** `content_updated_at DESC`: every name hit precedes every folder hit, so the
  cut lands on rows the endpoint would have ranked below the ones it kept, and the ≤25 it returns are the same 25
  whatever the bound allowed. Remove that tier term from the `ORDER BY` and 500 folder matches push an older name hit
  out before scoring ever sees it, which `notes.repo.int.test.ts` (statement level) and `search.service.int.test.ts`
  (a folder of 600 notes beside one old `work plan`) exist to catch. NFD accent folding (`foldKey`) runs **only in the
  in-process pass**, so `cafe` finds an in-window `café` and misses an out-of-window one; `docs/API.md` #21 states
  the rule, `search.service.int.test.ts` pins both halves (including the miss, so the gap cannot be "fixed" by a
  quiet `unaccent` — that is backlog PR-29's folded column). `score` is a **tier** (`name 2 > body-or-path 1`), with
  ties falling to `content_updated_at DESC` then `id`; a snippet is ≤120 **code points** of plaintext around the
  match — never a UTF-16 slice, which is how an emoji gets cut in half — and `''` when the match was not in a body.
  A note whose envelope will not open is **skipped from both passes**, its ids logged on the request's logger (the
  line the envelope's `x-request-id` points at), and the request still answers `200`: never `500`, never blank or
  garbage text standing in for an unreadable body. The one honest exception is an *out-of-window* corrupt body,
  which the metadata pass can name without ever decrypting it — that is the same fact as "search needs no key for
  names", and `search.service.int.test.ts` asserts the in-window half.

- **The address bar owns the search; the box only owns the keystrokes** (PR-17): `/app/search` reads its query out
  of `?q=` and never out of a `useState` — `features/search/search.queries.ts` keys `['search', userId, q]` (the id
  for the same reason the tree key carries it: results are rows of one account) and fetches the URL's value, so a
  pasted or reloaded link searches on the first render and a search is shareable by copying the address. The 250 ms
  debounce is on the **navigation** (`navigate({ to, search, replace: true })`), never on the `fetch`: debouncing
  the request would leave the URL lagging behind the box, which is two owners of one answer, and `replace` is what
  stops undo from walking back through `p`, `pl`, `pla`. A `written` ref tells this component's own URL write from
  somebody else's, and both directions need it — follow your own write and the box eats the text typed during the
  navigation, ignore an external one and the box shows a query that is no longer the one running (asserted both
  ways in `search-page.test.tsx`, including the back-from-a-result case). `routes/app/search.tsx`'s
  `validateSearch` never trims, truncates or refuses a length: the trim belongs to the request (`trimmedQuery` is
  both the key and the wire, so `plan` and `plan  ` are one entry) and to the server, and the length rule is the
  server's, so a `?q=` over `SEARCH_QUERY_MAX_LENGTH` has to reach the server and open the **error** state rather
  than a redirect or a silent "no results" — and the sentence it shows is the envelope's `details[]` entry naming
  `q`, not the top-level `message`: `API_ERROR_MESSAGES.VALIDATION` is a *constant* ('the request body is not
  valid', shared with every body error, so it cannot name a field), which is why `searchFailureMessage` reads the
  detail the way PR-07's credential forms read theirs (`fieldErrorsFromDetails`). Do not "simplify" that back to
  `failureMessage()`, and do not fix a fake by moving the specific words to the top level: `test/searchApi.ts`
  answers by parsing with `searchQuerySchema` itself and mapping the issues as `error-handler.ts`'s `detailsFrom()`
  does, so a fake cannot invent a sentence the endpoint does not send. What `validateSearch` *does* do is turn a
  scalar back into the string the route promised, because the router's default codec is JSON: the app's own writes
  are quoted (`?q=%222024%22`) but a hand-typed or bookmarked `?q=2024` arrives as the **number**, and a year is a
  word somebody searches for — dropping it answers a shareable link with the empty state, and passing it on is a
  `TypeError` on `trim`. Blank is the exception the UI owns —
  `searchQuerySchema` refuses a blank `q`, so a blank query is never sent at all and `search-empty` is a state and
  not a failure. §6's three states are `search-empty` / `search-no-results` / `search-error` (with
  `search-loading` for the in-flight one), and PR-16's rule applies to a list exactly as it applies to a form:
  gate on `isError && !data`, and render a failed background refresh as `search-refresh-error` **beside** the rows
  it did not remove. A result opens a note through the layout's `openNote` (handed down as a prop, because
  `features/**` imports nothing from `routes/**`), so a search row and a sidebar row go through one door.
- **A snippet is text, and the highlight is a split of it, never a string of markup** (PR-17):
  `features/search/highlight.ts` is pure and returns `{ text, matched, at }` segments; `search-results.tsx` renders
  them as React children (`<mark>` for a match, a bare string otherwise) and there is no `dangerouslySetInnerHTML`
  anywhere in the feature, because a snippet is up to 120 code points of **somebody's note body** and Markdown
  notes contain HTML. The splitter's match rule is the server's in-process rule, not a narrower one: whole trimmed
  query, substring, case- and accent-folded per **code point** (`foldChar` is `foldKey`'s three steps, in that
  order, on one character — NFD and the mark-strip before the case fold, so `İ` lands on `i` instead of the
  two-unit `i̇` `toLowerCase()` alone would return, and an index stays an index). Segments are keyed by `at`, not by
  the map index, because the first match moves on every keystroke and every segment behind it changes name with
  it. An empty query or unmatched text comes back as one plain segment (and empty text as none), which is why the
  component has no "no match" case to keep correct.
- **The list's keyboard answers to the caret, and `Enter` means "now"** (PR-17): ↑ ↓ move *DOM focus* (no combobox,
  no `aria-activedescendant`), so the input's `onFocus` clears the active row. That is not cosmetic: the row index
  is a position, and a caret moved by `Shift+Tab`, a click, or a browser restoring focus makes an index left over
  from the arrows a lie — `Enter` in the box answers as if a row were still active, and `↓` starts from a row
  nobody is on (one row and the same-value `setState` never re-focuses anything, so the key appears dead). The
  second rule is about the debounce: the rows on screen belong to `?q=`, which lags the keystrokes, so `Enter`
  while the box and the address bar disagree spends the pending write and runs **that** search immediately instead
  of opening the top hit of the shorter query (whose rows may not contain one answer to the longer text); once the
  two agree, `Enter` opens the top-ranked hit, because the ranking is the server's (§9.2 #21).
- **A search entry is invalidated with the tree, not on its own** (PR-17): `['search', userId, q]` carries the
  client's 30 s of freshness, and every mutation that changes what the corpus says — `tree.mutations.ts` (rename,
  move, delete), `new-note.ts`, `note.mutations.ts`'s `syncSavedNote`, `useAutosave.ts`'s `saveAsNewNote` — calls
  `invalidateSearches()` (`lib/queryClient.ts`) beside its own tree invalidation, by prefix because a rename is a
  fact about every query rather than about one `q`. React Query's default re-reads only what is on screen and marks
  the rest, and `'none'` — mark, do not re-read — is what the two paths that land every debounce window pass
  (autosave's save, a create from a dialog still open), which is the same discount those paths already pay for the
  tree. A new mutation path that skips this is a stale name, a snippet quoting a paragraph that no longer exists,
  or a row that 404s on click, for up to 30 s; `queryClient.test.ts` pins both discounts and
  `search-page.test.tsx` proves the user-visible half by renaming a note from the sidebar **while the list is
  showing it**.
- **`Ctrl/Cmd+K` is editor-scoped against shell-scoped, and both directions are asserted** (PR-17): the chord
  focuses `TopBar`'s search **link** (a command palette is backlog PR-26, so the chord is one link and the `Enter`
  after it), and it never takes the caret out of a note. Two mechanisms, deliberately: PR-13's `stopPropagation()`
  means the editor's own keydown never reaches `document`, and `features/search/useSearchChord.ts` also refuses to
  act while the focused element matches `textarea, input, select, [contenteditable="true"], [role="textbox"]` — a
  CSS question rather than an import of the editor, so the rule does not have to be rewritten the day the buffer
  stops being a textarea, and it covers the rename field and the search box too. `search-chord.test.tsx` asserts the
  pair (buffer changed and focus stayed / focus moved and buffer did not), including the case where the event
  arrives at `document.body` while the editor holds the caret, which is the shape that only the second mechanism
  can catch. The listener is a `document` listener in the **bubble** phase for that reason: a capture-phase
  listener would beat the editor and re-create the bug.
- **`test/searchApi.ts` is a model, and `bootAuth` grew `routes` to reach it** (PR-17): the search fake answers
  `GET /api/search` from the *same* `TreeServer` the tree routes answer from — the notes, the folders and the note
  bodies (`TreeServer.noteContent`) — applying the endpoint's own rules (the trimmed query as a substring, name
  hits ranked above content hits, `folderPath` `/`-joined and `""` at the root, `snippet` a code-point window of
  the plaintext and `""` when the match was not in a body, ≤25 rows, and the real `400 VALIDATION` envelope for
  the queries `searchQuerySchema` refuses — built by parsing with that schema and mapping its issues, which is what
  makes the over-long-query error state testable instead of asserted).
  A table of literal results would let a client test pass while the client asked for the wrong notes, ranked them
  itself, or drew a breadcrumb from the wrong place. `Installation.routes` is how a boot gets it
  (`{ 'GET /api/search': search.stub }`, keyed without a query string because `fakeApi` keys by path), the entry
  wins over the auth stubs and the tree model, and a missing entry still answers the `no stub` 500 — so a test that
  lands on `/app/search` without meaning to says so rather than succeeding on a guess.
