# ADR-0001 — Postgres is the source of truth for metadata *and* content

## Status

Accepted (decided during MVP planning; recorded here by PR-20). Implemented by PR-04 (schema, migrations,
repositories) and consumed by every domain PR after it. Not superseded.

## Context

The original README asked, of the folder-tree product: *"Folders and notes persistence: Raw file system? or
database?"* It also asked whether note bodies should be encrypted at rest, required rename of folders and
files, and asked for a self-hostable app you "assign to a port".

Those requirements pull in different directions:

* A folder tree is a **file-system metaphor**, and the cheapest implementation of that metaphor is a real
  directory tree on a mounted volume.
* Encryption at rest means the bytes of a note body are opaque, so anything the file system thinks it knows
  about a file (name, size, contents) is either a lie or a second place to keep the truth.
* Renaming and moving a note between folders has to be **atomic**: a crash or a concurrent request must not
  produce the same name twice in one folder, or a note that lives in two folders, or one that has vanished.
* Every row belongs to a **user**, and the app must never serve one user's note to another — including via a
  guessed identifier.
* One container, one volume, and a self-host operator who is expected to `pg_dump` it with a cron job.

## Decision

**Postgres is the single source of truth for both the metadata and the content of every note and folder.**
The file system exists in this design only as the block device behind `pgdata`: the Postgres volume is the
only persistent storage an installation has, and nothing in the application opens a path, writes a file, or
walks a directory.

Concretely:

* `folders` holds the tree as **data** — `parent_id uuid REFERENCES folders(id) ON DELETE CASCADE`, with
  `NULL` meaning the root — and `notes` hangs off it with `folder_id uuid REFERENCES folders(id) ON DELETE
  CASCADE`.
* Sibling name uniqueness is a **unique index**, not a check-then-insert:
  `UNIQUE (user_id, COALESCE(<parent>, nil-uuid), name)` on both tables. (`COALESCE` because a plain unique
  index ignores `NULL`, and the root needs to collide like anything else.)
* `user_id` is on every user-owned table and is in every repository function's `WHERE` clause. The index is
  not an authorisation check.
* The folder/file *mental model* is preserved logically: names, the `.md` display suffix, breadcrumbs and the
  tree endpoint all speak folders. It is exportable later (backlog PR-24 — FS-style export/import) precisely
  because a tree in rows can be rendered into a tree of files, while the reverse is a two-way sync.
* Content itself is ADR-0002's opaque `(content_cipher, content_iv, key_version)` triple. The repository
  layer stores and returns those bytes and never sees plaintext, so the storage decision and the encryption
  decision do not touch each other.

## Consequences

**Cheaper, and the reason for the decision:**

* **Rename and move are one `UPDATE`.** `patchNote`/`patchFolder` write `name` and the parent column in the
  same statement, so the unique index judges the `(parent, name)` the request asked for. Two statements would
  put the row in the position *half* the request described while the index was deciding, and a failure between
  them leaves half applied.
* **Deletes are transactional and the cascade is the schema's.** `ON DELETE CASCADE` takes a folder's subtree
  and every note in it in one statement, inside the same transaction that decided it was legal. There is no
  orphan sweep, no "the directory moved under us", and no half-deleted tree.
* **No path-traversal surface.** Nothing takes user text to a filesystem path, so the whole class of
  `../` bugs, Unicode-normalisation bugs and case-collision bugs (`Notes`/`notes` on a case-insensitive
  mount) does not exist here. Container volume permissions are Docker's problem, not the app's.
* **Backup and restore are one command.** `pg_dump` + the note-encryption key is the entire state of an
  installation (`docs/DEPLOY.md` §5–§6), and the restore drill has one artifact to check.
* **Tenancy is testable at the row level.** `routes/cross-user.int.test.ts` asserts that another user's id
  reads as absent, which is a property of a `WHERE user_id = …` and not of a directory being outside a
  chroot.

**Harder, accepted:**

* **Query cost.** A tree read is a recursive CTE, not an `ls`. `GET /api/tree` is therefore one statement
  (`listFolderTree`, folders and breadcrumb paths in a single pass) rather than N, and every recursive walk in
  `folders.repo.ts` carries `TREE_WALK_GUARD = 100` as a runaway belt against corrupt `parent_id` data.
* **A cycle is not a constraint.** Postgres has no recursive `CHECK`, so cycle prevention is application
  logic protected by an advisory lock — see `docs/ARCHITECTURE.md` §4 and `docs/DATA-MODEL.md` §3. It is a
  deliberate place where the database cannot enforce the invariant, and it is the only place where that is
  true.
* **Listing order is the database's**, i.e. its collation. `listFolders`/`listNotes` order by `name` and never
  re-sort in JavaScript, so an installation's punctuation ordering is whatever its cluster decided; no test
  may assert an order that depends on it.
* **A note body cannot be grepped.** Operators cannot `grep` their own notes, and Postgres cannot index them
  (ADR-0002). That is the encryption decision's cost, not this one's, but it lands here in the runbook.

## Alternatives rejected

* **A real file-system tree on a mounted volume** (optionally with metadata in Postgres). Two sources of truth
  for the same fact: the directory is the tree *and* `folders.parent_id` claims to be, so a rename has an
  ordering and a crash window. Atomicity is not available across the pair — a successful `rename(2)` followed
  by a failed `UPDATE` is a tree only one of the two stores agrees with, and the repair has to guess. It also
  re-introduces path traversal, and it makes at-rest encryption a second, independent mechanism (an encrypted
  volume) that no longer knows which note it is protecting (ADR-0002's rejected alternative 2).
* **A hybrid — metadata in Postgres, bodies as files.** Rejected for the same two-sources reason plus one of
  its own: the delete/cascade path becomes a two-phase job with no transaction across it, so the schema's best
  property (cascade) stops being true. It also splits the backup into two artifacts that must be restored in
  lockstep, and the pair has no drill that a single dump has.
* **Object storage (S3-compatible) for bodies, Postgres for metadata.** Rejected because it does not buy
  anything this product needs: there is no multi-tenant bucket policy, no CDN, no unbounded size (the note cap
  is 1 MiB, `MAX_NOTE_BYTES`), and it adds a second service to a single-container self-host story. It would
  also still need the versioned-write guard this schema implements in one `UPDATE`.
* **SQLite for the single-file self-host.** Not rejected on the merits — the plan §5 records it as the
  zero-external-services option — but Postgres is the stated preference, the concurrent-write story is
  better, and the repository interfaces are the seam that would let it be revisited without touching the
  services.

## As built

| Concern | Where |
| --- | --- |
| Tables, indexes, checks | `apps/server/src/db/schema.ts`; committed SQL in `apps/server/migrations/` |
| The tree as rows | `apps/server/src/db/repositories/folders.repo.ts` (recursive CTEs, `TREE_WALK_GUARD`, `takeFolderMoveLock`) |
| Root collides like anything else | `ROOT_PARENT_ID` in `schema.ts`; `docs/DATA-MODEL.md` §3; `db/schema.int.test.ts` |
| Rename+move in one statement | `folders.repo.ts`/`notes.repo.ts`, asserted in `*.repo.int.test.ts` ("renames and moves in one statement") and `routes/notes.routes.int.test.ts` |
| Ownership in the `WHERE` clause | every `apps/server/src/db/repositories/*.repo.ts`; cross-user proof in `routes/cross-user.int.test.ts` |
| Cascade | `remove()` in `services/folder.service.ts` + the schema's `ON DELETE CASCADE`; `docs/DATA-MODEL.md` §3 |
| The prose contract | [`../DATA-MODEL.md`](../DATA-MODEL.md) (all of it), [`../ARCHITECTURE.md`](../ARCHITECTURE.md) §3–§4 |
