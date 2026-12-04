// @vitest-environment jsdom
/**
 * `/app/search`, in the app (docs/plans/mvp/MVP-17.md §6).
 *
 * Boots the **real application** — router, guards, providers, the query client the guards read — against
 * `test/treeApi.ts` for the tree and `test/searchApi.ts` for the search endpoint, because nearly every
 * criterion in this brief is a claim about two things at once. "Clicking a result opens that note" is a claim
 * about the row *and* the router; "the query survives navigation" is a claim about the URL *and* the box; the
 * debounce is a claim about a timer, a navigation and a `fetch`. A component mounted on its own could assert
 * none of them, and the stubbed `fetch` PR-08 established is what makes them assertable without a server: the
 * requests are recorded, so `?q=` travelling through the address bar into a request can be read as a fact
 * rather than as a hope.
 *
 * Three harness notes worth having before the first surprise:
 *
 * * The debounce test is the only one that installs fake timers, and it installs them **after** `bootAuth`,
 *   whose `waitFor` would otherwise wait on a clock nobody is turning. It then advances with
 *   `advanceTimersByTimeAsync` inside `act`, which is the one combination that fires the timer *and* lets the
 *   response it triggers arrive.
 * * The `?q=` the tests read is `router.state.location.search` — the value **after** `validateSearch` — not a
 *   string compared against an address bar. Comparing the raw string would let a test pass while the parameter
 *   was being parsed wrongly, and PR-12's "the URL is the state" is exactly what these tests are checking.
 * * `test/setup.ts` clears the query client between tests, so "one request" means one request *this page made*,
 *   not one that a warm cache would have made redundant. That is also why each test boots its own app instead
 *   of a shared `beforeEach`.
 */
import { API_ERROR_MESSAGES, ROUTES, type TreeResponse } from '@note-taker/contracts';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BootedApp } from '../../test/authHarness';
import { bootAuth, urlsTo } from '../../test/authHarness';
import { sessionUser } from '../../test/fakeApi';
import { makeSearchServer } from '../../test/searchApi';
import { folderNode, makeTreeServer, noteNode, testId } from '../../test/treeApi';
import { ROOT_LABEL } from '../tree/tree.selectors';
import { searchQueryKey } from './search.queries';
import { SEARCH_DEBOUNCE_MS } from './search-page';

const USER = sessionUser();
const F_WORK = testId('folder', 1);
const N_PLAN = testId('note', 2);
const N_IDEAS = testId('note', 3);
const N_SHOPPING = testId('note', 4);

/** One body with markup in it, because §6 asks which side of the render that lands on. */
const PLAN_BODY = 'the quarterly plan\n<script>window.hacked = true</script>\nafter the markup';

function fixture(): TreeResponse & { readonly contents: Record<string, string> } {
  return {
    folders: [folderNode(F_WORK, 'Work')],
    notes: [
      // A name hit *and* a body hit: its row has a highlighted name, a breadcrumb and a snippet.
      noteNode(N_PLAN, 'work plan', F_WORK),
      // A body hit only, so it ranks below the name hit — and it has no folder to be found in.
      noteNode(N_IDEAS, 'ideas', null),
      // Nothing about `plan`, so the corpus is not entirely matches.
      noteNode(N_SHOPPING, 'shopping', F_WORK),
    ],
    contents: {
      [N_PLAN]: PLAN_BODY,
      [N_IDEAS]: 'no plan here at all',
      [N_SHOPPING]: 'coffee, flour, salt',
    },
  };
}

async function bootSearch(path = '/app/search') {
  const tree = makeTreeServer(fixture());
  const search = makeSearchServer(tree);
  const booted = await bootAuth(path, {
    user: USER,
    tree,
    routes: { [`GET ${ROUTES.search}`]: search.stub },
  });
  return { ...booted, search };
}

function input(): HTMLInputElement {
  return screen.getByTestId('search-input') as HTMLInputElement;
}

/** The rows in the order the page rendered them, as note ids — what the ranking criteria are written against. */
function rowIds(): readonly string[] {
  return within(screen.getByTestId('search-results'))
    .getAllByRole('button')
    .map((row) => (row.getAttribute('data-testid') ?? '').replace('search-result-', ''));
}

function searchUrls(fake: BootedApp['fake']): readonly string[] {
  return urlsTo(fake, ROUTES.search);
}

async function resultsShown(): Promise<void> {
  await waitFor(() => expect(screen.getByTestId('search-results')).toBeTruthy());
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the query in the address bar', () => {
  it('runs the search a pasted URL asks for, in one request, in the server’s order', async () => {
    const { app, fake } = await bootSearch('/app/search?q=plan');

    // The box is prefilled from the URL rather than from a request: the URL is the query.
    expect(input().value).toBe('plan');
    await resultsShown();
    // One request, and the query on it is the query from the URL — not re-encoded, not trimmed away, and not
    // the draft of a keystroke nobody typed.
    expect(searchUrls(fake)).toEqual(['/api/search?q=plan']);
    // Name hit before body hit, which is `docs/API.md` #21's ranking and the one thing this list must not
    // re-decide.
    expect(rowIds()).toEqual([N_PLAN, N_IDEAS]);

    const row = screen.getByTestId(`search-result-${N_PLAN}`);
    expect(row.textContent).toContain('work plan.md');
    // The breadcrumb is the row's own `folderPath`, so a result list says where a note lives without asking
    // for the tree.
    expect(row.textContent).toContain('Work');
    expect(row.textContent).toContain('quarterly plan');
    // A note at the root has no folder to name, and gets the words `/app` already uses for it.
    expect(screen.getByTestId(`search-result-${N_IDEAS}`).textContent).toContain(ROOT_LABEL);
    expect(app.router.state.location.pathname).toBe('/app/search');
    expect(app.router.state.location.search).toEqual({ q: 'plan' });
  });

  it('never asks for a blank query, which is a state and not a request', async () => {
    const { fake } = await bootSearch('/app/search');

    expect(screen.getByTestId('search-empty')).toBeTruthy();
    expect(searchUrls(fake)).toEqual([]);
  });

  it('writes ?q= as you type and keeps it through the keys the list answers to', async () => {
    const { app, fake, user } = await bootSearch();

    await user.type(input(), 'pla');
    await waitFor(() => expect(searchUrls(fake)).toEqual(['/api/search?q=pla']));
    expect(app.router.state.location.search).toEqual({ q: 'pla' });

    // The keyboard is *inside* the page: it moves focus, and the query it inherits is untouched — which is the
    // half of "the query survives navigation within the page" that a URL alone cannot show.
    await user.keyboard('{ArrowDown}');
    expect(app.router.state.location.search).toEqual({ q: 'pla' });
    expect(input().value).toBe('pla');

    // A further keystroke is the same search, longer — not a second page nobody asked for.
    await user.type(input(), 'n');
    await waitFor(() => expect(searchUrls(fake)).toEqual(['/api/search?q=pla', '/api/search?q=plan']));
    expect(app.router.state.location.pathname).toBe('/app/search');
    expect(input().value).toBe('plan');
  });

  it('takes the query back out of the address bar when the box is empty again', async () => {
    const { app, fake, user } = await bootSearch();

    await user.type(input(), 'plan');
    await waitFor(() => expect(searchUrls(fake)).toEqual(['/api/search?q=plan']));
    await resultsShown();

    // The `type="search"` control's own ×, a Select-All and Backspace, and clearing by hand all end here. An
    // empty box is not a query, so the URL loses the **key** rather than carrying `?q=` — which would be a link
    // that reloads into a state the page cannot tell from "nobody typed anything" — and the list gives way to
    // the state it started in.
    await user.clear(input());
    await waitFor(() => expect(app.router.state.location.search).toEqual({}));
    expect(app.router.state.location.search).not.toHaveProperty('q');
    expect(screen.getByTestId('search-empty')).toBeTruthy();
    expect(screen.queryByTestId('search-results')).toBeNull();
    // …and the blank draft is never asked for: `searchQuerySchema` answers it `400 VALIDATION`, so two requests
    // in the whole test, not a third for the empty string.
    expect(searchUrls(fake)).toEqual(['/api/search?q=plan']);
  });

  it('comes back to the same search when you back out of a result', async () => {
    const { app, fake, user } = await bootSearch();

    await user.type(input(), 'plan');
    await resultsShown();
    await user.click(screen.getByTestId(`search-result-${N_PLAN}`));
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/app/note/${N_PLAN}`));

    app.router.history.back();
    await waitFor(() => expect(app.router.state.location.pathname).toBe('/app/search'));
    // The URL and the box agree again, and the box is showing the query rather than the empty state: this is
    // what makes a search a thing you can leave, and return to, without retyping it.
    expect(app.router.state.location.search).toEqual({ q: 'plan' });
    await resultsShown();
    expect(input().value).toBe('plan');
    // …and it came back without a second request for a query that is still fresh in the cache.
    expect(searchUrls(fake)).toEqual(['/api/search?q=plan']);
  });

  it('follows a query that arrives without a keystroke — a pasted link, or a navigate() from elsewhere', async () => {
    const { app } = await bootSearch('/app/search?q=plan');
    await resultsShown();
    expect(input().value).toBe('plan');

    // Deliberately not a write of this page's own: telling those two apart is what `written` is for, and the
    // difference is everything — follow your own write and the box eats whatever was typed while it was in
    // flight; ignore somebody else's and the box shows a query that is no longer the one running.
    await act(async () => {
      await app.router.navigate({ to: '/app/search', search: { q: 'kangaroo' } });
    });

    await waitFor(() => expect(screen.getByTestId('search-no-results')).toBeTruthy());
    expect(input().value).toBe('kangaroo');
  });

  it('runs the search a shared link spells as a number', async () => {
    // The one spelling the app never writes. Its own writes are quoted (`?q=%222024%22`) and come back as
    // strings, but a `?q=2024` a person typed, bookmarked or copied out of a history entry is JSON-decoded by
    // the router's codec into the number 2024 — and a year is a word somebody searches for. Before
    // `validateSearch` read scalars as text this reached the page as a number, which is a `TypeError` on `trim`
    // rather than the empty state a reviewer predicted; either way, §6's "loading a URL with `?q=` runs the
    // search" is what is asserted here, on the input the router hands the route.
    const { fake } = await bootSearch('/app/search?q=2024');

    await waitFor(() => expect(searchUrls(fake)).toEqual(['/api/search?q=2024']));
    expect(input().value).toBe('2024');
    expect(screen.queryByTestId('search-empty')).toBeNull();
    // Nothing in the fixture mentions 2024, so the honest answer is the no-results state naming the query — not
    // an empty box, and not a crash where the list should be.
    await waitFor(() => expect(screen.getByTestId('search-no-results').textContent).toContain('2024'));
  });

  it('debounces 250 ms: five keystrokes in 200 ms are one request', async () => {
    const { app, fake } = await bootSearch();
    // §5's number, pinned rather than paraphrased: the two advances below are written against it, so the test
    // cannot stay green while the page quietly debounces at some other interval.
    expect(SEARCH_DEBOUNCE_MS).toBe(250);
    // After `bootAuth`: its `waitFor` needs a real clock, and a page that mounted with nothing pending has
    // nothing scheduled.
    vi.useFakeTimers();

    // §6's criterion says *five* keystrokes, so this types five. Four would have made the sentence above a
    // paraphrase of the brief rather than a description of the test.
    let typed = '';
    for (const char of 'plans') {
      typed += char;
      fireEvent.change(input(), { target: { value: typed } });
    }

    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS - 50);
    });
    expect(searchUrls(fake)).toEqual([]);
    // The URL has not moved either, because the request is a consequence of the navigation rather than a peer
    // of it: one owner of the answer, and no window where a request and a URL disagree.
    expect(app.router.state.location.search).toEqual({});

    // Past the interval from the *last* keystroke, and only then.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS + 10);
    });
    expect(searchUrls(fake)).toEqual(['/api/search?q=plans']);
    expect(app.router.state.location.search).toEqual({ q: 'plans' });
    // The answer arrives on the same clock, so the page is not stranded on its loading state behind a timer —
    // and it is the answer to the query that was sent, the whole five-character one.
    expect(screen.getByTestId('search-no-results').textContent).toContain('plans');
  });
});

describe('a result', () => {
  it('gives the keyboard back to the box when the caret goes back to it', async () => {
    const { app, user } = await bootSearch('/app/search?q=plan');
    await resultsShown();

    input().focus();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByTestId(`search-result-${N_PLAN}`));
    expect(screen.getByTestId(`search-result-${N_PLAN}`).getAttribute('data-active')).toBe('true');

    // Not ↑, which the page handles, but the two ways a browser actually moves the caret out of a list: a
    // `Shift+Tab`, and a click on the field. Both used to leave the row index behind, which made the box answer
    // to a position nobody was on: `Enter` did nothing at all, and `↓` started from the row you had left.
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(input());
    expect(screen.getByTestId(`search-result-${N_PLAN}`).getAttribute('data-active')).toBe('false');

    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByTestId(`search-result-${N_PLAN}`));

    await user.keyboard('{Enter}');
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/app/note/${N_PLAN}`));
  });

  it('runs the search the box is holding when Enter arrives early, and opens no stale row', async () => {
    const { app, fake } = await bootSearch('/app/search?q=plan');
    await resultsShown();
    vi.useFakeTimers();

    fireEvent.change(input(), { target: { value: 'planx' } });
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS - 50);
    });
    // The new text is not a search yet, and the rows on screen are the server's answer to `plan`.
    expect(searchUrls(fake)).toEqual(['/api/search?q=plan']);
    expect(app.router.state.location.search).toEqual({ q: 'plan' });

    // `Enter` is the person saying "now", not "open the top row of `plan`" — those rows may not contain a single
    // answer to `planx`, and opening one of them is a note that has nothing to do with what the box says.
    fireEvent.keyDown(input(), { key: 'Enter' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // A second `Enter` in the same breath — the timer is already spent, and the navigation has not committed, so
    // the box is still ahead of the URL. Repeating the key must not schedule a second write of the same text.
    fireEvent.keyDown(input(), { key: 'Enter' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(searchUrls(fake)).toEqual(['/api/search?q=plan', '/api/search?q=planx']);
    expect(app.router.state.location.search).toEqual({ q: 'planx' });
    expect(app.router.state.location.pathname).toBe('/app/search');
    // The pending debounce is spent, not merely joined: nothing navigates again 250 ms later, and the page ends
    // on the answer to the query that was actually sent.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS + 10);
    });
    expect(searchUrls(fake)).toEqual(['/api/search?q=plan', '/api/search?q=planx']);
    expect(screen.getByTestId('search-no-results').textContent).toContain('planx');
  });

  it('opens the note it names', async () => {
    const { app, user } = await bootSearch('/app/search?q=plan');
    await resultsShown();

    await user.click(screen.getByTestId(`search-result-${N_IDEAS}`));
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/app/note/${N_IDEAS}`));
  });

  it('moves through the list with the arrows and opens with Enter', async () => {
    const { app, user } = await bootSearch('/app/search?q=plan');
    await resultsShown();

    input().focus();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByTestId(`search-result-${N_PLAN}`));
    // The row says it is the active one, so the keyboard's position is visible as well as audible.
    expect(screen.getByTestId(`search-result-${N_PLAN}`).getAttribute('data-active')).toBe('true');

    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByTestId(`search-result-${N_IDEAS}`));

    // Down past the end stays on the last row rather than falling off the page.
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByTestId(`search-result-${N_IDEAS}`));

    // Up returns to the box, which is where the text is.
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(screen.getByTestId(`search-result-${N_PLAN}`));
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(input());
    expect(screen.getByTestId(`search-result-${N_PLAN}`).getAttribute('data-active')).toBe('false');

    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/app/note/${N_IDEAS}`));
  });

  it('opens the top hit when Enter is pressed in the box', async () => {
    const { app, user } = await bootSearch('/app/search?q=plan');
    await resultsShown();

    input().focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/app/note/${N_PLAN}`));
  });

  it('opens nothing when the key does not belong to the box', async () => {
    const { app } = await bootSearch('/app/search?q=plan');
    await resultsShown();

    // Not a browser's event shape for a click — the only focusable things in this region are the box and the
    // rows, and a row would have set the active one — but the shape the region's own `onKeyDown` has to survive:
    // a key whose target is the region, at a moment when nothing is active. `Enter` there belongs to whatever
    // the region is inside, and "open the top hit" is a rule about the box, not about the page. A filter control
    // or any other focusable child added inside the region lands on this line first.
    fireEvent.keyDown(screen.getByTestId('search-page'), { key: 'Enter' });

    expect(app.router.state.location.pathname).toBe('/app/search');
    expect(screen.getByTestId('search-results')).toBeTruthy();
  });

  it('renders a snippet as text, with the highlight beside it', async () => {
    const { app, user } = await bootSearch('/app/search?q=plan');
    await resultsShown();

    const row = screen.getByTestId(`search-result-${N_PLAN}`);
    // §5's rule, made mechanical: the body's markup arrives as characters, no element is created for it, and
    // the highlight is a `<mark>` next to the text rather than a string with markup in it.
    expect(row.querySelector('script')).toBeNull();
    expect(row.innerHTML).toContain('&lt;script&gt;');
    expect(row.textContent).toContain('<script>window.hacked = true</script>');
    expect(Array.from(row.querySelectorAll('mark')).map((mark) => mark.textContent)).toContain('plan');

    // The row is still a button that opens a note, markup and all: a snippet is content, not a control surface.
    await user.click(row);
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/app/note/${N_PLAN}`));
  });
});

describe('the three answers', () => {
  it('counts what it found, in the same number as the rows on the page', async () => {
    const { user } = await bootSearch();

    // One hit, so the sentence has to be the singular one. A count nothing compares with the row count is
    // free to be wrong, which is exactly why the pair is asserted here rather than one of them alone.
    await user.type(input(), 'shopping');
    await resultsShown();
    expect(screen.getByTestId('search-count').textContent).toContain('1 note');
    expect(within(screen.getByTestId('search-results')).getAllByRole('button')).toHaveLength(1);

    await user.clear(input());
    await user.type(input(), 'plan');
    await waitFor(() => expect(screen.getByTestId('search-count').textContent).toContain('2 notes'));
  });

  it('opens nothing when the settled search has nothing to open', async () => {
    // The other half of the box's `Enter`: no rows, no pending text, so the key belongs to the page and the page
    // has no answer for it. Silently doing nothing is right; opening the top hit of *some* list would not be.
    const { app, user } = await bootSearch('/app/search?q=kangaroo');
    await waitFor(() => expect(screen.getByTestId('search-no-results')).toBeTruthy());

    input().focus();
    await user.keyboard('{Enter}');

    expect(app.router.state.location.pathname).toBe('/app/search');
    expect(screen.getByTestId('search-no-results')).toBeTruthy();
  });

  it('renders the empty state as the state it is', async () => {
    await bootSearch('/app/search');

    expect(screen.getByTestId('search-empty')).toBeTruthy();
    expect(screen.queryByTestId('search-no-results')).toBeNull();
    expect(screen.queryByTestId('search-error')).toBeNull();
    expect(screen.queryByTestId('search-results')).toBeNull();
  });

  it('renders a search with no hits as its own state', async () => {
    await bootSearch('/app/search?q=kangaroo');
    await waitFor(() => expect(screen.getByTestId('search-no-results')).toBeTruthy());

    expect(screen.getByTestId('search-no-results').textContent).toContain('kangaroo');
    expect(screen.queryByTestId('search-results')).toBeNull();
    expect(screen.queryByTestId('search-empty')).toBeNull();
    expect(screen.queryByTestId('search-error')).toBeNull();
  });

  it('renders the server’s answer to an over-long query as the error state, naming the field', async () => {
    // §6's example. `SEARCH_QUERY_MAX_LENGTH` is 200, and the client sends the query rather than trimming it
    // into silence, so the state under test is the server's `400 VALIDATION` and not a client-side guess.
    await bootSearch(`/app/search?q=${'x'.repeat(201)}`);
    await waitFor(() => expect(screen.getByTestId('search-error')).toBeTruthy());

    // The sentence has to come from `details[]`, and the assertion for that is the generic one: the envelope's
    // top-level `message` is the contract's *fixed* string for a VALIDATION ('the request body is not valid' —
    // one code covers a missing field, a 201-character query and a `limit` of `ten`), so a page that stopped at
    // `failureMessage()` would render it here and this file would still have been green, because its fake used
    // to put the specific words at the top level the way a fake invents them. The words asserted below are the
    // contract schema's own (Zod's, verbatim): `test/searchApi.ts` answers by parsing with `searchQuerySchema`
    // and mapping the issues the way `error-handler.ts` does, so nothing here is free to paraphrase the server.
    const message = screen.getByTestId('search-error-message').textContent ?? '';
    expect(message).toContain('200');
    expect(message).not.toContain(API_ERROR_MESSAGES.VALIDATION);
    expect(screen.queryByTestId('search-no-results')).toBeNull();
    expect(screen.queryByTestId('search-empty')).toBeNull();
    expect(screen.queryByTestId('search-results')).toBeNull();
  });

  it('offers a retry that asks again', async () => {
    const { fake, user } = await bootSearch(`/app/search?q=${'y'.repeat(201)}`);
    await waitFor(() => expect(screen.getByTestId('search-error')).toBeTruthy());
    expect(searchUrls(fake)).toHaveLength(1);

    await user.click(screen.getByTestId('search-retry'));
    await waitFor(() => expect(searchUrls(fake)).toHaveLength(2));
    // Still an error, because the same query is still too long — the retry is a request, not a fix.
    expect(screen.getByTestId('search-error')).toBeTruthy();
  });
});

describe('the corpus changing under the list', () => {
  it('re-reads a result list when a note it is showing is renamed in the sidebar', async () => {
    const { fake, tree, user } = await bootSearch('/app/search?q=plan');
    await resultsShown();
    expect(screen.getByTestId(`search-result-${N_PLAN}`).textContent).toContain('work plan.md');

    // The scenario the cache key cannot answer on its own: the sidebar is on *this* page, so a note can be
    // renamed under the list that is quoting its name — and `['search', userId, q]` is 30 s fresh by default, so
    // nothing except an invalidation makes that entry untrue-while-looking-fresh. A rename that leaves the list
    // naming `work plan` is the same bug as a row that 404s when it is clicked.
    await user.click(screen.getByTestId(`note-row-${N_PLAN}`));
    await user.keyboard('{F2}');
    await screen.findByTestId('rename-dialog');
    await user.clear(screen.getByTestId('rename-name'));
    await user.type(screen.getByTestId('rename-name'), 'annual');
    await user.click(screen.getByTestId('rename-submit'));

    // The invalidation is the tree mutation's own (`tree.mutations.ts`), taken by prefix because a rename is a
    // fact about the corpus rather than about one query. The list is mounted, so it re-reads rather than merely
    // being marked.
    await waitFor(() => expect(searchUrls(fake)).toEqual(['/api/search?q=plan', '/api/search?q=plan']));
    await waitFor(() =>
      expect(screen.getByTestId(`search-result-${N_PLAN}`).textContent).toContain('annual.md'),
    );
    // …and it was the rename that moved, not the assertion: the model behind both the sidebar and the search
    // fake really did change the row.
    expect(tree.tree().notes.find((note) => note.id === N_PLAN)?.name).toBe('annual');
  });
});

describe('a search that has not answered, or answered badly', () => {
  it('says it is searching while the request is open, and stops when it lands', async () => {
    const { search, user } = await bootSearch();
    const held = search.hold();

    await user.type(input(), 'plan');
    // The write is debounced, so `waitFor` is what arms the timer before the in-flight question is asked.
    await waitFor(() => expect(screen.getByTestId('search-loading')).toBeTruthy());
    expect(screen.getByTestId('search-loading').textContent).toContain('plan');
    expect(screen.queryByTestId('search-results')).toBeNull();

    held.release({ status: 200, body: { results: [] } });
    await waitFor(() => expect(screen.getByTestId('search-no-results')).toBeTruthy());
  });

  it('notes a refresh that failed instead of throwing the list away', async () => {
    const { app, search } = await bootSearch('/app/search?q=plan');
    await resultsShown();

    // A *background* refetch failing while the rows are on screen is PR-16's case: the rows stay, and so does
    // the sentence about them being possibly stale. Two queued failures, because `shouldRetryQuery` spends one
    // retry on a 500 before the query reports the error.
    const down = { status: 500, body: { error: { code: 'INTERNAL', message: 'nobody is home' } } };
    search.fail(down);
    search.fail(down);
    await act(async () => {
      await app.client.invalidateQueries({ queryKey: searchQueryKey(USER.id, 'plan') });
    });

    await waitFor(() => expect(screen.getByTestId('search-refresh-error')).toBeTruthy());
    expect(screen.getByTestId('search-results')).toBeTruthy();
    expect(screen.getByTestId('search-refresh-error').textContent).toContain('nobody is home');
  });
});
