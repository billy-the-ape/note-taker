# ADR-0002 — Authenticated encryption of note bodies at rest, with a versioned key

## Status

Accepted (decided during MVP planning; recorded here by PR-20). Implemented by PR-06 (`crypto/`), PR-04 (the
columns), PR-09/PR-10 (the write and read paths) and PR-18 (the operator story). Not superseded.

## Context

The README asked one question with a question mark — *"Backend stores saved notes efficiently & securely. 2
way encrypted?"* — and this repository's answer is a decision with a price attached, so the price is written
down next to it.

The forces:

* The product is a **personal notes** app that operators run on a home server. The database file is reachable
  by anyone who owns the host, by a `pg_dump` that ends up in the wrong S3 bucket, and by whoever the operator
  mails a backup to.
* "2-way" means the app must decrypt as well as encrypt: search, the tree, the recent-notes list and the editor
  all need plaintext. So this is confidentiality **against the storage layer**, not against a logged-in user.
* Search and sorting need to work on data Postgres can see. Postgres cannot index or pattern-match ciphertext.
* The app is self-hosted by people who will not be available at 3 a.m. and who have no key-management service.
* Development and CI must not need a secret to run, and a mode that "just works without a key" is the same code
  path as "production silently booted without one".

## Decision

**Every note body is encrypted with AES-256-GCM in the API process, before it reaches the database, and there
is no plaintext mode anywhere in the codebase.**

* **Envelope.** `aes-256-gcm`, a **fresh 12-byte IV per write**, and the 16-byte authentication tag **appended
  to the ciphertext** — `node:crypto` never appends it, so `encrypt()` copies it out of `cipher.getAuthTag()`
  and `decrypt()` splits the same number of bytes off the tail. That is why `notes.content_cipher` is one
  `bytea` column and not two: `content_cipher = ciphertext ‖ tag`.
* **AAD = `note:<uuid>`.** Two rows holding the same text therefore produce different ciphertexts, and a blob
  copied from one row to another **fails authentication** instead of reading as somebody else's note.
* **Key material.** `NOTE_ENCRYPTION_KEY` (base64 of exactly 32 bytes) or `NOTE_ENCRYPTION_KEY_FILE` (a mounted
  secret, so a key need never appear in a shell, in `docker inspect` or in a committed file). A key that is
  configured but broken is a **boot failure in every mode** — never repaired by generating a different key,
  which would encrypt new rows with a key nobody chose while leaving the unreadable rows unreadable.
* **Explicit key versions.** `notes.key_version` records which key wrote the row, and the current version
  **is** `NOTE_ENCRYPTION_KEY_VERSION` (default `1`) — never derived as `max(previous) + 1`, which collapses
  back to `1` the moment the `_PREVIOUS` map is emptied and silently orphans every row tagged `2`. Older keys
  live in `NOTE_ENCRYPTION_KEY_PREVIOUS` (JSON `{"1":"<base64>"}`), decrypt-only, and `rotate-note-key.js`
  rewrites rows onto the current key so the entry can eventually leave the map.
* **No plaintext mode.** `sealNoteContent('', …)` still produces a 12-byte IV and a 16-byte tag, so the
  ciphertext columns are never empty and no code path means "stored in the clear". In `development`/`test` with
  **nothing configured**, the process generates a key and persists it to `.dev/note-key` (directory `0700`,
  file `0600`, mode tightened on read, `wx` on write so two booting processes agree on one key) so dev rows
  survive a restart. `production` refuses to boot instead. The `.env.example`-shaped convenience is a
  generated key in dev, never plaintext in prod.
* **Nothing is ever returned blank.** A flipped byte, a foreign key, the wrong note id, a truncated blob or a
  `key_version` this process has no key for all throw `EnvelopeError`, which the error handler renders as
  `500 INTERNAL` with the generic message on the wire and the **note id in the log line** next to the
  `requestId`. The one body a client must never see for a note it cannot read is `content: ""`, because a
  client would treat that as an empty note it is allowed to overwrite.

## Consequences

**Bought:**

* A `pg_dump`, a stolen volume, or a snapshot nobody authorised yields names, sizes and timestamps — and no
  note bodies. The e2e suite asserts this from the browser through to the row
  (`apps/web/e2e/notes.spec.ts`, "the row itself, at rest": the marker is nowhere in the raw bytes, the IV is
  12 bytes, `key_version` is the configured one, and re-saving unchanged text changes the ciphertext).
* Encryption is invisible to the layers above it: `notes.repo.ts` accepts `(cipher, iv, keyVersion)` as
  supplied bytes and never sees plaintext or a key, so its tests insert fixed blobs and the domain services
  never branch on crypto.
* Rotation is a **script an operator can run while the app serves traffic** — `SELECT … FOR UPDATE` per batch,
  a conditional `UPDATE … WHERE id AND version AND key_version`, a re-read rather than a buffered ciphertext
  when that write matched nothing, `--dry-run`, `--verify`, and **never** a bump of `notes.version`, because
  rotating a key is not a content edit and would trip every open tab's autosave into a conflict.

**Paid, deliberately:**

* **No Postgres full-text search, no `pg_trgm`, no `LIKE` over bodies.** Bodies are ciphertext to the database,
  so search over text is an in-process job after decryption (the scale-out path is a per-note encrypted search
  index — backlog PR-29). Names, sizes and timestamps stay queryable, which is enough for the tree and the
  recent list.
* **Names and metadata stay plaintext**, and that is the accepted MVP limitation rather than an oversight:
  usernames, folder and note names, `created_at`/`updated_at`/`content_updated_at`, `content_bytes`,
  `word_count` are all readable in the dump, because the tree and the listings cannot be built by mass
  decrypting a user's whole library on every page load. What an attacker with the dump learns is *that* a note
  called `taxes.md` exists and how big it is, not what is in it. Field-level encryption of metadata would
  remove search and sorting entirely (see alternatives).
* **Losing `NOTE_ENCRYPTION_KEY` means the note bodies are gone.** Not "hard to recover" — gone: the AAD, the
  IV and the ciphertext are all in the database, so the dump alone has no key material in it. Hence `docs/DEPLOY.md`
  §5's rule that **the backup set is the dump *and* the key**, stored together, and §6's restore drill, whose
  final assertion is a human reading a note back on screen.
* **A key change is a data operation, not a config edit.** `docs/DEPLOY.md` §3 is careful to separate "where the
  same key is stored" from §7 "which key the rows are sealed with", because a *mistaken* key change is
  unrecoverable.
* **Boot can and should fail.** `env.ts`'s production invariants mean a container with an empty or missing key
  exits non-zero before binding the port. The compose file makes it fail earlier still, at interpolation,
  naming the variable.

## Alternatives rejected

* **Postgres `pgcrypto` (`pgp_sym_encrypt` in SQL).** Rejected: the key would have to exist **inside** the
  database — as a `SET` statement, a function default, or a value in a table — which means the dump contains
  the thing that protects the dump. It also puts key material in query text, in `log_statement` output and in
  `pg_stat_statements`, and it gives up the AAD (a SQL function does not know which row it is encrypting on
  behalf of).
* **An encrypted volume / LUKS / cloud-volume encryption.** Rejected because it is a different property that
  is easy to confuse with this one: it protects against a stolen *disk*, not against a `pg_dump`, a restored
  snapshot, a read-only replica, or the DBA who can `SELECT`. It is also all-or-nothing per host, has no
  per-record binding (so a row can be copied between databases and reads fine, which the AAD forbids here), and
  it does nothing about the "backup without the key" question an operator still has to answer.
* **Field-level encryption of metadata too (names, usernames, timestamps).** Rejected because it deletes the
  product: names become unsortable and unsearchable, the tree cannot be ordered by the index that makes it
  cheap, `lower(username)` uniqueness and the login lookup stop working, and the recent list's index is
  useless. Deterministic encryption of low-entropy fields is its own answer: equality patterns leak, and a
  note name is guessable text.
* **Libsodium-style `crypto_secretbox` (XSalsa20-Poly1305) or AES-KW envelopes.** Not rejected on the merits —
  both are fine primitives — but `node:crypto` ships AES-256-GCM with no native dependency in the runtime image,
  and the plan's §5 rule is fewer moving parts in the container. `crypto/envelope.ts` keeps `AES_256_GCM` as a
  named constant alongside `key_version` so a second algorithm can be added without invalidating old rows.
* **TLS-at-rest only (i.e. nothing).** Rejected with the README's own question as the reason for writing this
  file: an operator's threat model starts at their own disk.

## As built

| Concern | Where |
| --- | --- |
| The envelope | `apps/server/src/crypto/envelope.ts` (`AES_256_GCM`, `IV_BYTES`, `TAG_BYTES`, `noteAad`, `sealNoteContent`, `openNoteContent`) |
| The keyring | `apps/server/src/crypto/keys.ts` (`buildKeyring`, `keyFingerprint`, the `_PREVIOUS` map, `.dev/note-key`) |
| The boot guard | `apps/server/src/env.ts` (`readNoteEncryptionKey`, `decodeNoteEncryptionKey`, `productionInvariants`) |
| The columns | `notes.content_cipher` / `content_iv` / `key_version` in `apps/server/src/db/schema.ts`; [`../DATA-MODEL.md`](../DATA-MODEL.md) §2 `notes` |
| The only writer/reader | `apps/server/src/services/note.service.ts` (the repository never holds a key) |
| Rotation | `apps/server/src/scripts/rotate-note-key.ts` → `dist/scripts/rotate-note-key.js`; `docs/DEPLOY.md` §7 |
| Operator story | `docs/DEPLOY.md` §2 (key generation), §3 (mounted key file), §5 (dump **and** key), §6 (restore drill), §7 (rotation) |
| Tests | `crypto/envelope.test.ts`, `crypto/keys.test.ts`, `env.test.ts`, `routes/notes.routes.int.test.ts` (tampered ciphertext → `500`, never `content: ""`), `scripts/rotate-note-key.int.test.ts`, `apps/web/e2e/notes.spec.ts` (the row at rest) |
| Precedence & caveats in prose | [`../ARCHITECTURE.md`](../ARCHITECTURE.md) §4, [`../../README.md`](../../README.md) (security notes) |
