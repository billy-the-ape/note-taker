/**
 * The search transport (docs/plans/mvp/MVP-17.md §2, docs/API.md #21).
 *
 * One call, one schema, no policy — the shape of this file is the one `features/tree/tree.api.ts` uses,
 * with the addition PR-16 made for the settings screen: the {@link ApiClient} is **injected**, because a
 * component cannot hand constructor options to the module singleton, and a route whose requests a test
 * cannot intercept is a route whose error states nobody has actually looked at. `lib/api-client-context.tsx`
 * is that seam; `lib/api.ts` keeps owning the CSRF header, the envelope decoding and the `ApiError`.
 *
 * Two facts about the endpoint decide the signature, and each is a different way to get it quietly wrong:
 *
 * * **The URL is built by `searchPath()`, never by hand.** It encodes `q`, so `a&b` searches for `a&b`
 *   instead of for `a`, and it is the same helper `docs/API.md` #21 quotes; a template literal here would be
 *   a second definition of the query string, and the first query containing `&`, `+` or `%20` would be the
 *   bug report.
 * * **An empty `q` is not a request.** `searchQuerySchema` refuses blank and whitespace-only, and the
 *   contract says why in the other direction: "an empty search is a UI state, not a request". Nothing here
 *   enforces that. The caller gates on it (`searchOptions`), which is the right place: a transport that
 *   quietly declines to send answers nothing at all, whereas a blank query is a state the page has to
 *   *render* — `search-empty`, not `search-no-results`.
 */
import { type SearchResponse, searchPath, searchResponseSchema } from '@note-taker/contracts';

import type { ApiClient } from '../../lib/api';

/**
 * `GET /api/search?q=…` (§9.2 #21) — at most 25 of the caller's own notes, each with the `folderPath` that
 * makes the row's breadcrumb cost no second request.
 *
 * The signal goes straight through to `fetch`: this endpoint has no side effect and no ordering promise
 * beyond what one response already carries, so a superseded request is a request worth cancelling.
 */
export function fetchSearch(client: ApiClient, query: string, signal?: AbortSignal): Promise<SearchResponse> {
  return client.json(searchPath(query), {
    schema: searchResponseSchema,
    ...(signal === undefined ? {} : { signal }),
  });
}
