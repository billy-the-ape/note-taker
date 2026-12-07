/**
 * The auth-shaped half of the test harness (docs/plans/mvp/MVP-08.md §7).
 *
 * `bootAuth` is `renderApp` plus a stubbed auth API, because five files need the same eight routes and a
 * sixth that forgets two of them would fail for a reason that has nothing to do with what it is testing.
 * Out of the test files and in here for the same reason `renderApp` exists: the alternative is the same
 * table pasted until one copy drifts.
 *
 * The stub keeps a mutable `user`, so `POST /api/auth/logout` can genuinely end the session the way
 * §9.2 #6 does: after it answers, `GET /api/auth/session` says nobody is home. A harness whose session
 * stub never changed could not tell a real sign-out from one that only hid the form.
 */
import { ROUTES } from '@note-taker/contracts';
import { screen, waitFor } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { expect, vi } from 'vitest';

import type { Reply, Stub } from './fakeApi';
import { fakeApi, sessionReply, sessionUser, statusReply } from './fakeApi';
import { renderApp } from './renderApp';
import { makeTreeServer, type TreeServer } from './treeApi';

export const TEST_USERNAME = 'ada.lovelace';
/** Long enough to clear `passwordSchema`, so a failure means what it says. */
export const TEST_PASSWORD = 'correct horse battery';

export interface Installation {
  readonly needsSetup?: boolean;
  readonly registrationOpen?: boolean;
  readonly user?: ReturnType<typeof sessionUser> | null;
  /** What a credential call answers. Defaults to "yes, and here is your session". */
  readonly credentialReply?: () => Reply;
  /** What `POST /api/auth/logout` answers. */
  readonly logoutReply?: () => Reply;
  /**
   * Routes this boot deliberately does **not** answer, so `fakeApi`'s default `500 INTERNAL` fires. That
   * default is the closest a stubbed table gets to a server that is up and unhappy, which is what the
   * "the API could not answer" tests are about — leaving a route out silently would instead answer the
   * success case and make the test pass for the wrong reason.
   */
  readonly noReply?: readonly ('setup' | 'register' | 'login' | 'logout')[];
  /**
   * The tree endpoints, answered by the in-memory model in `test/treeApi.ts` rather than by a table.
   *
   * Every boot has one, because PR-12 made `/app` the home page: a sign-in test that ends at home now asks
   * for a tree whether or not it meant to, and the fake's default `500` would put a red sidebar in a test
   * about passwords. `true` means "a tree exists and it is empty"; a `TreeServer` built by the test brings
   * its own folders and notes. An entry in `routes` still wins over the model, so a test that wants a dead
   * tree endpoint says so.
   */
  readonly tree?: TreeServer | true;
  /**
   * Extra routes this boot answers, by `` `${method} ${path}` `` — the shape `fakeApi`'s table is keyed by, so
   * the path has no query string in it (`GET /api/search`, not `GET /api/search?q=plan`).
   *
   * It exists for the endpoints `treeApi` does not model: PR-17's `GET /api/search` is the first one, and
   * `test/searchApi.ts` is its model. Entries here win over both the auth stubs above and the tree model below,
   * which is what lets one test say "answer *this* route differently today" — and, in the other direction, what
   * makes a missing entry answer the model's `no stub` 500 rather than quietly succeed.
   */
  readonly routes?: Readonly<Record<string, Stub>>;
}

export interface BootedApp {
  readonly fake: ReturnType<typeof fakeApi>;
  readonly app: ReturnType<typeof renderApp>;
  readonly user: UserEvent;
  /** The tree model answering this boot's tree requests. */
  readonly tree: TreeServer;
}

/**
 * Stubs the auth endpoints and boots the app at `path`.
 *
 * `GET /api/auth/session` is served from the same mutable `user` the credential routes write, which is
 * what makes a sign-out test honest rather than optimistic: whatever the next navigation asks, the stub
 * answers with the truth this table has been told.
 */
export async function bootAuth(path: string, install: Installation = {}): Promise<BootedApp> {
  let user: ReturnType<typeof sessionUser> | null = install.user ?? null;
  let needsSetup = install.needsSetup ?? false;
  // An honest answer is not the same as an *available* answer: `setup` changes the install, and the
  // client only finds out by asking `GET /api/auth/status` again. The latch is consumed on the read, not
  // on the POST, so a client that keeps its 30-second cached answer (`staleTime`, and `ensureQueryData`
  // does not re-ask a fresh entry) keeps seeing `needsSetup: true` here exactly as it would in a browser.
  // Flipping the flag inside the credential reply instead — which the first version of this harness did
  // — is how that bug passed review once already.
  let mustReaskStatus = false;

  const credential: Stub = ({ path }) => {
    if (install.credentialReply !== undefined) return install.credentialReply();
    user = sessionUser({ username: TEST_USERNAME, role: needsSetup ? 'owner' : 'member' });
    // Only `setup` moves a status boolean: `login` cannot run before an owner exists, and `register`
    // requires one. The other two leave the install exactly as it was.
    if (path === ROUTES.auth.setup) mustReaskStatus = true;
    return { status: 200, body: { user } };
  };

  const answered = (name: 'setup' | 'register' | 'login' | 'logout'): boolean =>
    !(install.noReply ?? []).includes(name);

  const routes: Record<string, Stub> = {
    [`GET ${ROUTES.auth.status}`]: () => {
      // The read is what earns the new answer, and only the first read after the install moved.
      if (mustReaskStatus) {
        needsSetup = false;
        mustReaskStatus = false;
      }
      return statusReply(needsSetup, install.registrationOpen ?? false);
    },
    [`GET ${ROUTES.auth.session}`]: () => sessionReply(user),
  };
  if (answered('setup')) routes[`POST ${ROUTES.auth.setup}`] = credential;
  if (answered('register')) routes[`POST ${ROUTES.auth.register}`] = credential;
  if (answered('login')) routes[`POST ${ROUTES.auth.login}`] = credential;
  if (answered('logout')) {
    routes[`POST ${ROUTES.auth.logout}`] =
      install.logoutReply ??
      (() => {
        user = null;
        return { status: 204 };
      });
  }
  // Last, so a test's own table wins: the auth pair and the tree model are defaults, and the only way a test
  // can say "today this one answers differently" is for its entry to be the one that is consulted.
  if (install.routes !== undefined) Object.assign(routes, install.routes);

  // One model, wired to the fake *and* handed back: a test that queues a failure on the handle it was given
  // must be queueing it on the thing that answers the requests.
  const treeServer: TreeServer =
    install.tree === undefined || install.tree === true ? makeTreeServer() : install.tree;

  const fake = fakeApi(routes, { fallback: treeServer.stub });
  // `lib/api.ts` reads `globalThis.fetch` at call time, so the module-level client the guards use goes
  // through this stub too — no injection, no `vi.mock`, and the real wrapper still runs.
  vi.stubGlobal('fetch', fake.fetch);

  const app = renderApp(path);
  // The guard awaits the boot pair in the root route's `beforeLoad`, so until that pair has answered the
  // router has nothing to render and every query in the calling test would fail against an empty `<div>`.
  // Waiting here rather than in each test is the point: a helper that hands back a half-booted app is a
  // helper that gets misused, and the assertion says which half of "booted" has to be true.
  await waitFor(() => expect(app.router.state.isLoading).toBe(false), { timeout: 3000 });

  return {
    fake,
    app,
    user: userEvent.setup(),
    tree: treeServer,
  };
}

/** Fills the shared credential form's boxes and presses its button. */
export async function submitForm(
  user: UserEvent,
  mode: 'login' | 'setup' | 'signup',
  values: {
    readonly username?: string;
    readonly password?: string;
    readonly confirmPassword?: string;
  } = {},
) {
  if (values.username !== undefined) {
    await user.type(screen.getByTestId(`${mode}-username`), values.username);
  }
  if (values.password !== undefined) {
    await user.type(screen.getByTestId(`${mode}-password`), values.password);
  }
  if (values.confirmPassword !== undefined) {
    await user.type(screen.getByTestId(`${mode}-confirm`), values.confirmPassword);
  }
  await user.click(screen.getByTestId(`${mode}-submit`));
}

/** A failure in the envelope PR-05 defined, so a failure test fails the way the server fails. */
export function failure(
  status: number,
  code: string,
  message: string,
  extra: { readonly headers?: Readonly<Record<string, string>>; readonly details?: readonly unknown[] } = {},
): Reply {
  return {
    status,
    ...(extra.headers === undefined ? {} : { headers: extra.headers }),
    body: {
      error: {
        code,
        message,
        ...(extra.details === undefined ? {} : { details: extra.details }),
        requestId: 'req_test_0123456789abcdef0123456789abcd',
      },
    },
  };
}

/** The requests the fake recorded for one route, oldest first. */
export function callsTo(fake: ReturnType<typeof fakeApi>, path: string) {
  return fake.calls.filter((call) => call.path === path);
}

/**
 * The **urls** the client sent to `path`, in order — the question `callsTo` cannot ask, because its rows are
 * deliberately `{ method, path, body }` (see `Recorded`). Query-string rules live here: whether a folder
 * delete carried `?cascade=true` is a fact about a request, not about the route it hit.
 */
export function urlsTo(fake: ReturnType<typeof fakeApi>, path: string): readonly string[] {
  return fake.requests.filter((request) => request.path === path).map((request) => request.url);
}
