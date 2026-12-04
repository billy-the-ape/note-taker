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
 *   that must still open the app: one shows the server's `400 VALIDATION` sentence in the error state, the
 *   other shows the empty state. Rejecting or trimming here would answer a question the server answers better,
 *   and would turn one of those two states into a redirect nobody asked for.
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
 * The URL's `q`, or nothing.
 *
 * No trim, no length cap, no `searchQuerySchema` (that is the request's contract, and the server applies its
 * own trim): this function's whole job is to say whether the address bar named a query, and it must not
 * destroy one it does not understand.
 */
export function validateSearch(search: Record<string, unknown>): SearchParams {
  const value = search.q;
  // `?q=a&q=b` parses to an array and `?q[]=a` to something else; the first string in it is the query a form
  // or a person put first, and an array of non-strings is not a query at all.
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? { q: first } : {};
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
