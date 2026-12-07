# ADR-0004 — Database-backed session cookies, not JWTs

## Status

Accepted (decided with the stack choice during MVP planning; recorded here by PR-20). Implemented by PR-07
(`auth/`, `http/cookies.ts`, `plugins/{csrf,auth-guard}.ts`, the `sessions` table) and consumed by PR-08's UI,
PR-16's password change and sign-out-everywhere. Not superseded.

## Context

The README asked for "very basic authentication, username+password". The stack choice (a Fastify API serving a
same-origin React SPA from one port) decided the transport before anyone chose a token format: the client is a
**browser on the same origin as the API**, so a cookie is the credential the browser already knows how to carry,
and the interesting problems become *revocation* and *cross-site request forgery* rather than *key distribution*.

Forces:

* Logout, "sign out everywhere", a password change, and an operator's `reset-password.js` all have to make an
  existing credential **stop working immediately**, on a machine that may be a laptop in a train.
* There is exactly one server. There is no second service to hand a bearer token to, no mobile app, no
  third-party API consumer, and no offline verification requirement.
* There is no outbound email, so a lost password is recovered by a script on the host (`docs/DEPLOY.md` §8) —
  which means the credential's lifetime must be bounded by something the server controls, not by a client's
  willingness to discard a token.
* A same-origin cookie session plus a body-carrying `POST` is the classic CSRF setup, and the app has no
  user-supplied HTML to hide behind a `SameSite=Strict` story alone.

## Decision

**Opaque, high-entropy session tokens, stored server-side as a SHA-256 hash, delivered in an `HttpOnly` cookie,
with a double-submit CSRF token for every mutation.**

* **Token.** 32 random bytes from the CSPRNG, `base64url` (43 characters, no `+`, `/` or `=`):
  `newToken()` in `apps/server/src/auth/tokens.ts`. Same generator as the CSRF token, because they are the same
  kind of secret — opaque, high-entropy, server-minted.
* **At rest.** `sessions.token_hash` holds `sha256(token)` and nothing else. The hash is what the server looks a
  session up *by*, never what it hands to the browser, so a database dump cannot sign a cookie. SHA-256 rather
  than argon2 here is not an inconsistency: argon2 slows down **low-entropy** inputs; this input is uniformly
  random, a fast hash is the right primitive, and it has to be fast because it runs on every authenticated
  request. Passwords do get argon2id (`auth/passwords.ts`), one salt each.
* **Cookie.** `note_session`: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` when `SECURE_COOKIES=true`,
  `Max-Age` from `SESSION_TTL_DAYS` (default 30; production refuses > 365).
* **Authoritative revocation.** `sessions.user_id REFERENCES users(id) ON DELETE CASCADE`, `token_hash` as the
  primary key, `expires_at` alongside it. `POST /api/auth/logout` deletes **the row** — clearing the cookie
  alone would be replayable by a request that simply never sends cookies. `logout-all` deletes every row for the
  user; a password change rotates the acting session and deletes all the others in one transaction;
  `reset-password.js` deletes that user's sessions; deleting a user cascades to everything.
* **Rotation.** A new session is minted on login and on password change, so a stolen token does not survive an
  event the user can perform deliberately.
* **CSRF.** Every `POST`/`PUT`/`PATCH`/`DELETE` carries `X-CSRF-Token` echoing the non-`HttpOnly` `note_csrf`
  cookie (`Max-Age` 1 day, deliberately shorter than the session). `GET /api/auth/status` issues the pair and
  every `setup`/`login`/`register`/`logout` response re-issues it. `login`/`setup`/`register` are exempt
  (`CSRF_EXEMPT_ROUTES`) because a first-time browser has no cookie to echo; they are covered by the
  `Origin`/`Sec-Fetch-Site` half instead, which is applied to **every** mutation, exempt ones included. The pair
  is deliberately **not** bound to a `sessions` row: double-submit equality plus the origin check is what does
  the binding in a single-instance MVP.
* **Rate limiting.** Login attempts are limited per `lower(username)` + address in a sliding window
  (`LOGIN_RATE_LIMIT_MAX`, default 10/15 min), with the slot taken **as the request arrives** rather than when
  its outcome is known, and `auth_attempts` rows as durable evidence a process restart does not erase.
* **Ambiguous `401`s are declared ambiguous.** `POST /api/auth/password` sits behind `guard.requireAuth`, so one
  code covers an expired session, a wrong `currentPassword`, and a session deleted mid-write. The client
  (`apps/web/src/lib/api.ts`) asks `GET /api/auth/session` — which answers `{ user: null }` rather than `401`, so
  it cannot loop — and only fires its app-wide expiry hook when *that* says gone.

## Consequences

**Bought:**

* **Revocation is one `DELETE`.** There is no cache to invalidate, no blacklist to keep, no clock skew, and no
  window in which a revoked-but-unexpired token still works.
* **No signing key to manage.** No `jwks` endpoint, no key rotation ceremony, no algorithm-confusion surface
  (`alg: none`, RS256-as-HS256), and nothing in the database that could be used to mint a fresh credential — the
  table holds hashes.
* **The browser does the transport.** No `Authorization` header in `localStorage` (which is readable by any XSS
  and survives a logout), and no refresh-token machinery.
* **Server-controlled expiry with a durable record.** `expires_at` plus `auth_attempts` mean "when was this
  session minted, and did anyone brute-forcing that username succeed?" are answerable after a restart.

**Paid, deliberately:**

* **Every authenticated request touches Postgres** (a `token_hash` lookup). That is the honest cost of
  authoritative sessions; it is a primary-key lookup on an indexed column and it buys the ability to sign
  somebody out. `DB_POOL_MAX` is the knob, and no in-process session cache exists — a cache would reintroduce
  exactly the revocation window this decision exists to remove.
* **CSRF is a real mechanism with real rules, not a side effect of a header.** It is an app-wide `onRequest`
  hook, which means a mutation with neither a session nor a valid `X-CSRF-Token` is refused `403` and never
  reaches the session check — so `401` means "the token half was fine; the session is not". `docs/API.md`
  states that order because a client has to branch on it (the SPA treats `403` as refresh-and-replay-once and
  `401` as route-to-sign-in).
* **The origin check must know the real authority.** The origin a request is measured against is the API's own
  `protocol` + `Host`; with `TRUST_PROXY=true` the **last** `X-Forwarded-Host`/`X-Forwarded-Proto` pair wins,
  because a proxy that rewrites `Host` would otherwise answer every same-origin browser mutation with `403`.
  Hence `changeOrigin: false` in `apps/web/vite.config.ts` and the nginx block in `docs/DEPLOY.md` §8.
* **No bearer token to hand to a non-browser client.** A CLI is fine (it can hold cookies and echo the CSRF
  header), but a third-party integration wanting a scoped API token is a new decision, not an extension of this
  one. Passkeys/WebAuthn are backlog PR-21 and would be an additional door, not a replacement for this one.
* **The rate-limit window is per process.** Single container, so one window; a horizontally-scaled deployment
  would need it in the database (or a shared store) before it meant what it claims to mean.

## Alternatives rejected

* **Stateless JWT access tokens (+ refresh tokens).** Rejected on revocation, which is the whole product
  requirement: logout, sign-out-everywhere, password change and password recovery all have to end a session
  *now*, and a signed token is valid until it expires no matter what the server decides. The usual answers each
  cost the thing the format was for: a `jti` blacklist is a database table of sessions with extra steps and key
  juggling; a short TTL plus a refresh endpoint re-creates the session table one request later; a token version
  column is the same table with a worse name. It also buys a signing key, its rotation, and an
  algorithm-confusion surface, in exchange for one avoided indexed lookup.
* **Tokens in `localStorage` with an `Authorization` header.** Rejected as strictly weaker than the cookie it
  replaces in this topology: it survives logout and session deletion, it is readable by any injected script (and
  this app renders user text), and it forces a CORS story the same-origin deployment does not need.
* **HTTP-only basic auth.** Rejected: no revocation at all (the browser caches the credential), no logout, and a
  password on the wire of every request.
* **Sessions in a cookie signed with an app secret, no database row.** Rejected because it is a JWT by another
  name: nothing to delete, so nothing to revoke.
* **Server-rendered HTML with the session as the only state.** Not rejected as an architecture so much as
  out-of-scope: the product is an interactive editor with an optimistic tree, and the plan §5 records the SPA as
  the chosen shape.

## As built

| Concern | Where |
| --- | --- |
| Token generation & hashing | `apps/server/src/auth/tokens.ts` (`newToken`, `hashToken`, `sessionExpiresAt`) |
| Cookie attributes | `apps/server/src/http/cookies.ts` (names and flags in its header table) |
| The `sessions` table | `apps/server/src/db/schema.ts`; [`../DATA-MODEL.md`](../DATA-MODEL.md) §2 `sessions` |
| The guard & the guard order | `apps/server/src/plugins/auth-guard.ts`, `apps/server/src/plugins/csrf.ts`, `registerAuth()` in `apps/server/src/app.ts` |
| Rotation, logout, logout-all, password change | `apps/server/src/services/auth.service.ts`, `routes/auth.routes.ts` |
| Rate limit + durable evidence | `apps/server/src/http/rate-limit.ts`, `db/repositories/auth-attempts.repo.ts` |
| The client's half | `apps/web/src/lib/api.ts` (`403` replay-once, `401` → sign-in, the session probe for ambiguous `401`s), `apps/web/src/features/auth/session.tsx` |
| Tests | `auth/tokens.test.ts`, `http/cookies.test.ts`, `plugins/csrf.test.ts`, `routes/auth.routes.int.test.ts`, `services/auth.service.int.test.ts`, `routes/cross-user.int.test.ts`, `apps/web/e2e/auth.spec.ts` |
| The prose | [`../API.md`](../API.md) (Conventions: Auth, CSRF) and [`../DEPLOY.md`](../DEPLOY.md) §4, §8 (TLS, recovery) |
