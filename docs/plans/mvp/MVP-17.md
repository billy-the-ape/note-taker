# MVP-17 · PR-17 — Search UI

> **Task ID:** `PR-17` · **Branch:** `feat/pr-17-search-ui` · **Size:** S (≤ ½ day)
> **Depends on:** PR-11, PR-12, PR-13 (merged) — a search result must open the note, and the note route belongs to PR-13
> **Track:** E UI · **Review gate:** M3 (**this PR closes M3**: the product is usable end-to-end in a browser)
>
> **Status: implemented** — `feat/pr-17-search-ui`, merged into `main` as PR-17. `routes/app/search.tsx` reads a
> shareable `?q=` from the URL, `features/search/{search.api,search.queries,search-page,search-results,highlight}.ts(x)`
> drive it, `TopBar` carries the entry, and `useSearchChord.ts` owns the one shell-wide `Ctrl/Cmd+K` — a **bubble-phase**
> `document` listener that yields whenever a text control has focus, which is how the plan §11.5 precedence rule (the
> editor keeps the chord while it is focused) survives. `docs/API.md` #21 documents the endpoint it consumes.

Self-contained work order — everything you need is below; do not load `MVP-FULL-PLAN.md`.

## Token estimate

| Direction | Estimate | What it covers |
| --- | --- | --- |
| **Input** | **~16k tokens** | this brief (1.1k as written) + PR-11's search endpoint + PR-12's `TopBar`/shell + PR-13's editor focus model and CodeMirror keymap + PR-05's `lib/api.ts`/`queryClient.ts` |
| **Output** | **~5k tokens** | `routes/app/search.tsx`, a `TopBar` search box + global chord handler, result list component, ~2 test files |
| **Session total** | **~21k tokens** | ≈ half an engineer-day (`S`); the chord-precedence test is the only fiddly part |

> 1 token ≈ 4 chars; ±30%.

---

## 1. Goal

`/app/search` with a shareable `?q=`, a `TopBar` entry point, and a `Ctrl/Cmd+K` chord that never fights the editor's own
`Ctrl/Cmd+K` link insertion.

## 2. Repo state you can assume

- Server (PR-11): `GET /api/search?q=&limit=` → `{results:[{noteId,name,folderPath,snippet,score}]}` — ≤ 25 results,
  name hit > body hit > recency, ~120-char snippets from plaintext, empty `q` ⇒ `VALIDATION`.
- Shell (PR-12): `routes/app/route.tsx` layout + `TopBar`/`StatusBar`/`Sidebar`, `data-testid` conventions.
- Editor (PR-13): `routes/app/note.$noteId.tsx`, CodeMirror with an editor-scoped keymap where `Cmd/Ctrl+K` inserts a
  link **while the editor has focus**.
- `contracts`: `searchQuerySchema`, `searchResultSchema`, `ROUTES`.

## 3. Global PR rules

Conventional-commit title; PR body starts `Task: PR-17`; CI green; never lower a coverage threshold; docs updated here if
documented behavior changes.

## 4. Files to create

`apps/web/src/routes/app/search.tsx`, a search box/link in `components/layout/TopBar.tsx`, the results list (breadcrumb
folder path + highlighted snippet), keyboard selection (↑ ↓ `Enter`), and empty / no-result states.

`data-testid`s for PR-19: `search-input`, `search-results`, `search-result-<noteId>`, `search-empty`.

## 5. Behavior — including the two chord rules

- Debounce **250 ms**; `?q=` lives in the URL (shareable, and a pasted URL runs the search on load).
- Clicking a result opens the note (`/app/note/<noteId>`).
- Snippets are rendered **escaped** — never `dangerouslySetInnerHTML`; highlight the match by wrapping the matched range
  in a React node.
- **`Ctrl/Cmd+K` is editor-scoped against shell-scoped.** While the CodeMirror editor has focus, its keymap owns the chord
  and inserts a link there; the shell's global handler must **check whether the editor is focused before acting**, so
  search-focus never fires mid-edit and link insertion never leaves the editor. In the MVP the chord focuses the
  search **page link** (a command palette is backlog).
- **`Ctrl/Cmd+N` stays unbound** (browser-reserved — see PR-15). Do not add a handler.

## 6. Acceptance criteria

- [ ] Debounce 250 ms (fake timers: 5 keystrokes in 200 ms ⇒ one request).
- [ ] `?q=` in the URL; loading a URL with `?q=` runs the search; the query survives navigation within the page.
- [ ] Clicking a result opens that note.
- [ ] Snippets escape HTML (`<script>` in a body renders as text, not markup).
- [ ] Empty state, no-result state, and the server error state (e.g. an over-long query) all render distinctly.
- [ ] **Chord precedence asserted both ways:** with the editor focused, `Ctrl/Cmd+K` inserts a link and does **not**
      focus the search link; with focus anywhere else, it focuses the search link without touching any buffer.
- [ ] Keyboard selection in the results list (↑ ↓ `Enter`).
- [ ] Coverage unchanged or better.

## 7. Out of scope

Command palette (backlog PR-26), search operators/filters, `pg_trgm`/`tsvector` (backlog PR-29), highlighting options,
searching folder names as a separate result type (results are notes; `folderPath` is the breadcrumb).

## 8. PR body template

```
Task: PR-17

## What
routes/app/search (?q= shareable, 250ms debounce), TopBar search entry + global Ctrl/Cmd+K guarded by editor-focus check,
results list with breadcrumb + escaped snippet highlight, keyboard selection, empty/no-result/error states.

## Acceptance evidence
- vitest run: debounce, URL round-trip, escaped snippets, chord precedence both directions
```

## 9. What landed (record, written by the PR that did the work)

All three dependencies were in the tree, so nothing here had to be stood in for. Two things in §2/§5 were
nevertheless not the repo's reality, and one file had to be widened to test the endpoint at all; the next PR
reads this section rather than the diff.

| §6 criterion | Where it is asserted |
| --- | --- |
| Debounce 250 ms — 5 keystrokes in 200 ms ⇒ one request | `features/search/search-page.test.tsx` (fake timers installed *after* `bootAuth`; `SEARCH_DEBOUNCE_MS` asserted at 250 so the two advances cannot drift; the URL is asserted to have not moved either; the query typed is `plans`, five keystrokes, because the row above is a description of the test and not a paraphrase of §6) |
| `?q=` in the URL; a loaded URL runs the search; the query survives navigation in the page | same file, `describe('the address bar …')` — pasted URL in one request in the server's order, arrows inheriting the query, back-from-a-result, a `navigate()` that arrives with no keystroke, and clearing the box removing the `q` **key** rather than emptying it |
| Clicking a result opens that note | same file (`openNote` → `/app/note/<id>`), and `search-chord.test.tsx` for the link the chord focuses |
| Snippets escape HTML | same file (`<script>` in a body arrives as text: no `script` element, `&lt;script&gt;` in the markup, the characters in the row's text, a `<mark>` beside it, and the row still opens). `highlight.test.ts` is the arithmetic half — losslessness, code-point boundaries, the accent fold both directions |
| Empty / no-result / error states render distinctly | same file, `describe('the three answers')`: `search-empty`, `search-no-results`, and `search-error` for a 201-character `?q=` — where the sentence asserted is the envelope's `details[]` entry naming `q` and, in the same assertion, the *absence* of the fixed top-level `VALIDATION` message (`searchFailureMessage`'s whole subject, with its own table in `search.queries.test.ts`), plus a retry that asks again |
| Chord precedence, both ways | `features/search/search-chord.test.tsx` against the booted note page: with the buffer focused the chord inserts `[lorem]()` **and** leaves the caret there; with focus anywhere else it focuses `topbar-search`, changes no buffer, navigates to nothing. `components/editor/editor-pane.test.tsx` ("stops the chord so the shell does not also act on it") is the editor-side half |
| Keyboard selection (↑ ↓ `Enter`) | `search-page.test.tsx`: down through the rows, saturating at the end, up into the box, `Enter` opening the row the keyboard is on, `Enter` in the box opening the top hit — and the two cases a first version got wrong: `Shift+Tab` back into the box re-points the arrows and keeps `Enter` alive, and `Enter` while the box is ahead of the address bar runs *that* query at once rather than opening a row of the previous one |
| Coverage unchanged or better | `pnpm --filter @note-taker/web coverage`: `features/search` 99.38/95.61/100/100 (only `search-page.tsx`\'s two defensive branches left, each named in the source), overall `apps/web/src` 95.04% statements (floor 65), `src/lib` and its 85/85/85/85 row included |

- **§2/§5 name CodeMirror; PR-13 shipped a textarea** (`MVP-13.md` §10). The precedence rule survives the
  substitution and is in fact *simpler* than the brief assumed: PR-13's keymap calls `stopPropagation()`, so the
  shell's `document` listener — deliberately in the **bubble** phase — never hears the chord from the buffer.
  `features/search/useSearchChord.ts` does not stop there: it also yields while the focused element is
  `textarea, input, select, [contenteditable="true"], [role="textbox"]`, which is a different guarantee (it holds
  for a buffer that is not a textarea, and for the rename field and the search box too). A capture-phase listener
  would beat PR-13's handler and re-create the bug the criterion is about.
- **§4 lists four `data-testid`s; the page has more.** §6 asks for three *states*, so `search-no-results`,
  `search-loading` and `search-error` exist beside `search-empty`, and PR-16's rule (gate on `isError && !data`)
  adds `search-refresh-error` for the background refresh that must not delete the rows it did not replace.
  `search-page`, `search-hint`, `search-count` and `topbar-search` are the anchors the tests and the next e2e
  spec select through. Nothing structural was needed: every element a UI test wants has a hook.
- **`test/treeApi.ts` does not model search, so `test/searchApi.ts` does, and `bootAuth` grew `routes`.** The new
  fake answers `GET /api/search` from the *same* model the tree routes answer from — including a **real** `400
  VALIDATION` envelope, built by parsing the request with `searchQuerySchema` and mapping its issues the way
  `apps/server/src/plugins/error-handler.ts`'s `detailsFrom()` does: the fixed `API_ERROR_MESSAGES.VALIDATION` at
  the top level, the field's own words in `details[]`. That is the only way §6's error-state criterion is testable
  rather than asserted, and it is a correction this PR's first round got wrong — an earlier version of the fake
  wrote a specific sentence into the top-level `message`, which made the page's `failureMessage()`-shaped render
  look right while the real server answers 'the request body is not valid'. `Installation.routes` is applied last,
  so it wins over the auth stubs and the tree model, and a route nobody installed still answers the `no stub` 500.
  `TreeServer.noteContent()` is the reader half of the body map the snippets are cut from.
- **A review round found four behaviours this section had not spelled out, and all four are now rules.** (i) The
  row index is a position, so the input's `onFocus` clears it: `Shift+Tab` or a click back into the box used to
  leave a stale index, which killed `Enter` in the box and made `↓` skip or freeze. (ii) The rows on screen belong
  to `?q=`, so `Enter` while the box is ahead of the URL spends the debounce and searches, instead of opening the
  top hit of a query the box has already outgrown. (iii) `['search', userId, q]` is fresh for 30 s and *nothing*
  invalidated it, so a rename/delete/create left a stale name, a dead row, or a missing note until then —
  `invalidateSearches()` in `lib/queryClient.ts` is now called by every path that already invalidates the tree
  (`lib/queryClient.test.ts` for the two discounts, `search-page.test.tsx` for the list re-reading a rename made
  in the sidebar). (iv) The router's default search codec is JSON, so an unquoted `?q=2024` arrives as a *number*
  and `validateSearch` used to drop anything that was not already a string: a shared `?q=2024` did not merely open
  the empty state, it reached `trimmedQuery` with a number and threw. It now coerces scalars to the text they spell
  and still drops `null` and objects, and `search-params.test.ts` (which had asserted the old behaviour as
  correct) and `search-page.test.tsx` (which boots the app at `/app/search?q=2024`) both say so.
- **No Playwright spec was added.** PR-19 merged with no search case in `apps/web/e2e/`, none was in scope here,
  and the suite's own rules (compiled app, one database, `workers: 1`) mean a spec is only honest if it has been
  run — this environment has no Docker daemon and no browser, so `pnpm test:integration` and `pnpm test:e2e` were
  **not** run; the e2e job is the first place they will be. The four §4 testids are what that spec will select
  through, and the same environment is why the integration suite (untouched by this PR — it is all `apps/web`) is
  unverified here.
