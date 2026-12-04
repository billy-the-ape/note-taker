/**
 * Search as server state (docs/plans/mvp/MVP-17.md §5, plan §11.2).
 *
 * One query per **query string**, keyed `['search', userId, q]` — which is the same move PR-12 made for the
 * tree (`['tree', userId]`) and for the same two reasons. The list is the server's payload, not a view of it:
 * sorting, scoring and the breadcrumb shape are decided in `apps/server/src/services/search.service.ts`, and
 * the cache entry stays whatever `GET /api/search` answered so the page is a rendering of it rather than a
 * second implementation of its ordering. The user id is in the key because these are rows of one account: an
 * entry that named nobody could paint the previous member's note names during the moment between two
 * navigations, and `signOut()`'s `client.clear()` is the backstop rather than the mechanism.
 *
 * **Why `enabled` is two conditions and not one.** A blank query is not a request: `searchQuerySchema`
 * refuses a blank or whitespace-only `q` with `400 VALIDATION` (docs/API.md #21), so a page that asked would
 * turn "the box is empty" into an error state — which is precisely the state pair §6 asks this UI to keep
 * distinct. The second condition is the session: `/app` is guarded, so there is a user, but a query hook that
 * fired for `undefined` would be one navigation away from a `401` that PR-05's app-wide handler would read as
 * "signed out" while the guard was already doing that. Same belt as `treeOptions`.
 *
 * **Why the client is a parameter.** PR-16's rule for a route PR's transport: the injected {@link ApiClient}
 * makes the whole request/response cycle driveable from a test, and the query is what a component calls, so
 * the injection stops one level below the hook that needs it.
 */
import { queryOptions, useQuery } from '@tanstack/react-query';

import type { ApiClient } from '../../lib/api';
import { useApiClient } from '../../lib/api-client-context';
import { queryKeys } from '../../lib/queryClient';
import { useSession } from '../auth/useSession';
import { fetchSearch } from './search.api';

/**
 * The no-user id. A real string, so the key never becomes `['search', string | undefined, string]` and a
 * cache entry nobody can name; `enabled` is what keeps it from ever being fetched (see `tree.queries.ts`,
 * which made this same trade first).
 */
const NO_USER = 'anonymous';

/** `['search', userId, q]` for one account and one query. Exported so a caller can read the entry it shares. */
export function searchQueryKey(userId: string, query: string) {
  return queryKeys.search(userId === '' ? NO_USER : userId, query);
}

/**
 * The trimmed query this hook would send, and therefore the key it would use.
 *
 * Trimming here rather than at the input is what makes `plan`, `plan ` and `  plan` one cache entry and one
 * request: the server trims too (`searchQuerySchema`), so the key can never be ahead of the wire.
 */
export function trimmedQuery(query: string): string {
  return query.trim();
}

/** `['search', userId, q]` plus its fetcher, in the shape `useQuery` and `ensureQueryData` agree on. */
export function searchOptions(userId: string, query: string, client: ApiClient) {
  const q = trimmedQuery(query);
  return queryOptions({
    queryKey: searchQueryKey(userId, q),
    queryFn: ({ signal }) => fetchSearch(client, q, signal),
    enabled: userId.length > 0 && userId !== NO_USER && q.length > 0,
  });
}

/**
 * The signed-in user's hits for `query`.
 *
 * `data` is `undefined` while the first request for that query is on its way, `[]` when the server found
 * nothing, and the error is the server's own `ApiError` — three states the page renders as three different
 * sentences, which is §6's whole empty / no-result / error requirement. Nothing in this file collapses them.
 */
export function useSearchResults(query: string) {
  const client = useApiClient();
  const { user } = useSession();
  return useQuery(searchOptions(user?.id ?? '', query, client));
}
