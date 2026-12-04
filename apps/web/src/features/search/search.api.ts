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
import {
  type ErrorDetail,
  type SearchResponse,
  searchPath,
  searchResponseSchema,
} from '@note-taker/contracts';

import { type ApiClient, ApiError } from '../../lib/api';
import { failureMessage } from '../auth/auth.api';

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

/**
 * The sentence to show for a failed search — which is not always the envelope's top-level `message`.
 *
 * `API_ERROR_MESSAGES.VALIDATION` is a fixed string ('the request body is not valid', `api-envelope.ts`),
 * because the envelope shape is shared with every body error and one code covers a missing field, a 201-character
 * query and a `limit` of `ten` alike. What a person reading `/app/search` needs is the half that names `q`, and
 * the server puts it where PR-07 taught this app to look: `details[]`, one entry per field, which
 * `error-handler.ts`'s `detailsFrom()` fills from the contract's own issues. So this reads the field entry and
 * falls back to `failureMessage()` — the generic message, or the honest "could not reach it" — when the server
 * named no field. The credential forms do exactly this with `fieldErrorsFromDetails()`; a search box is the
 * same conversation with a different field name.
 *
 * Only `VALIDATION` is read this way. A `401`/`403`/`500` message *is* written for the user (docs/API.md), and
 * pulling a `details` string over it would replace a sentence about the session with a sentence about syntax.
 */
export function searchFailureMessage(error: unknown): string {
  const generic = failureMessage(error);
  if (!(error instanceof ApiError) || error.code !== 'VALIDATION') return generic;
  const aboutQuery = firstDetailFor(error, 'q');
  return aboutQuery === undefined ? generic : aboutQuery;
}

/** The server's own words about one field, or `undefined` when it said none. */
function firstDetailFor(error: ApiError, field: string): string | undefined {
  return detailsFor(error).find((detail) => detail.path.split('.')[0] === field)?.message;
}

/** `ApiError.details` is optional; an absent list and an absent field are the same answer to a caller. */
function detailsFor(error: ApiError): readonly ErrorDetail[] {
  return error.details ?? [];
}
