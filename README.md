# Note Taker

A self-hosted markdown notes app: a folder tree, notes whose bodies are **encrypted at rest**, username +
password auth with database-backed sessions, and per-user settings — one container plus Postgres, **one published
port**, and a production deploy that is one `docker compose up`.

This repository is the built MVP, not a plan for one. What is here is documented as it is built:
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) is the map, [`docs/adr/`](docs/adr/) is the set of decisions behind
it, and [`docs/ARCHITECTURE.md` §8](docs/ARCHITECTURE.md#8-where-the-build-differs-from-the-plan) is the short list of
places where the build and the plan genuinely disagree — one missing UI trigger, two substituted libraries, and a
hand-written SQL statement. ["What this build does not do"](#what-this-build-does-not-do) says what that costs a
person using the app today.

| | |
| --- | --- |
| Stack | Node 22 + TypeScript, Fastify 5, Drizzle + Postgres 16, React 19 + Vite + Tailwind v4 + TanStack Router/Query, Zod contracts shared between both apps. One pnpm workspace, one serving port, one image ([ADR-0005](docs/adr/0005-pnpm-monorepo.md)). |
| Run it | [`docs/DEPLOY.md`](docs/DEPLOY.md) — the operator runbook (first deploy, backups, the restore drill, key rotation, TLS, password recovery, troubleshooting). |
| Extend it | [`docs/API.md`](docs/API.md) · [`docs/DATA-MODEL.md`](docs/DATA-MODEL.md) · [`docs/NAME-RULES.md`](docs/NAME-RULES.md) · [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · [`AGENTS.md`](AGENTS.md) |

## Quick start (Docker, one port)

Prerequisite: Docker with the Compose v2 plugin. Nothing else — not Node, not pnpm, not a Postgres client; the
image builds its own toolchain and throws it away.

```bash
git clone https://github.com/billy-the-ape/note-taker && cd note-taker

# 1. The configuration, generated on the target host so the key never travels through a chat message.
printf 'NOTE_ENCRYPTION_KEY=%s\n' "$(docker run --rm node:22-slim node -e \
  'console.log(require("crypto").randomBytes(32).toString("base64"))')" > .env
{
  echo 'POSTGRES_USER=notetaker'
  echo 'POSTGRES_DB=notetaker'
  printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)"   # must be [A-Za-z0-9]+: it goes into the DSN raw
} >> .env

# 2. Preflight. `config` never contacts the daemon: this is the check that works on a host with nothing but Docker.
docker compose --env-file .env -f docker/compose.yml config

# 3. Up. First build takes several minutes; migrations run inside the app, before it binds the port.
docker compose --env-file .env -f docker/compose.yml up -d
docker compose --env-file .env -f docker/compose.yml ps        # app reports `healthy`

curl -s "http://localhost:${HOST_PORT:-3000}/api/healthz"       # {"status":"ok","db":"ok","version":"0.1.0"}
```

Open <http://localhost:3000> → `/setup` → create the first owner. That is the only door: `ALLOW_REGISTRATION` is
`false` by default, and `/setup` closes behind its first owner. `HOST_PORT` in `.env` moves the host side of the
mapping; `PORT` inside the container stays `3000`.

**Both flags, always, from the repo root.** Compose resolves its *project directory* from the compose file's
location, so `docker compose -f docker/compose.yml …` on its own auto-loads `.env` from `docker/` — not from the
repo root where the file lives — and a `--env-file` path that does not exist is a hard error before Docker is
contacted at all. `make prod-up` / `prod-ps` / `prod-logs` / `prod-build` / `prod-config` are that same command
behind an interface, and unlike the `db-*` targets they deliberately **never** create `.env` for you: a copied
`.env.example` has no key, which is a failure worth hearing out loud.

What you get for that one command: Postgres 16 plus the app, the SPA served by the API process from the same
port, and **one** published mapping (`${HOST_PORT:-3000}:3000`) — the database publishes nothing, so `pg_dump`,
`createdb` and `psql` all run through `docker compose exec -T db …`. Read [`docs/DEPLOY.md`](docs/DEPLOY.md)
before the first deploy: §5 is the part people skip, and it is the one about the key.

## Run it from source

Prerequisites: Node 22 (`.nvmrc`), pnpm (pinned by `packageManager`), GNU Make, Docker for the database only. The
app always runs on the host so the API and the SPA hot-reload; Docker hosts Postgres and nothing else.

```bash
pnpm i
cp .env.example .env                  # optional: nothing here is required to boot (see the note below)
make db-up                            # Postgres 16 (alpine) on 127.0.0.1:5432, blocked until healthy
pnpm dev                              # API on :3000 (tsx watch) + Vite on :5173 (proxies /api → :3000)
curl -s http://localhost:3000/api/health   # {"status":"ok","db":"ok","version":"0.1.0"}
```

Two ports in development is expected: Vite is the hot-reloading client and the API is the process you deploy
(ADR-0005). `make dev` is `pnpm dev` behind the `.env` bootstrap; `make db-down` stops the database and
`make db-reset` recreates it with its volume.

Demo data, and the login that goes with it:

```bash
pnpm db:seed                          # a demo tree: 4 folders, 6 notes, sealed with *this* keyring
```

It prints the account it made — **`demo` / `note-taker-demo`**, a `member`, never the owner, so `/setup` still works
afterwards — and that account signs in at `POST /api/auth/login` or in the browser. The script refuses to run with
`NODE_ENV=production`, and it is idempotent: a second run reports `created`/`kept` per folder and note and never
truncates or reseeds. The password exists only as its argon2 hash on the row, and the notes it writes are readable
by the app afterwards because they were sealed with the keyring of the process that ran the script — which is also
why a seeded database and a different key are two things that never meet.

**No `.env` is required.** `pnpm dev` boots from a bare clone, and `make bootstrap-env` (which every `db-*`/`dev`
target runs first) only ever *creates* the file when it is missing. It is where the optional dev overrides go —
`POSTGRES_PORT` to publish the container elsewhere, `HOST_PORT` for the production stack — and it deliberately
carries **no `DATABASE_URL`**, so `env.ts` derives the DSN from the same `POSTGRES_*` values and one port edit
moves the container and every host process together. Never commit a real `.env`.

Ports already taken on your machine? The knobs are `HOST`, `PORT` and the dev proxy target:

```bash
HOST=127.0.0.1 PORT=3111 VITE_API_TARGET=http://127.0.0.1:3111 pnpm dev
```

## Configuration

Every variable, its default, what it is for, and which ones a production `.env` must contain or must **not**:
**[`docs/DEPLOY.md` §4](docs/DEPLOY.md#4-configuration-reference)** is the table, and
**[`.env.example`](.env.example)** is the same list as a file. `pnpm check:env` lints a production `.env` —
*the file*, not your shell — against the rules `apps/server/src/env.ts` enforces at boot, and reports values by
shape and length, never by content.

Two rules are worth knowing before you edit anything: **`NODE_ENV` is required and never defaulted** (every host
script declares its own mode on its own command line, so a line in `.env` can never supply it, and a production
`.env` that carries it is a thing `check:env` fails), and **`POSTGRES_PASSWORD` must be URL-safe**
(`openssl rand -hex 32`), because both DSN compositions embed it raw and nothing percent-encodes on the way.

## Security notes

* **Note bodies are encrypted at rest, always.** AES-256-GCM in the API process, a fresh 12-byte IV per write,
  the authentication tag appended to the ciphertext, AAD `note:<uuid>` so a blob copied between rows fails
  authentication, and `key_version` so the key can be rotated
  ([ADR-0002](docs/adr/0002-encryption-at-rest.md)). There is **no plaintext mode anywhere**: not in dev, not in
  test, not for an empty note. With nothing configured, development and test generate a key and persist it to
  `.dev/note-key` (mode `0600`, gitignored); production refuses to boot.
* **Losing `NOTE_ENCRYPTION_KEY` makes every note body unrecoverable.** The IV, the ciphertext and the version tag
  are all in the database, so a dump by itself contains no key material. The backup set is therefore the
  `pg_dump` **and** the key, stored together — [`docs/DEPLOY.md` §5](docs/DEPLOY.md#5-backups) — and
  [§6](docs/DEPLOY.md#6-the-restore-drill) is the drill that proves a backup is restorable while it is still a
  backup. A database restore with the wrong key is not an error message, it is a screen full of garbage; the
  fingerprint in the `note encryption keyring ready` boot line is how you tell the two apart
  ([§9](docs/DEPLOY.md#9-troubleshooting)).
* **Names and metadata stay plaintext, on purpose.** Usernames, folder and note names, timestamps, byte sizes and
  word counts are readable in a dump. That is the accepted MVP limitation, not an oversight: the tree, the
  listings and search have to work without decrypting a user's whole library on every page load, and
  deterministic encryption of low-entropy fields would leak their equality patterns anyway. What the dump shows is
  *that* a note called `taxes.md` exists and how big it is, not what is in it.
* **Sessions are database rows, not self-describing tokens.** `HttpOnly`/`SameSite=Lax` cookies, a 32-byte
  opaque token stored as its SHA-256 hash, rotated on login and password change, and logout that **deletes the
  row** — so revocation is one `DELETE` and there is nothing to invalidate
  ([ADR-0004](docs/adr/0004-session-cookies-vs-jwt.md)). Every mutation also carries a CSRF double-submit token
  (`X-CSRF-Token` echoing a `note_csrf` cookie), with `Origin`/`Sec-Fetch-Site` checking the three credential
  routes that cannot have a token yet. Login attempts are rate limited per username + address, with durable
  `auth_attempts` evidence a restart does not erase.
* **Forgotten password: a script on the host, because there is no email flow.**

  ```bash
  docker compose --env-file .env -f docker/compose.yml exec app \
    node apps/server/dist/scripts/reset-password.js <username>
  ```

  It prompts without echoing, rewrites that user's password hash and deletes their sessions in one transaction,
  and touches nothing else — folders, notes and settings are untouched, and an unknown username writes nothing and
  exits non-zero. **Never delete a `users` row to "reset" an account**: every other `user_id` foreign key is
  `ON DELETE CASCADE`, so that is the notes, followed by a `409` from `/setup`.
* **TLS is not terminated here.** The app listens on plain HTTP on one port and expects to be fronted;
  `docs/DEPLOY.md` §8 has the nginx block, the two variables that go with it (`TRUST_PROXY`, `SECURE_COOKIES`),
  and why the app deliberately sends **no HSTS** header.
* **A note you cannot read is never blank.** A stored body whose GCM tag does not verify answers `500 INTERNAL`
  with the note id in the log, and never `content: ""` — because a client that received an empty string would
  reasonably conclude it was allowed to overwrite the note.

## What this build does not do

**Not in this build** — one thing, and it is a missing affordance rather than a missing feature (the full list is
[`docs/ARCHITECTURE.md` §8](docs/ARCHITECTURE.md#8-where-the-build-differs-from-the-plan)):

* **No create-note button.** The dialog, its generated `new-file-<msepoch>.md` name, its uniqueness check and its
   `409`-with-the-winner's-id branch are built, tested and mounted by nothing: no shell component calls
   `useNewNoteDialog()`, so there is no trigger to click. Create a note with `POST /api/notes` (an empty body is a
   valid note) or run `pnpm db:seed`, and expect the suite's one remaining `test.fixme` — in
   `apps/web/e2e/notes.spec.ts` — to be deleted by the PR that adds the button.

Worth knowing what *is* here, because three slices landed late and older prose in the plan does not mention them:
search is `GET /api/search` over names, folder paths and decrypted bodies, with `/app/search` behind `Ctrl/Cmd+K`;
and `/app/note/<id>` is a real editor — a Markdown `<textarea>`, a 15-item toolbar, a sanitized preview and three
modes, with PR-14's autosave behind it ([ADR-0003](docs/adr/0003-editor-mode.md)).

**Deliberately not in the MVP** (the backlog, [`docs/plans/mvp/MVP-FULL-PLAN.md` §3.2](docs/plans/mvp/MVP-FULL-PLAN.md)
and [Track G](docs/plans/mvp/README.md#post-mvp-backlog-do-not-start-before-pr-20-merges)): passkeys/WebAuthn ·
WYSIWYG ("Word-style") editing · trash / undo-delete / note history UI · attachments and images ·
multi-user sharing and ACLs beyond `owner`/`member` · SSO/OIDC and 2FA · offline sync (PWA/IndexedDB) ·
a command palette · tags, pinning and drag-and-drop (moves happen through a dialog) · notes as literal files on a
volume, and FS-style export/import · `pg_trgm`/`tsvector` over an encrypted search index · backup automation and
metrics/tracing · i18n · SSR or a static export of the SPA.

## Documentation

| | |
| --- | --- |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | The map: processes and boot order, the request path, the encryption boundary, the tree safety model, the autosave state machine, the keyboard map, CI, and every as-built delta. |
| [`docs/adr/`](docs/adr/README.md) | Why it is shaped this way: Postgres as the only store · encryption at rest · Markdown as the canonical form · session cookies vs JWT · the monorepo and the one port. |
| [`docs/DEPLOY.md`](docs/DEPLOY.md) | Operator runbook: the invocation, first deploy, the mounted-key variant, the configuration reference, backups, the restore drill, key rotation, upgrades, TLS, password recovery, troubleshooting. |
| [`docs/API.md`](docs/API.md) | Every endpoint, status code and envelope rule, with the client-side half (autosave's retry and conflict contract) written down next to it. |
| [`docs/DATA-MODEL.md`](docs/DATA-MODEL.md) | Tables, indexes, the invariants the server relies on and who enforces each one. |
| [`docs/NAME-RULES.md`](docs/NAME-RULES.md) | The name rules: the character set, the 120-char cap, the `.md` rule, `new-file-<msepoch>`. |
| [`AGENTS.md`](AGENTS.md) | For whoever (human or agent) edits the code next: the command list, the layout conventions, the invariants that are easy to break. |

**The surface.** 24 HTTP operations are documented in `docs/API.md`'s 22-row contract table, and **all 24 are
registered** — verified against the compiled app with Fastify's `hasRoute`. The whole table is reachable through the
browser too: the tree, settings, the note editor (`/app/note/<id>`) and search (`GET /api/search` behind
`/app/search`) all have a page. `DELETE /api/users/:id` is a documented non-goal: destructive administration does not
exist. Every write except the credential trio needs the session cookie **and** the `X-CSRF-Token` double-submit;
`POST /api/auth/{setup,register,login}` are the exempt bootstrap calls.

**Roadmap.** The MVP was executed from
[`docs/plans/mvp/MVP-FULL-PLAN.md`](docs/plans/mvp/MVP-FULL-PLAN.md), which is kept as the historical plan of
record — architecture, repository map, data model, API contract, security model, CI design, runbook and the
PR-by-PR breakdown, with the deltas in [ADR-0003](docs/adr/0003-editor-mode.md) and
[`docs/ARCHITECTURE.md` §8](docs/ARCHITECTURE.md#8-where-the-build-differs-from-the-plan). Each PR was also a
self-contained work order in the same folder ([`MVP-01.md`](docs/plans/mvp/MVP-01.md) …
[`MVP-20.md`](docs/plans/mvp/MVP-20.md), indexed by [`docs/plans/mvp/README.md`](docs/plans/mvp/README.md));
post-MVP work is the PR-21…PR-30 backlog listed there and in that index.

## License

MIT — see [`LICENSE`](LICENSE).
