# Architecture (as built)

What this repository is **actually** made of, at the commit that ships the MVP. It is deliberately not a copy of
[`docs/plans/mvp/MVP-FULL-PLAN.md`](plans/mvp/MVP-FULL-PLAN.md): the plan is the historical record of decisions,
this file is the map of the code, and §8 lists every place where the two disagree.

Audience-specific docs, in the order a newcomer wants them:

| If you want to … | Read |
| --- | --- |
| run the app locally, or deploy it | [`../README.md`](../README.md), then [`DEPLOY.md`](DEPLOY.md) |
| call the API | [`API.md`](API.md) (and `packages/contracts`, the machine-readable half) |
| change a table, an index or a constraint | [`DATA-MODEL.md`](DATA-MODEL.md) — start there, it is the schema's contract |
| know **why** a choice was made | [`adr/`](adr/README.md) — five records, one per open question the original README left |
| work on the code | [`../AGENTS.md`](../AGENTS.md) — commands, layout conventions, the invariants not to break |

---

## 1. Processes, and the order a process boots in

**Production is one Node process.** It serves the JSON API and the built SPA on one port, and it owns its own
schema migration. `docker/entrypoint.sh` is `exec node apps/server/dist/index.js` and nothing else: no `pnpm`, no
`tsx`, no `.ts` execution, because the runtime image contains no toolchain.

The boot order in `apps/server/src/index.ts` is a contract, and every later host entry point (the seed, the
rotation script, the password reset, Vitest's integration setup, `drizzle.config.ts`) reuses the same shape:

| Step | Call | Why it is where it is |
| --- | --- | --- |
| 1 | `loadDevEnvFile()` | Loads the repo-root `.env` into `process.env` **only** when the *process* `NODE_ENV` is `development`/`test`. In `production` it is a no-op by design: a deployed container must be configured by its environment, not by a file it happens to be able to read. |
| 2 | `parseEnv()` | The boot guard (`apps/server/src/env.ts`). Fails with a **list** of every problem, before anything else can happen. `NODE_ENV` is required and never defaulted; the production invariants (key present, `SESSION_TTL_DAYS ≤ 365`, `SECURE_COOKIES` behind a proxy) are checked here. |
| 3 | `createLogger()` | pino, level from `LOG_LEVEL`. Nothing before this line may need a logger, because there may be no valid configuration to build one from. |
| 4 | `migrateDatabase()` | Applies the committed history in `apps/server/migrations/` **before `listen()`**, and logs `{ migrations: { total, applied, folder } }`. A failure here exits non-zero with the port still unbound, which is what makes the container's `healthy` status mean something and what makes an upgrade rollback-able. |
| 5 | `buildApp({ env, logger, db, checkDb })` | Registers everything (below). Passing `db` is what turns the authenticated routes on: an instance without a pool is a valid, smaller instance that serves `/api/health` and the error envelope, which is what every unit test and the probe of a not-yet-started database use. |
| 6 | `app.listen({ host, port })` | Binds last. Every failure above happens with no port bound. |
| 7 | `SIGTERM`/`SIGINT` → `app.close()` → pool closed | Graceful shutdown; a second signal exits immediately, because the first one hit something that would not finish. |

Two consequences people are routinely surprised by, both deliberate:

* **There is no `db:migrate` step in the container** and no migration sidecar. `pnpm db:migrate` exists for
  development (`drizzle-kit`), and the same runner ships inside the app.
* **Dev is two processes** — `tsx watch` on the API and Vite on `:5173` proxying `/api`. That is a hot-reload
  affordance, not a deployment shape (ADR-0005).

---

## 2. Repository layout, and the conventions that keep it honest

```
apps/server        Fastify 5 API. src/{routes,services,db,repositories,crypto,auth,http,plugins,scripts}
apps/web           React 19 SPA. src/{routes,components,features,lib,test}, plus e2e/ (Playwright)
packages/contracts Shared Zod DTOs, the error envelope, the route table, the name rules — imported by both apps
docker/            Dockerfile (4 stages), compose.yml (prod, one port), compose.dev.yml (Postgres only), entrypoint.sh
docs/              API.md, DATA-MODEL.md, DEPLOY.md, NAME-RULES.md, ARCHITECTURE.md (here), adr/
docs/plans/mvp/    MVP-FULL-PLAN.md (historical) + MVP-01…MVP-20 briefs + README.md index
scripts/           Dev/CI-only root scripts: generate-keys.ts, check-env.ts, fixtures/
```

The conventions that make the layout predictable, each of which is load-bearing rather than stylistic:

* **`newId()` in `apps/server/src/db/ids.ts` is the only id generator.** UUIDv7 (`uuid`'s `v7`); the package the
  plan named (`@uuidjs/uuid-v7`) does not exist on the registry, and `docs/DATA-MODEL.md` §8 records the
  substitution. `gen_random_uuid()` stays unused.
* **A DB-backed test is `.int.test.ts` and nothing else.** The unit Vitest configs exclude that suffix;
  `apps/server/vitest.integration.config.ts` includes nothing but it, is the only config that reads a DSN, and
  runs its files one at a time against one truncated database. Concurrency *inside* a test is deliberate — that
  is how the optimistic-locking race is proven.
* **Route modules are one per resource and registered in `app.ts`.** `apps/server/src/app.ts` is a hotspot:
  add-only edits, and a route PR that needs a new error mapping adds a case to `mapError()` rather than
  registering a second error handler.
* **Anything a UI test asserts has a `data-testid`.** Specs select through hooks, never structure; a missing hook
  gets added in the PR that needs it (`apps/web/e2e/*` is the consumer of the rule).
* **`@note-taker/contracts` resolves from its `dist`** — no `paths` mapping, no alias, no `development` export
  condition — so `pnpm build:packages` precedes `typecheck`, `test` and `coverage` in every environment, CI
  included.
* **Prose and markup are not auto-formatted.** Biome formats code; `AGENTS.md`, `docs/**` and `*.yml` stay
  byte-for-byte as written, which is what keeps a docs change from becoming a 400-line whitespace diff.

---

## 3. The request path (server)

```
request ──▶ onRequest: CSRF guard (app-wide hook)          ← a mutation without X-CSRF-Token dies here (403)
         ──▶ preHandler: guard.requireAuth / requireOwner   ← session lookup by sha256(token); 401
         ──▶ handler: schema.parse(body|query)              ← Zod, from packages/contracts; ZodError → 400 VALIDATION
         ──▶ service (domain rules, transactions, 4xx choices)
         ──▶ repository (Drizzle; `user_id` in every WHERE)
         ──▶ Postgres
         ◀── reply, or the one error handler: plugins/error-handler.ts → §9.1 envelope
```

Ordering details that are easy to break and are asserted by tests:

* `@fastify/cookie` is registered **before** the CSRF hook adds its `onRequest`, because Fastify runs root
  `onRequest` hooks in registration order and the CSRF decision reads `request.cookies`. Get it the other way
  round and every mutation is refused for a cookie the request never got to parse.
* Because CSRF runs first, **`401` means "the token half was fine; the session is not"**, and the SPA relies on
  that to choose between refresh-and-replay (`403`) and route-to-sign-in (`401`).
* Validation is `schema.parse()` inside the handler with the resulting `ZodError` reaching `mapError()` — no
  `fastify-type-provider-zod`, because no route declares a response schema for the type provider to earn its keep.
* **`mapError()` is the only place a status is chosen.** Postgres `23505`/`40001`/`40P01` → `CONFLICT`/409,
  `23503` → `NOT_FOUND`/404, an `EnvelopeError` → `INTERNAL`/500 with the note id in the log; a bare `Error` at
  the transport is a bug in the route that threw it.
* `registerStaticSpa()` runs **last** in `buildApp()`, so a route-shape conflict fails against the API's own
  routes rather than silently swallowing one of them, and `/api/*` is never in the SPA fallback's business.

---

## 4. The data edge: tenancy, encryption, and a tree that cannot be corrupted

Three rules that come up in every server PR. (The schema's own contract is
[`DATA-MODEL.md`](DATA-MODEL.md); ADR-0001 and ADR-0002 are the decisions behind these.)

**Tenancy, and the oracle rule.** `user_id` is a column on every user-owned table and is in every repository
function's `WHERE`. A row that is not yours reads as *absent*, which the service renders as `404 NOT_FOUND` —
never `403 FORBIDDEN`, which would confirm the id exists. The rule extends to ids **inside** request bodies: a
`folderId`/`parentId` in a `POST`/`PATCH` is resolved with `folderById`/`noteById` scoped to the caller *before*
anything is written, so another user's id is a `404` and not a `500` from a `23503`. A `500` for someone else's
uuid next to a `404` for a made-up one is an existence oracle, and that is the sentence the tests exist to
prevent (`routes/cross-user.int.test.ts`).

**The encryption boundary.** `crypto/envelope.ts` is the only code that sees a key or plaintext:
`aes-256-gcm`, a fresh 12-byte IV per write, the 16-byte tag **appended** to the ciphertext (`content_cipher` is
one `bytea`), AAD `note:<uuid>`, and `key_version` taken from `NOTE_ENCRYPTION_KEY_VERSION` rather than chosen by
the writer. `services/note.service.ts` is its only application caller; `notes.repo.ts` stores the
`(cipher, iv, keyVersion)` triple it is handed and never sees plaintext or a key, which is why its tests insert
fixed blobs and nothing above the service layer can branch on crypto. Every failure mode — flipped byte, foreign
key, wrong AAD, unknown `key_version` — throws `EnvelopeError` and answers `500` with the generic message, because
the one body a client must never receive for a note it cannot read is `content: ""`.

**The tree safety model.** Folder `create`/`rename`/`move`/`delete` each run in one transaction that starts with
`takeFolderMoveLock(userId)` — `pg_advisory_xact_lock(hashtext('folder_move'), hashtext(user_id::text))`, i.e.
**one lock per user** — and only then runs `isDescendantOrSelf()` and the depth arithmetic. Row locks on the two
affected folders are not enough: two moves of disjoint pairs (`X→Y`, `Z→W`) each pass their own ancestor walk and
commit a four-node cycle. Both interleavings are asserted in `services/folder.service.int.test.ts`.

* **Depth** is arithmetic on two walks: a create compares `folderDepth(parent)` against
  `FOLDER_MAX_DEPTH` (`99` in `packages/contracts/src/folders.schemas.ts`: depths 0…99, i.e. the 100-level cap the
  prose quotes) and `fitsWithinFolderDepth()` decides it; a move compares `folderDepth(destination) + 1 +
  folderSubtreeHeight(moving)`, the second term being the longest path *below* the folder being moved. Over the
  cap is `400 VALIDATION` naming the cap and the depth it would have produced; nothing is ever truncated, and a
  note can never produce that error because notes are leaves.
* **Emptiness on delete** is gated by `lockFolderRow()` (`SELECT … FOR UPDATE`, which answers the ownership
  question with `404` in the same statement) **before** `countChildren()`/`countNotesInFolder()`. A note `INSERT`
  takes the `KEY SHARE` on the folder row that every foreign-key insert takes, so counting first can answer
  "empty" about a folder someone is writing into — a `204` for a delete that then cascades over a note whose
  `POST` returned `201`.
* **Generated names never lose a race.** A unique violation on a server-generated `new-file-<msepoch>` name is
  re-picked with a fresh read (`GENERATED_NAME_ATTEMPTS`) rather than answered `409` with a stranger's id; a name
  the client typed still clashes on purpose.
* **Search is two passes, because bodies are ciphertext.** `GET /api/search` (`routes/search.routes.ts` →
  `services/search.service.ts`) takes metadata hits from SQL — `searchNotesByMetadata`, `ILIKE` on `lower(name)` and
  on each folder-name *segment* of the breadcrumb (the `/`-joined path is a projection, and `/` is a forbidden name
  character), with `%`, `_` and `\` escaped — and then decrypts up to 500 of the caller's most recently updated notes
  (`listRecentNotesForSearch`, via `openNoteByIds`) for the body pass. Both statements are scoped by `user_id` inside
  the repository, and both join `folders.repo.ts`'s `folderPathCte`, so the path is the same projection `GET /api/tree`
  returns rather than a third implementation. Ordering is name-hit › body-hit › recency, `limit` bounds the *matching
  rows* (which is the only reason the 500-row cap on the second pass cannot silently reorder the ≤25 you are shown),
  and a note whose envelope fails to authenticate is **skipped with its id logged** — never a `500`, never blank
  content, and never a hole in the result set that a client could mistake for a deleted note.

---

## 5. The client: routes, state, and what is actually mounted

| Route (file-based, TanStack Router) | Status | What it is |
| --- | --- | --- |
| `routes/__root.tsx` | built | Providers + a bare `<Outlet/>`. Its `beforeLoad` runs `guardNavigation(pathname)` once for every URL; it owns **no furniture** (a `pathname` branch here is the mistake this file exists to make impossible). |
| `routes/_auth.tsx` (pathless) + `_auth/{login,setup,signup}.tsx` | built | The centered column, wordmark and theme toggle the three credential pages want. Paths stay `/login`, `/setup`, `/signup`. |
| `routes/app/route.tsx` | built | The `/app` layout: `AppShell` + `Sidebar` + `StatusBar`, the subtree guard (`isAppPath`), the single `['tree', userId]` query, `AppContext`, and `SettingsEffects`. |
| `routes/app/index.tsx` | built | Recent notes — recency derived from the tree response by `recentNotes()` (`contentUpdatedAt`, newest first; there is no recency endpoint) — and the empty state. Its note summary moved to the note page when PR-13 landed. |
| `routes/app/settings.tsx` | built | Autosave toggle, theme, change-password, sign-out-everywhere (`features/settings/*`). |
| `routes/app/note.$noteId.tsx` | built | PR-13's editor page — flat filename, **not** a `note/` directory. `EditorPane` + `EditorToolbar` + `PreviewPane`, one `useAutosave` per note id (`key={noteId}`), `useNavigationGuard` for client-side navigation. `ADR-0003`. |
| `routes/app/search.tsx` | built | PR-17's search page. The query lives in the URL (`?q=`, shareable and reload-stable); `features/search/*` owns the box, the list, the highlighting and the chord. |

**State has exactly three homes.** Server state is TanStack Query (`queryKeys` in
`apps/web/src/lib/queryClient.ts` — auth, `['tree', userId]`, `['note', id]`, `['search', userId, q]`);
routing is the router; `src/lib/uiStore.ts` is the tiny persisted-UI box (`nt.`-prefixed `localStorage`:
`theme`, `sidebarCollapsed`, `treeCollapsed`, `editorMode` — the middle two of the first three being a **sparse**
set of collapsed folder ids and a sidebar flag). There is no global client store. The crash mirror for an unsaved
buffer (`lib/draft.ts`, `localStorage['note-draft:<id>']`) is deliberately **not** a `uiStore` key: it is a note
body, not a preference.

**Guards.** `decideNavigation` in `features/auth/session.tsx` is the auth decision table (plan §4) as a pure
function; a page never redirects. The guard failing is not an error: a dead API reads "signed out, nothing installed", which lands on
`/login`, the one page that can then explain the dead network by trying. A screen gates its error state on
`isError && !hasData`, never on `isError` alone, because a failed background refetch keeps its data.

**The autosave engine (`lib/autosave.ts` + `features/notes/useAutosave.ts`).** Built by PR-14 and mounted by
PR-13's note page; `src/test/editor-harness.tsx` survives as the stand-in the DOM tests use to assert the *flag*
contract. It is the sharpest piece of state management in the repo, and the API contract assumes it:

* Six states — `clean · dirty · saving · retrying · conflict · error` — published through one cached
  `snapshot()`; `failure` is a separate channel and is read **before** `state`, because "Not saved — the server
  is down" has to survive the arrival of a live request.
* The machine **owns the buffer** the editor renders, which is what makes the conflict rule sound: a
  `409 VERSION_CONFLICT` is compared against the exact bytes that went on the wire. Equal means "the write landed
  and only the reply was lost" — adopt `data.version`, show no banner; different means a real second writer and
  becomes the conflict UI. A plain `CONFLICT` (a sibling-name clash, same 409) is never reacted to.
* **Nothing leaves while a reply is owed.** Any flush arriving during a backoff — the 1200 ms debounce, the 10 s
  force-flush, `blur`, a note switch, an unmount, `Ctrl/Cmd+S` — re-sends the owed request rather than capturing
  newer text against a stale `baseVersion`, because that reply would carry *our own* earlier write back as a
  phantom conflict. `Ctrl/Cmd+S` or *Retry* from the spent-budget `error` state is the one flush that re-funds the
  `1s,2s,4s,8s,30s` schedule.
* **The unload pair.** `visibilitychange → hidden` and `pagehide` both use `fetch(…, { keepalive: true })` with
  the ordinary CSRF header, and hidden first — a closing tab hides *before* `pagehide`, and an ordinary request
  started there is aborted by the unload. For `hidden` the keepalive path is used only when nothing is owed,
  because a tab switch's page survives to read the answer. The budget is **60 KiB of request body**, measured by
  `contentWriteBytes()` on `JSON.stringify({ content, baseVersion })` — JSON escaping turns a 58 KiB buffer of
  quotes into a ~116 KiB body the browser rejects before it leaves. Over the budget nothing is attempted and the
  dirty-guard prompt (armed by the exact negation of `unloadCarriesBuffer()`) is what protects the text.
  **`navigator.sendBeacon` was rejected because it cannot set `X-CSRF-Token`** (ADR-0004's CSRF rule), which is
  the entire reason the `keepalive` transport exists.
* `features/notes/useAutosave.ts` is the only DOM-touching half: one machine per note id in a ref-`Map`, so a note
  switch runs the *outgoing* machine's cleanup and flushes the right buffer. `saveNow()` writes even when
  `settings.autosave === false` — the flag is a preference, not a disable-switch for saving.

**The tree is selectors, not components.** `features/tree/tree.selectors.ts` owns the comparator, the nesting
(orphans hoisted, cycles rendered as non-folders), the visible flatten with its indent arithmetic, the descendant
set (illegal-move pruning and the count a delete warning owes), breadcrumbs and `recentNotes`.
`tree.mutations.ts` imports `moveIsBlocked` from that same module, so **an illegal move is refused before
`fetch`** — the server stays the authority and still answers 409. Optimistic writes are `onMutate` handlers on
`['tree', userId]` that return the *same* object when the id is not in the cache, which is what makes a rollback
over live data a no-op instead of an invented row. `FolderTree.test.tsx` holds the 500-node sidebar to a measured
render budget; the cost is DOM nodes, so a row is a plain `<div>` and a closed row menu is a called function
rather than a mounted Radix root.

---

## 6. The keyboard map

| Chord | Scope | Implemented? |
| --- | --- | --- |
| `↑` `↓` | move the roving focus through the visible tree rows | yes (`components/tree/FolderTree.tsx`) |
| `←` `→` | collapse / expand and enter a folder | yes |
| `Enter` | open the focused row (a note selects it into `AppContext`; a folder toggles) | yes |
| `F2` | rename the focused row (inline field, `<row>-<field>` and `<field>-error` hooks) | yes |
| `Delete` / `Backspace` | delete the focused row (typed-name confirmation when it is not empty) | yes |
| `Ctrl`/`Cmd`+`S` | force a save now, wherever the focus is in the app | yes (`features/notes/useAutosave.ts`'s document listener; the only owner of the chord) |
| `Ctrl`/`Cmd`+`B` / `I` / `K` | bold / italic / link in the note buffer | yes — bound **on the textarea only**, with `stopPropagation()`. `K` inserts `[]()`; that single `stopPropagation()` is the precedence rule below, not a detail of it |
| `Ctrl`/`Cmd`+`K` | elsewhere in the app: focus the `TopBar` search box | yes — `features/search/useSearchChord.ts`, a **bubble-phase** `document` listener that also yields whenever the focused element is `textarea, input, select, [contenteditable="true"], [role="textbox"]`. Two mechanisms, one rule: the editor keeps `Ctrl/Cmd+K` while it has focus, the shell owns it otherwise, and both directions are asserted (`features/search/search-chord.test.tsx`, `components/editor/editor-pane.test.tsx`). A capture-phase listener would beat PR-13's handler and re-create the bug |
| `Ctrl`/`Cmd`+`N` | — | **deliberately unbound, forever, and a test proves it.** Chromium opens a window/tab before any page handler sees the chord (Firefox/Edge reserve it likewise), so binding it would ship a shortcut that works in Firefox and silently does nothing in Chrome. `apps/web/src/components/notes/new-note-dialog.test.tsx` greps every non-test source file for the chord and drives the key to show it opens nothing. New-note stays reachable through its focusable buttons. |

The tree is the only tab stop and the only key target, which is why the chevron inside a folder row calls
`preventDefault()` on its **mousedown**: a `<button>` that takes focus on click would park the keyboard on a
`tabindex={-1}` control that answers nothing, and `↓`/`F2`/`Delete` go silent until another row is clicked. On the
search page ↑ `↓` `Enter` walk the result rows (DOM focus, no combobox), and `Enter` in the box runs *that* query
rather than opening a row of the previous one. The surface is small enough to state once, and `StatusBar` states it
(`↑↓ ←→ Enter F2 Del`).

---

## 7. CI, the three test tiers, and the two coverage commands

`.github/workflows/CI.yml` has **five jobs**, and a job never enters the file before the files it runs exist:

| Job | Runs | Needs a database? |
| --- | --- | --- |
| `quality` | `pnpm lint` (Biome: lint + format + import sorting), `pnpm typecheck` | no |
| `unit` | `pnpm coverage` (v8) — the thresholds live in the Vitest configs, never in a CI flag | no (`*.int.test.ts` excluded) |
| `integration` | `pnpm test:integration` then `pnpm coverage:integration`, against a `postgres:16` service | yes |
| `build` | `pnpm build`, `pnpm check:env` against four fixture files, `compose config` interpolation assertions, and `docker build` (never a push — there is no registry) | no |
| `e2e` | `pnpm test:e2e` — builds, then drives the **compiled** app in Chromium against a throwaway Postgres; `needs` the four above | yes |

Every job runs `pnpm build:packages` before it typechecks or tests anything, because `@note-taker/contracts`
resolves from its `dist` (§2).

**Three test tiers, distinguished by filename, not by folder.** `pnpm test` is the unit suite (no database, ever);
`pnpm test:integration` is `*.int.test.ts`, one database, files run one at a time, `resetDb()` between them;
`pnpm test:e2e` is Playwright against `node apps/server/dist/index.js` with `NODE_ENV=test`. Two coverage
commands exist because the two halves are measured by different runners: `pnpm coverage` (unit, three packages)
and `pnpm coverage:integration` (`apps/server/src/{db,services,routes}` at 85/85/85/85). A scope that cannot meet
its floor gets tests, never a lower number.

`pnpm test:e2e` is the MVP acceptance proof. Its scenario 7 — "the row at rest is ciphertext while the name is
not" — may never be skipped, and a run where it does not execute is a red build. Scenarios with no element to
happen to are `test.fixme` with the missing file named in the title; **PR-13 deleted its own** (the editor heading,
toolbar and preview case and both autosave cases), so the suite's only remaining `fixme` is the new-note dialog's own
fields in `notes.spec.ts`, because `useNewNoteDialog()` is mounted by nothing (see §8).

---

## 8. Where the build differs from the plan

The plan is the historical record; these are the deltas a reader of the plan would otherwise get wrong. PR-11,
PR-13 and PR-17 merged after the first draft of this file, which is why the list is now short — and short is the
point: a docs pass that has nothing in this table is a docs pass that stopped describing the code.

| Plan said | As built |
| --- | --- |
| PR-13 §2/§5 — "CodeMirror 6 (`@uiw/react-codemirror`)" | **Substituted: the buffer is a `<textarea>`.** The spike was a contract question, not a bundle-size one: PR-14 owns the buffer and its flush triggers, PR-14's specs assert DOM values, and PR-19 wrote `getByTestId('editor').fill(...)`/`toHaveValue(...)` — all textarea semantics. `components/editor/MarkdownEditor.tsx` is ~180 lines, `lib/markdown.ts` is pure, and the three installed libraries are `react-markdown`, `remark-gfm` and `rehype-sanitize` (**no `rehype-raw`, ever**). [`MVP-13.md`](plans/mvp/MVP-13.md) §10 is the record; [ADR-0003](adr/0003-editor-mode.md) is the decision. |
| PR-13 §5 — "`note-title` is an editable title field" | **A heading, not a field.** The tree owns rename, so the header reads the name from `['tree', userId]`; a second input writing that row is the one-renderer bug `AGENTS.md` names. The acceptance criterion ("shows the renamed note without a reload") is met by the heading. |
| PR-15 — the dialog "wired into the shell" | **Still the one user-visible gap.** The dialog, `useNewNoteDialog()`, the generated `new-file-<msepoch>` name, the debounced uniqueness read and the `409`-with-the-winner's-id branch are built and tested, and no shell component calls the hook. That is also why `apps/web/e2e/notes.spec.ts` still carries the suite's only `test.fixme`. |
| PR-14 — autosave "in the editor" | True of the code now: PR-13's page mounts `useAutosave` per note id. `src/test/editor-harness.tsx` survives because the DOM tests assert the *flag* contract, and covering those rows with the real engine is the open follow-up. |
| PR-11 — search "over names, folder paths and decrypted bodies" | Implemented, with two limits the plan stated as consequences rather than contracts, now pinned: the body pass scans **at most 500** of the caller's most recently updated notes, and name matching is accent-folded **only inside that window** (`cafe` finds `café` there and only the exact `café` outside it, because `unaccent` is not installed and a fold is not a `LIKE` pattern). Closing the gap needs a folded generated column — backlog PR-29. `search.service.int.test.ts` asserts the miss either way. |
| §11.5 — `Ctrl/Cmd+K` "the editor's CodeMirror keymap" | The substitution made the precedence rule simpler, not different: PR-13's keymap binds `B`/`I`/`K` on the textarea and calls `stopPropagation()`; PR-17's shell listener is deliberately **bubble-phase** and yields to any focused text control. `features/search/useSearchChord.ts` refuses to act on a text control, which also holds for a buffer that is not a textarea. |
| §8 — "`@uuidjs/uuid-v7`" | The package does not exist on the registry; `uuid@14`'s `v7` behind the single `newId()` helper. Recorded in `docs/DATA-MODEL.md` §8. |
| §5 — "`fastify-type-provider-zod`" | Not used: handlers `schema.parse()` and let `ZodError` reach `mapError()`. Recorded in `app.ts`'s doc comment ("deliberately absent here"). |
| `schema.ts` declares `pgcrypto` | drizzle-orm 0.45 cannot declare an extension, so `CREATE EXTENSION IF NOT EXISTS pgcrypto` is a hand-added statement above the generated block of the migration; drizzle-kit hashes applied files, so the committed migration must never be rewritten. |
| §11's recent-notes list ("the search endpoint tells you what is recent") | Recency is derived from `GET /api/tree` by `recentNotes()` in `features/tree/tree.selectors.ts` (`contentUpdatedAt`, newest first — `updatedAt` also moves on a rename). PR-11 shipped **no** `/api/search/recent`; there is one source for "which note is newest". |

Backlog items PR-21…PR-30 (passkeys, WYSIWYG, trash/history, FS-style export, three-way merge UI, tags/palette,
attachments, sharing, an encrypted search index, backup automation) are **roadmap, not architecture**: nothing in
this repository starts them, and the rule that keeps that true is in `AGENTS.md`.
