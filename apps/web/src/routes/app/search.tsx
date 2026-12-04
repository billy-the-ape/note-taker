/**
 * The `/app/search` route — PR-17 (`docs/plans/mvp/MVP-17.md`).
 *
 * The file is the route: `validateSearch`, and the one line of wiring the screen cannot do for itself. The
 * screen is `features/search/search-page.tsx`, both because that is where its hooks live and because a route
 * file has no props to hand a fake API client to (`routes/app/settings.tsx` made the same split for the same
 * reason). There is no `beforeLoad` here either: PR-12's `routes/app/route.tsx` guards the whole `/app`
 * subtree, and a per-page check would be the second, weaker copy AGENTS.md forbids.
 *
 * ## `?q=` is the search parameter, and it is *permissive*
 *
 * `validateSearch` answers three questions and refuses to answer a fourth.
 *
 * * **Is it there?** `{}` — no `q` key — is a legal URL, and it is the page's "nothing typed yet" state.
 * * **Is it a string?** A repeated `?q=a&q=b` arrives as an array, and `?q[]=` arrives as something else
 *   again; the first string wins and a value that is not a string at all is dropped rather than coerced. A
 *   parameter that is not a string is not a query a person typed.
 * * **Is it the right shape to send?** Not this function's business — which is the fourth question, and the
 *   one that decides the criterion in §6. `searchQuerySchema` (docs/API.md #21) is what the *request* is
 *   checked against, and a `?q=` longer than `SEARCH_QUERY_MAX_LENGTH`, or one that is only spaces, is a URL
 *   that must still open the app: one shows the server's `400 VALIDATION` in the error state, the other shows
 *   the empty state. Rejecting or trimming here would answer a question the server answers better, and would
 *   turn one of those two states into a redirect nobody asked for.
 * * **Is it a string at all?** The one place this function *does* coerce, because the router's codec is JSON:
 *   `?q=2024` arrives as a number, and a year is a search. That reasoning is in `validateSearch`'s own
 *   comment, and `search-params.test.ts` pins it.
 *
 * The screen reads the parameter with `useSearch({ from: '/app/search' })` and writes it with `replace`, so a
 * shareable query costs no history entries (that argument is in the screen's header, where the debounce lives).
 * Reloading this path is covered by PR-12: `SPA_SHELL_ROUTES` claims `/app` **with its subtree**, so a child
 * route needs nothing in the server's shell list — which is what `static-spa.test.ts` asserts for this exact
 * path.
 */
import { withMd } from '@note-taker/contracts';
import { createFileRoute } from '@tanstack/react-router';

import { SearchPage } from '../../features/search/search-page';
import { useApp } from './route';

/** What the address bar may say about the search. Absent and blank both mean "nothing searched for". */
export interface SearchParams {
  readonly q?: string;
}

/**
 * The URL's `q`, as the string the route promised, or nothing.
 *
 * No trim, no length cap, no `searchQuerySchema` (that is the request's contract, and the server applies its
 * own trim): this function's whole job is to say whether the address bar named a query, and it must not
 * destroy one it does not understand.
 *
 * **Why the scalars are read as text.** The router's default search codec is a JSON codec, not a string one:
 * the app's own writes are quoted (`?q=%222024%22`) and round-trip as strings, but a query a person typed into
 * the address bar, put in a bookmark, or copied out of a browser history entry arrives as whatever JSON makes
 * of it — `?q=2024` is the number `2024`, `?q=true` is a boolean, `?q=café` is still a string. A search for
 * `2024` is a real search (a year is a word), so dropping anything that is not already a string would answer a
 * shareable link with the empty state — and handing the number onward is a `TypeError` on `trim`, which is what
 * this function's output is consumed for. So every scalar is read as the text it spells, and only what spells
 * nothing an account could own is dropped: `null`/`undefined` (absent), an object, or an array whose first
 * entry is one of those.
 */
export function validateSearch(search: Record<string, unknown>): SearchParams {
  const value = search.q;
  // `?q=a&q=b` parses to an array and `?q[]=a` to something else; the first entry is the query a form or a
  // person put first.
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first === 'string') return { q: first };
  // The JSON-decoded spellings of a query somebody typed by hand. `String()` rather than a coercion of the
  // whole parameter, so `2024` comes back as `2024` and not as `[object Number]`.
  if (typeof first === 'number' || typeof first === 'boolean') return { q: String(first) };
  return {};
}

export const Route = createFileRoute('/app/search')({
  validateSearch,
  component: SearchRoute,
});

/**
 * The one thing the screen is not allowed to reach: the shell's `openNote`.
 *
 * A result opening a note is the same navigation a sidebar row does — same URL, same "the address bar is the
 * selection" rule as `routes/app/route.tsx`, and the same reason the tree's rows and `/app`'s recent list land
 * where a search row lands. `features/**` imports nothing from `routes/**`, so the fact travels the only way
 * it can: as a prop.
 */
function SearchRoute() {
  const { openNote } = useApp();

  return (
    <SearchPage
      onOpenNote={(result) => {
        openNote({ id: result.noteId, name: withMd(result.name) });
      }}
    />
  );
}
