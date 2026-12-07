# ADR-0003 — Raw Markdown text is the one canonical representation

## Status

**Accepted and implemented.** Recorded here by PR-20; the surface landed with PR-13, which merged after this record was
first written. Storage: PR-04's column, PR-05/PR-09's name rules, PR-10's content write, PR-14's autosave engine,
PR-19's at-rest proof. Surface: `routes/app/note.$noteId.tsx` with
`components/editor/{EditorPane,MarkdownEditor,EditorToolbar,PreviewPane}.tsx`, and the e2e scenarios that were
`test.fixme` naming PR-13 are real tests now. **One substitution is recorded below and in
[`MVP-13.md`](../plans/mvp/MVP-13.md) §10: the buffer is a `<textarea>`, not CodeMirror.** Not superseded.

## Context

The README offered two possibilities and asked for one of them:

> * Text can be edited "word" style (edit formatted markdown directly with toolbar) **OR**
> * Text can be edited with raw markdown and format previewed.

Whatever is chosen becomes the thing that is stored, encrypted, versioned, autosaved, exported later, and
diffed by a conflict UI. So the question is not "which editor" but **which representation is canonical**, and:

* The rest of the system is already built around **bytes of text**: `PUT /api/notes/:id/content` takes
  `{ content, baseVersion }`, `notes.content_bytes` is the plaintext byte length, `MAX_NOTE_BYTES` is a body
  cap in bytes, ADR-0002 seals whatever string it is handed, and PR-14's conflict detection works by comparing
  **the exact bytes that went on the wire** with `data.content`.
* The README also wants filenames like `new-file-<msepoch>.md` and, implicitly, notes that mean something
  outside this app. Markdown text satisfies that; a document object model does not.
* An editor that edits *formatted* text has to keep a second representation (a document tree, or HTML) in
  sync with the Markdown, and every round trip between them loses something — a construct the model does not
  have, whitespace, or an author's careful line breaks.

## Decision

**A note body is one Markdown string, and that string is the only canonical representation the system has.**

* The editor is a raw-Markdown buffer with a Markdown-aware toolbar that **inserts and wraps text** — `**`, `_`, `` ` ``, `- `, `# `, `[text](url)` — i.e. an affordance
  for typing Markdown, not a mode switch that hides it. The plan named CodeMirror 6 for its selection APIs; **what
  shipped is a `<textarea>`** driven by pure transforms in `apps/web/src/lib/markdown.ts` (15 toolbar items —
  `toolbar-h1/h2/h3` are three buttons over one `heading(level)` factory — and 3 chords), with the DOM side one
  `applyToElement` that writes through `execCommand` where the browser has one and through the **prototype's** `value`
  setter where it does not, because React's own value tracker swallows a plain `element.value = x` + `input` pair and
  would repaint the pane without dirtying the note.
* A **live preview** pane renders the current buffer as sanitized HTML (`react-markdown` + `remark-gfm` +
  `rehype-sanitize`, with **no `rehype-raw`, ever** — raw HTML in a note is not markup, so `<script>`, `on*` and
  `javascript:` never reach a node, and the two `components` overrides name the attributes they set instead of
  spreading props, because they run *after* the sanitiser). Split / write / preview are view modes over the *same*
  buffer, chosen in `lib/editorMode.ts` (default from `matchMedia('(min-width: 1024px)')`, persisted in `uiStore`) and
  applied as `hidden` on both panes — **never a conditional mount**, which is what keeps the caret, the browser undo
  stack and the scroll-sync pair alive across a switch. Sanitization is not optional: the buffer is untrusted text in a page that holds a session cookie, and
  the CSP in `app.ts` is `script-src 'self'` with no `unsafe-eval` precisely so an injected script cannot run
  even if a preview renderer let one through.
* Storage keeps the extension **out**: `notes.name` stores `stripMd(name)`, and the `.md` is a display-time
  concern (`withMd`) — in the tree, in the dialogs, and in the generated `new-file-<msepoch>.md` prefill, where
  the suffix is a sibling element rather than a character the user can delete. `notes.content_format` defaults
  to `'markdown'`, so a row states the representation it holds.
* WYSIWYG stays possible **later, on top**: backlog PR-22 layers a rich editor over the same column, which is
  the point of choosing text now — it needs no storage change and no migration of existing rows.

## Consequences

**Cheaper:**

* **No lossy round trip.** There is exactly one thing that "the note" refers to, so the autosave engine, the
  encryption envelope, the `version` guard, the search filter and a future export cannot disagree about it.
* **Autosave is trivial and its conflict rule is sound.** `lib/autosave.ts` owns a plain string buffer; a
  `409 VERSION_CONFLICT` whose `data.content` equals the bytes that went out is "the write landed and the reply
  was lost", and anything else is a real second writer. That comparison is only meaningful because the buffer
  and the wire format are the same bytes.
* **Encryption is trivial** — ADR-0002 seals a string and never learns that an editor exists.
* **The name/extension rule is one module** (`packages/contracts/src/names.ts`), shared by the API and the SPA,
  so `docs/NAME-RULES.md` has one implementation to describe.

**Paid:**

* **No Word-style editing.** Someone wants a document model rather than Markdown; that is PR-22, and
  when it lands it inherits the round-trip problem this decision was meant to avoid. That is accepted twice
  over: the README allows either option, and PR-22 was always backlog.
* **Two renderers, eventually.** A buffer plus an HTML preview means the preview needs its own XSS story
  (sanitizer + CSP), and any future diff/history UI (PR-23) has to decide whether it diffs text or rendering;
  text is the cheaper answer and the one this decision implies.
* **The CSP carries one documented concession**: `style-src` allows `'unsafe-inline'` because the toast library and
  the preview's own styling insert `<style>` elements at runtime. Scripts get no such concession. (The plan's reason
  was CodeMirror's measurement pass; the library is gone and the concession stays, because dropping it is a CSP change
  with its own test matrix and nothing shipped needs it gone.)
* **A `<textarea>` buys no syntax colouring and no per-token decoration.** That is the honest cost of the
  substitution, and `MarkdownEditor.tsx` is the file a later PR replaces when it wants them — the transforms in
  `lib/markdown.ts` do not move, because they are pure functions of `(value, selection)`.

## Alternatives rejected

* **"Basic WYSIWYG" as the canonical form** (TipTap/ProseMirror or `contenteditable` HTML, with Markdown
  produced on save). Rejected because the conversion is lossy in both directions: a document model has no place
  for constructs it does not know, and Markdown has no place for nodes it cannot spell. The failure mode is not
  cosmetic — it is *somebody's note changing when they saved it*, on every save, and it is invisible to a
  `version` check because the bytes genuinely did change. Also incompatible with ADR-0001's export story: files
  you can read in another editor are Markdown text, not a serialization of one editor's schema.
* **Server-side rendering of Markdown** (the API returns HTML alongside or instead of text). Rejected: it puts
  a rendering dependency in the transport for a value the client can compute, it makes the conflict comparison
  ambiguous (which of the two representations does `data.content` name?), and it means the API must decrypt in
  more places than the one service that holds a key today.
* **Storing HTML and generating Markdown on export.** Same round-trip problem, mirrored: the thing the user
  edits would then be a rendering, and the export is the lossy step.
* **A block editor (Notion-style) as canonical.** Rejected as strictly more expressive than the product needs
  and impossible to serialize into a `.md` file a user can trust — and ADR-0001's whole storage argument rests
  on the body being a string.

## As built

| Concern | Where |
| --- | --- |
| The column and its declared format | `notes.content` (encrypted), `notes.content_format DEFAULT 'markdown'` — `apps/server/src/db/schema.ts` |
| The text contract | `packages/contracts/src/notes.schemas.ts` (`contentUpdateSchema`, `NOTE_CONTENT_MAX_BYTES`, `NOTE_CONTENT_WARN_BYTES`) |
| Name/extension rules | `packages/contracts/src/names.ts`; [`../NAME-RULES.md`](../NAME-RULES.md) |
| The buffer and its byte budget | `apps/web/src/lib/autosave.ts` (`contentWriteBytes`, `AUTOSAVE_UNLOAD_BUDGET_BYTES`), pinned by `features/notes/note.mutations.test.ts` |
| The CSP concession this decision implies | `helmetOptions()` in `apps/server/src/app.ts` (`style-src 'unsafe-inline'`, scripts `'self'`, no `unsafe-eval`) |
| The pane and its parts | `apps/web/src/routes/app/note.$noteId.tsx` (flat filename, not a `note/` directory) with `components/editor/{EditorPane,MarkdownEditor,EditorToolbar,PreviewPane}.tsx`, `lib/{markdown,editorMode,note-size,format}.ts`, `features/notes/{note.queries.ts,useNavigationGuard.ts}` — PR-13 |
| What the plan called CodeMirror | A `<textarea>`. The installed editor libraries are `react-markdown`, `remark-gfm`, `rehype-sanitize`. [`MVP-13.md`](../plans/mvp/MVP-13.md) §10 |
| The prose | [`../ARCHITECTURE.md`](../ARCHITECTURE.md) §5 (what is mounted today), [`../../README.md`](../../README.md) ("what this build does not do") |
