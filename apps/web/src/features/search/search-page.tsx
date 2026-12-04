/**
 * `/app/search` — the screen (docs/plans/mvp/MVP-17.md §4, §5).
 *
 * The route file is three lines; the decisions worth reading are here. There are four of them, and the first
 * three are the same argument: **the URL holds the query, the input holds the keystrokes, and only one
 * direction between them is a fact.**
 *
 * ## 1. `?q=` is the query, so a pasted URL is a search
 *
 * The request is driven by `?q=`, never by the input's value. That single ordering is what makes §6's
 * "loading a URL with `?q=` runs the search" true on the first render rather than after a round trip through
 * local state, what makes the result list shareable and reloadable, and what keeps PR-12's rule (`routes/
 * app/route.tsx`: the URL is the selection) from being quietly broken by a second, per-component idea of what
 * was searched for. It is also why the input keeps its own `draft`: a URL that changed on every keystroke
 * would push fifty history entries to undo one typo, so the write is `replace`d, and a draft that jumped back
 * to the URL on every write would eat the keystroke typed during the navigation.
 *
 * ## 2. The debounce is on the *navigation*, so it is on the request
 *
 * 250 ms (§5), measured with fake timers in `search-page.test.tsx`: five keystrokes in 200 ms are one request,
 * not five. Debouncing the fetch instead would leave the URL lagging behind the box — one more pair of
 * answers to the same question, which is the bug this repo keeps naming (AGENTS: one renderer, one owner of
 * one string). The cost is a `written` ref: after this component writes the URL it must not read its own
 * write back as somebody else's navigation, and the only honest way to tell those apart is to remember what
 * it wrote. Back/forward and a pasted link are "somebody else", and both move the draft.
 *
 * ## 3. Three failures, three shapes — and a fourth that is not a failure
 *
 * No query typed, no hits, and nobody answered are three different sentences (§6), so they are three
 * different blocks with three different ids. The error half follows PR-16's rule verbatim — gate on
 * `isError && !data`, never on `isError` — because a background refetch that fails keeps its data, and a
 * result list you can still read should not be replaced by a screen about the refetch. The state that is
 * *not* a failure is the empty one: `searchQuerySchema` refuses a blank `q` (docs/API.md #21: an empty search
 * is a UI state, not a request), so the page renders an intro instead of asking, and never shows the server's
 * `400 VALIDATION` for a box somebody has not typed in yet.
 *
 * A query **longer** than `SEARCH_QUERY_MAX_LENGTH` is left to the server on purpose. The brief's example
 * error state is exactly that case, and the client's answer to it is the interesting one: the request is sent,
 * `400 VALIDATION` comes back, and it renders as the error state rather than as "no results" — which it would
 * be, silently, if anything here trimmed or truncated the query on the way out. What that state *says* is the
 * half a test fake can quietly get wrong: the envelope's top-level `message` is the contract's fixed string
 * ('the request body is not valid' — the shape is shared with every body error, so it cannot name the field),
 * and the sentence about `q` is in `details[]`. `searchFailureMessage` reads the detail, the way PR-07's
 * credential forms read theirs (`fieldErrorsFromDetails`), and falls back to the generic message when the
 * server named no field. (Trailing whitespace is the one exception to sending what the box said, and it is the
 * server's own trim: `searchQuerySchema` trims, so a query of spaces would be a `400` about a box that looks
 * empty. Blank-in, blank-out.)
 *
 * ## 4. Keyboard selection is DOM focus, not a combobox — and `Enter` means "now"
 *
 * ↑ ↓ move the focus between the input and real buttons, and `Enter` is `Enter`. There is no popup and no
 * `aria-activedescendant`, so there is no `role="listbox"` to keep coherent: what a screen reader hears is a
 * list of buttons with names and locations, and the arrow keys are a shortcut on top of that rather than the
 * only way through it.
 *
 * Two rules keep that honest, and neither is about an index. **The box owns the cursor:** the input's
 * `onFocus` clears the active row, because the row you were about to press is not the row you are on once the
 * caret has moved by `Shift+Tab`, by a click, or by a browser restoring focus — and a stale index makes `↓`
 * skip a row or freeze it (the same-value `setState` never re-focuses anything) and makes `Enter` in the box
 * answer as if a row were still active. **`Enter` means the query in the box, not the query on the wire:** the
 * rows on screen belong to `?q=`, which lags the keystrokes by §2's debounce, so while the two disagree `Enter`
 * spends the pending write and runs *this* search immediately rather than opening the top hit of the previous
 * one (whose rows may not even contain an answer to the text in the box). Once they agree, `Enter` opens the
 * top-ranked hit, because the ranking is the server's (§9.2 #21) and after a pause the top row is the answer to
 * "which one did they mean".
 */
import type { SearchResult } from '@note-taker/contracts';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';

import { ROOT_LABEL } from '../tree/tree.selectors';
import { searchFailureMessage } from './search.api';
import { trimmedQuery, useSearchResults } from './search.queries';
import { SearchResults } from './search-results';

/** §5's debounce: long enough to survive a word, short enough that a pause feels like an answer. */
export const SEARCH_DEBOUNCE_MS = 250;

/** Where the caret is in the list: a row index, or `null` for the search box. */
type ActiveRow = number | null;

/**
 * The screen.
 *
 * `onOpenNote` is handed in by the route rather than read from `useApp()`: `features/**` does not import from
 * `routes/**` anywhere else in this app (the shell's context is a route-level concern), and a screen that took
 * the shell's `openNote` through a prop is the same component with one less thing it is allowed to reach.
 */
export function SearchPage({ onOpenNote }: { readonly onOpenNote: (result: SearchResult) => void }) {
  const { q } = useSearch({ from: '/app/search' });
  const navigate = useNavigate();
  const urlQuery = q ?? '';
  const trimmed = trimmedQuery(urlQuery);

  const [draft, setDraft] = useState(urlQuery);
  // The last query this component put in the address bar. Not state: writing it must not re-render anything,
  // and the only question it answers ("was this URL change mine?") is asked during an effect.
  const written = useRef(urlQuery);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rows = useRef<Array<HTMLButtonElement | null>>([]);
  const [activeRow, setActiveRow] = useState<ActiveRow>(null);

  // 1. Somebody else moved the URL — the back button, a pasted link, a `navigate()` from elsewhere in the
  //    shell. Follow it. A write of our own is not "somebody else", which is what `written` is for: read back
  //    blindly, this effect would replace the text typed during the navigation with the text that was sent.
  useEffect(() => {
    if (urlQuery === written.current) return;
    written.current = urlQuery;
    setDraft(urlQuery);
  }, [urlQuery]);

  // The one way this component moves the address bar, so the debounce and `Enter` cannot grow two ideas of what
  // a write looks like. `replace`, or undo walks through `p`, `pl`, `pla` … instead of out of the page.
  const write = useCallback(
    (value: string): void => {
      written.current = value;
      void navigate({
        to: '/app/search',
        replace: true,
        // An emptied box drops the parameter rather than sending `?q=`, so the URL of "nothing searched for"
        // is the URL of "nothing searched for". Spelled as a spread rather than as `q: undefined` because
        // `exactOptionalPropertyTypes` makes "absent" and "present and undefined" different things, and the
        // address bar should only ever see the one it means. A box of only spaces is that same box emptied:
        // `searchQuerySchema` refuses it, and the state it renders is the empty one.
        search: trimmedQuery(value).length === 0 ? {} : { q: value },
      });
    },
    [navigate],
  );

  // 2. Debounce the write, and therefore the request. `draft === written.current` is the quiet case as well as
  //    the finished one: a mount at `?q=plan` has nothing pending and must not schedule a navigation to the URL
  //    it is already on.
  //
  // The timer is kept in a ref so a key can spend it: `Enter` is a person saying "now", and a debounce that
  // outlived that key would make them wait — or, worse, leave a handler free to open a row of the query before.
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (draft === written.current) return;
    const timer = setTimeout(() => {
      pending.current = null;
      write(draft);
    }, SEARCH_DEBOUNCE_MS);
    pending.current = timer;
    return () => {
      clearTimeout(timer);
      if (pending.current === timer) pending.current = null;
    };
  }, [draft, write]);

  const search = useSearchResults(urlQuery);
  const results = search.data?.results ?? [];
  const hasResults = search.data !== undefined;
  // PR-16's rule, verbatim: `isError` alone is not "nothing here", it is "this may be stale", and a list
  // somebody can still read is not worth an error screen about the refresh that failed.
  const showError = search.isError && !hasResults;

  // 3. A new query is a new ranking: the row you were about to press is not the row that means the same thing.
  useEffect(() => {
    setActiveRow(null);
  }, [trimmed]);

  // 4. The keyboard's position is a real focus, so a screen reader says the row it is on.
  useEffect(() => {
    if (activeRow === null) return;
    rows.current[activeRow]?.focus();
  }, [activeRow]);

  const registerRow = useCallback((index: number, element: HTMLButtonElement | null) => {
    // Written by React on mount and cleared with `null` on unmount. Slots past the current list can go stale,
    // and that is harmless: the two keys below clamp to `results.length`, so nothing focuses a row that is not
    // on the page.
    rows.current[index] = element;
  }, []);

  const openRow = useCallback(
    (index: number) => {
      const result = results[index];
      if (result !== undefined) onOpenNote(result);
    },
    [onOpenNote, results],
  );

  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === 'ArrowDown' && results.length > 0) {
      event.preventDefault();
      setActiveRow((current) => Math.min((current ?? -1) + 1, results.length - 1));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (activeRow === null || activeRow === 0) {
        setActiveRow(null);
        inputRef.current?.focus();
        return;
      }
      setActiveRow(activeRow - 1);
      return;
    }
    // `Enter` on a row is the row's own — a focused button is a click. This is the *box*, and the box has two
    // things it can mean (§4): "run the search I have just typed", while its text and the address bar disagree,
    // and "open the top hit" once they agree. Opening a row of the *previous* query is neither, and it is the
    // bug a debounce-sized window makes easy to ship: those rows are the server's answer to a shorter text.
    if (event.key === 'Enter') {
      if (activeRow !== null) return;
      if (event.target !== inputRef.current) return;
      if (trimmedQuery(draft) !== trimmed) {
        event.preventDefault();
        // Spend the debounce rather than race it. The `!== null` test is defensive — while the box is ahead of
        // the URL there is normally a timer — but a handler that cleared nothing or cleared twice would be a
        // second navigation waiting 250 ms later, and this one line is cheaper than proving the invariant.
        if (pending.current !== null) {
          clearTimeout(pending.current);
          pending.current = null;
        }
        write(draft);
        return;
      }
      if (results.length === 0) return;
      event.preventDefault();
      openRow(0);
    }
  }

  return (
    // The `<search>` landmark, not a `div` with a role on it: this *is* the app's search facility, so a screen
    // reader can jump to it by name — and it is what the a11y lint asks for once the keyboard shortcut below is
    // read correctly (a shortcut aimed at a named region, not a click handler stapled to a layout box).
    <search
      aria-label="Search notes"
      className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6"
      data-testid="search-page"
      onKeyDown={onKeyDown}
    >
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold text-ink">Search</h1>
        <input
          ref={inputRef}
          // §4's id. The region is already named, so the field's own label says what goes in it.
          data-testid="search-input"
          type="search"
          aria-label="Search query"
          placeholder="Search names, folder paths and text"
          autoComplete="off"
          spellCheck={false}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onFocus={() => {
            // The caret is the keyboard's position, so wherever it goes, the row index goes with it — including
            // when it moves by `Shift+Tab` or a click rather than by ↑. See the header's §4: a stale index makes
            // ↓ skip or freeze and makes `Enter` in the box a no-op.
            setActiveRow(null);
          }}
          className="h-10 w-full max-w-xl rounded-md border border-line bg-surface px-3 text-base text-ink
            placeholder:text-ink-muted placeholder:opacity-70 focus:outline-none focus:ring-2 focus:ring-brand
            focus:ring-offset-1 focus:ring-offset-paper"
        />
        <p className="text-sm text-ink-muted" data-testid="search-hint">
          A whole phrase, matched inside names, folder paths and note text. Arrow keys move through the
          results, and Enter runs the search — once it has settled, it opens the top one.
        </p>
      </header>

      {trimmed.length === 0 ? (
        <div className="max-w-xl" data-testid="search-empty">
          <h2 className="text-lg font-semibold text-ink">Nothing to search for yet</h2>
          <p className="mt-1 text-sm text-ink-muted">
            Type a word above. The address bar keeps up with you, so a search is a link you can send to
            somebody — and opening that link runs the search again.
          </p>
        </div>
      ) : showError ? (
        <div className="max-w-xl" data-testid="search-error">
          <h2 className="text-lg font-semibold text-ink">The search did not come back</h2>
          <p className="mt-1 text-sm text-danger" data-testid="search-error-message">
            {searchFailureMessage(search.error)}
          </p>
          <p className="mt-2 text-sm text-ink-muted">
            Nothing of yours is lost: this is the reading that failed.
          </p>
          <button
            type="button"
            data-testid="search-retry"
            onClick={() => {
              void search.refetch();
            }}
            className="mt-3 rounded-md border border-brand bg-brand px-3 py-1.5 text-sm text-white hover:opacity-90"
          >
            Try again
          </button>
        </div>
      ) : !hasResults ? (
        <p className="text-sm text-ink-muted" data-testid="search-loading">
          Searching for “{trimmed}”…
        </p>
      ) : results.length === 0 ? (
        <div className="max-w-xl" data-testid="search-no-results">
          <h2 className="text-lg font-semibold text-ink">Nothing matches “{trimmed}”</h2>
          <p className="mt-1 text-sm text-ink-muted">
            A note is matched by the whole phrase, so a shorter word is more likely to find something. A note
            at the top of the tree has no folder to be found in: its location is {ROOT_LABEL}.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {/* PR-16's other half: a failed *background* refetch takes nothing away from the rows on screen, so it
              is a note beside the list rather than a screen over it. Saying nothing here would be the
              silently-stale case that file names. */}
          {search.isError ? (
            <p className="text-sm text-danger" data-testid="search-refresh-error" role="status">
              The results below may be out of date: {searchFailureMessage(search.error)}
            </p>
          ) : null}
          <p className="text-sm text-ink-muted" data-testid="search-count">
            {results.length === 1 ? '1 note' : `${results.length} notes`} for “{trimmed}”. Name matches come
            first.
          </p>
          <SearchResults
            results={results}
            query={trimmed}
            activeIndex={activeRow}
            onOpenNote={onOpenNote}
            onRowFocus={setActiveRow}
            registerRow={registerRow}
          />
        </div>
      )}
    </search>
  );
}
