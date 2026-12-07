# ADR-0005 — One pnpm workspace, one shared contract package, one serving port, one image

## Status

Accepted (decided during MVP planning; recorded here by PR-20). Implemented by PR-01 (workspace, tooling, boot
guard), PR-05 (`packages/contracts`), PR-12 (the SPA served from the API's port) and PR-18 (the image). Not
superseded.

## Context

The README's third requirement was *"Built in a sensible, modern framework, using the proper standard
structures and packages"*, with a stated preference for node / react / tailwind / tanstack / zod / psql +
drizzle — a stack whose client and server halves both need to agree on every payload. The fourth requirement was
*"a simple, lightweight web app, which can be easily self hosted and assigned to a port"*.

That produced four coupled questions:

* Where does a **payload shape** live so the browser and the API cannot disagree about it at runtime?
* How are the two build artifacts **assembled** so a self-host is one command and not a deployment guide?
* How many **ports** does the product have? (A "port you are assigned" is one answer, and a split
  API-on-3000/SPA-on-8080 story is not one answer.)
* What makes the **type-level** agreement survive into CI, where there is no IDE?

## Decision

**One pnpm workspace containing `apps/server`, `apps/web` and `packages/contracts`; every HTTP payload shape
lives in `packages/contracts`; the API process serves the built SPA, so one port is the whole product; and the
image is a single multi-stage build that compiles the workspace inside itself.**

* **Workspace.** `pnpm-workspace.yaml` (`apps/*`, `packages/*`), pnpm pinned by `packageManager`
  (`pnpm@12.3.4`), Node 22 pinned by `.nvmrc` and by `engines`, CI installing with
  `pnpm install --frozen-lockfile`. Biome does lint+format+import-sorting; `tsc --noEmit` does types. The
  strictness flags are in `tsconfig.base.json` (`strict`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `verbatimModuleSyntax`) and are only ever tightened.
* **The contract is a package, imported by both apps.** `packages/contracts` holds `routes.ts` (every path, as
  constants and functions), the Zod schemas for every body/query/response, the error-envelope contract
  (`API_ERROR_CODES`, `apiErrorCodeForStatus`, the code↔status table) and the name rules (`names.ts`). The typed
  client is **not** in the package — it lives with the browser (`apps/web/src/lib/api.ts`), because it needs
  `fetch`, cookies and a redirect hook, and the server has no use for it. It is resolved **from its `dist`** — `exports` → `./dist`, no `paths` mapping, no Vitest
  alias, no `development` export condition — so dev, CI, both test suites and the production image resolve it the
  same way. `pnpm build:packages` therefore runs before `typecheck`, `test` and `coverage` everywhere.
* **One serving port.** `apps/server/src/plugins/static-spa.ts` registers `@fastify/static` over
  `apps/web/dist` **only when that directory holds an `index.html`**, last in `buildApp()`, with a
  `wildcard: false` fallback over `SPA_SHELL_ROUTES` (`/app` + its subtree, `/login`, `/setup`, `/signup`).
  `pnpm dev` still runs two processes (Vite on 5173 proxying `/api`) because hot reload is a development
  affordance, not a deployment shape.
* **One image.** `docker/Dockerfile` is four stages: install → **build inside the image** (the copied `dist`
  directories are removed and the root `pnpm build` is run there) → `pnpm deploy --prod` prune →
  `node:22-slim` runtime that copies `node_modules`, `apps/server/{package.json,dist,migrations}` and
  `apps/web/dist`, bakes `ENV NODE_ENV=production`, runs `USER node`, `EXPOSE 3000`, and healthchecks with
  Node's own `fetch`. `docker/compose.yml` publishes exactly one port and the database publishes nothing.
  `docker/entrypoint.sh` is `exec node apps/server/dist/index.js` and nothing else — env checking and migrations
  happen inside the compiled process, before the port is bound.

## Consequences

**Bought:**

* **Contract drift stops being a runtime event.** A path or field renamed in `packages/contracts` stops
  compiling in an app that missed the rename. The e2e unit-test pair `packages/contracts/src/routes.test.ts`
  exists to keep the route table honest, and `docs/API.md` is its prose half, changed in the same PR by rule.
* **`json({ schema })` on the client re-checks a response body** against the schema it names, so "the server
  changed shape" is a client-side failure at the boundary rather than a `undefined is not an object` three
  components later.
* **Self-hosting is one command with one artifact** (`docs/DEPLOY.md` §2), the migration history ships inside the
  image, and the operator scripts ship there too — `apps/server/dist/scripts/*.js` is why the rotation script
  lives under `apps/server/src/scripts/` rather than in a root `scripts/`.
* **A host with no web build still boots** and still answers `/api/*`: "no build yet" is an observable state
  (`{ served, root }` from the plugin) rather than a crash, which is what keeps the API test suite free of
  `vite build`.

**Paid, deliberately:**

* **`pnpm build:packages` is load-bearing.** Delete `packages/contracts/dist` and both apps stop resolving it —
  that is the proof the step is not a no-op, and it is why every CI job that typechecks or tests runs it as its
  first step. While iterating on contracts, a fourth terminal watching the build
  (`pnpm --filter @note-taker/contracts build -- --watch`) is the workflow.
* **A cross-workspace dependency has to be declared twice.** pnpm does not expose one workspace's dependencies
  to another, which is why `apps/web/e2e/db.ts` reads the database through `postgres` as a devDependency of
  `apps/web` at the version `apps/server` pins — the assertion must not drift onto a second driver.
* **Five CI jobs, and some of them rebuild the same things** (`build:packages` in each; CI jobs are separate
  runners with separate checkouts, so nothing `build` produces can be reused by `unit`). The alternative — one
  job — trades a few minutes for "which gate broke?".
* **The image builds the workspace inside itself**, so a build needs no host toolchain and a stale host `dist`
  cannot be baked by accident (`.dockerignore` anchors `**/node_modules` and `**/dist` at the context root, and
  the Dockerfile's `rm -rf` of the dist dirs is the second line of defence). It costs build minutes: the
  workspace is installed twice, once with dev dependencies to build and once without to run.
* **The SPA shell list is server-side knowledge.** `SPA_SHELL_ROUTES` is a copy of the client's top-level route
  surface, and a new top-level route is a change to both (or its reload answers a JSON envelope in a browser
  tab). A new *child* of `/app` needs nothing there.
* **Hotspots are merge-conflict magnets by construction** — `apps/server/src/app.ts` (route registration), the
  root `package.json`, `apps/server/src/db/schema.ts`, `apps/web/components/ui/*`,
  `apps/web/src/styles/globals.css`. The convention is add-only edits there, one route module per PR.

## Alternatives rejected

* **Separate repositories for client and server.** Rejected because the shared type would have to become a
  published package with a release cycle, and until it does the drift is invisible until runtime — which is the
  exact failure the contract package exists to make a compile error. It also splits CI into two pipelines that
  cannot assert the pair still composes, and makes "run the whole thing locally" a two-checkout instruction.
* **One app folder with the server importing the client's source.** Rejected: the client would be compiled by
  the server's `tsc`, the editor's fast path would rebuild the API, and there would be no boundary at which to
  say "this shape is shared" as opposed to "this is a server file the client happens to import".
* **`paths`/alias mapping for `@note-taker/contracts` instead of building it.** Rejected because it makes
  resolution environment-dependent: dev would read `src`, the image would read `dist`, and only one of those
  would be exercised in a given place. `docker/`'s pruned install must carry the **compiled** package, and CI
  asserts that with Node's own resolver rather than trusting a mapping.
* **Turborepo/Nx orchestration over the workspace.** Rejected as unearned: four packages, and the root scripts
  (`pnpm -r --parallel --filter './apps/**' dev`, `pnpm -r test`) do the scheduling. Nothing here is cached, so
  nothing here can be cached wrongly.
* **Two images (API + web) behind a reverse proxy, or nginx serving the SPA.** Rejected against the README's own
  wording: "assigned to a port" is one port. It would also add a service whose only job is to know a filesystem
  layout, and a second thing to upgrade out of step with the first.
* **Next.js / SSR** (plan §5): rejected because SSR complicates one-container serving and this is a private,
  authenticated, same-origin app with no SEO requirement.

## As built

| Concern | Where |
| --- | --- |
| Workspace & pins | `pnpm-workspace.yaml`, `packageManager`/`engines` in root `package.json`, `.nvmrc`, `tsconfig.base.json` |
| The contract package | `packages/contracts/src/{routes,api-envelope,names,*schemas}.ts`, `index.ts`; its `exports` → `./dist` |
| Resolution from `dist` | every CI job's first step (`pnpm build:packages`); `AGENTS.md` states the rule and the proof |
| One port | `apps/server/src/plugins/static-spa.ts` (`SPA_SHELL_ROUTES`, `defaultWebDistRoot`), registered last in `buildApp()` |
| One image | `docker/Dockerfile` (four stages), `docker/compose.yml` (one published port, `db` unpublished), `docker/entrypoint.sh` |
| The five CI jobs | `.github/workflows/CI.yml` (`quality`, `unit`, `integration`, `build`, `e2e`) |
| Tests | `packages/contracts/src/routes.test.ts`, `apps/server/src/plugins/static-spa.test.ts`, `apps/server/src/app.test.ts`, the `build` job's `compose config` + `docker build` steps |
| The prose | [`../ARCHITECTURE.md`](../ARCHITECTURE.md) §2–§3, [`../DEPLOY.md`](../DEPLOY.md) §1–§2, [`../../AGENTS.md`](../../AGENTS.md) (commands, layout conventions) |
