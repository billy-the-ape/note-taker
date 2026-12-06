# Architecture Decision Records

Five records, one per decision the original `README.md` left open. They were written by **PR-20** (the
documentation pass), which is why they arrive after the code they describe: each record states a decision
the merged code **already implements**, and every one of them names the files and tests that implement it.
If a record and the code disagree, the code and its tests win and this record is a bug — open a PR that
fixes both.

| ADR | Decision | Question it answers | Status |
| --- | --- | --- | --- |
| [0001](0001-storage-in-postgres.md) | Postgres is the source of truth for metadata **and** content | "Folders and notes persistence: raw file system? or database?" | Accepted — implemented |
| [0002](0002-encryption-at-rest.md) | AES-256-GCM envelope per note body, versioned key, no plaintext mode | "Backend stores saved notes efficiently & securely. 2 way encrypted?" | Accepted — implemented |
| [0003](0003-editor-mode.md) | Raw Markdown text is the one canonical representation | "Text can be edited 'word' style **or** raw markdown with preview?" | Accepted — the storage contract is implemented; the editing surface (PR-13) is not |
| [0004](0004-session-cookies-vs-jwt.md) | DB-backed opaque session tokens in an `HttpOnly` cookie, plus CSRF double-submit | (raised by the stack decision, not by the README) | Accepted — implemented |
| [0005](0005-pnpm-monorepo.md) | One pnpm workspace, `packages/contracts` as the shared contract, one serving port, one image | "Built in a sensible, modern framework, using the proper standard structures and packages" | Accepted — implemented |

Two decisions the plan deliberately did **not** give a file of their own — the autosave/`version` conflict
convention and the keyboard map (`Ctrl/Cmd+K` scoped, `Ctrl/Cmd+N` unbound) — are recorded in
[`../ARCHITECTURE.md`](../ARCHITECTURE.md) §5 and §6, because they are conventions inside one module rather
than choices between infrastructure.

## Format

Every record has the same five sections: **Context** (the forces, including the ones the README raised
verbatim), **Decision**, **Consequences** (both directions — what gets cheaper and what gets harder),
**Alternatives rejected** (with the reason each was rejected, so a future reader can tell whether the
reason still holds), and **As built** (files, tests and docs that carry the decision). Numbers are not
reused and records are never edited after a decision changes; a superseding decision gets a new number and
a line in the superseded record's **Status**.
