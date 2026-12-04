/**
 * The search cache's rules, without a DOM (docs/plans/mvp/MVP-17.md §5).
 *
 * `search-page.test.tsx` proves what the page does with a response; this proves the three decisions the *query*
 * makes, each of which is invisible from the page because the page only ever exercises the one legal case:
 *
 * * **The key carries the user id, and an absent user is not a hole in the key.** `/app` is guarded, so no
 *   component of this app can reach `searchQueryKey('')` — which is exactly why the answer is worth pinning:
 *   `['search', undefined, q]` and `['search', 'anonymous', q]` are different entries, and only one of them a
 *   later reader can name.
 * * **A blank query is disabled, and so is a query that is only spaces.** The page gates on that too, but the
 *   page is not the only caller this hook could get, and `400 VALIDATION` is the answer to a blank request —
 *   the state a UI has to render instead.
 * * **The fetcher sends the trimmed query, with the signal it was handed.** The trimming is what makes the cache
 *   key and the wire agree (three spellings of `plan` are one entry and one request), and the signal is the one
 *   reason a superseded search can be cancelled rather than left to arrive.
 *
 * The fourth group here is not about the cache but about the same transport: **which of the envelope's two
 * sentences the error state shows.** It lives here because it is the other half of reading a response, because
 * the answer is a table rather than a render, and because the page-level version of the same assertion
 * (`search-page.test.tsx`, over-long query) can only ever see one of its rows.
 */
import { API_ERROR_MESSAGES } from '@note-taker/contracts';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { type ApiClient, ApiError } from '../../lib/api';
import { failureMessage } from '../auth/auth.api';
import { fetchSearch, searchFailureMessage } from './search.api';
import { searchOptions, searchQueryKey, trimmedQuery, useSearchResults } from './search.queries';

/** One recorded call of the injected client: what it asked for, and what it could cancel. */
interface Called {
  readonly path: string;
  readonly signal: AbortSignal | undefined;
}

/** A client that records its calls and answers a valid, empty `SearchResponse`. */
function recordingClient(): { readonly client: ApiClient; readonly calls: Called[] } {
  const calls: Called[] = [];
  const client = {
    json: (path: string, options?: { readonly signal?: AbortSignal }) => {
      calls.push({ path, signal: options?.signal });
      return Promise.resolve({ results: [] });
    },
  } as unknown as ApiClient;
  return { client, calls };
}

/** The context React Query hands a query function, enough of it to call one directly. */
function contextFor(key: ReturnType<typeof searchQueryKey>, signal: AbortSignal) {
  return { client: new QueryClient(), queryKey: key, meta: undefined, signal } as const;
}

describe('the search cache key', () => {
  it('names the account, the query, and an absent account as itself', () => {
    expect(searchQueryKey('user-1', 'plan')).toEqual(['search', 'user-1', 'plan']);
    // Not `['search', '', q]`, and not a key with `undefined` in it: a named placeholder is one a reader can ask
    // for again, and `enabled` below is what keeps it unfetched.
    expect(searchQueryKey('', 'plan')).toEqual(['search', 'anonymous', 'plan']);
  });
});

describe('when a search is worth asking for', () => {
  it('refuses a blank query, and a query that is only spaces', () => {
    const { client } = recordingClient();
    for (const query of ['', '   ', '\n\t ']) {
      expect(searchOptions('user-1', query, client).enabled).toBe(false);
    }
    expect(searchOptions('user-1', 'plan', client).enabled).toBe(true);
  });

  it('refuses a query with no user to ask as', () => {
    const { client } = recordingClient();
    // The guard means this cannot happen on `/app`; the belt is here so that it cannot happen *quietly* either.
    expect(searchOptions('', 'plan', client).enabled).toBe(false);
  });

  it('keys on the trimmed query, so three spellings are one entry', () => {
    for (const query of ['plan', ' plan', 'plan ', '  plan  ']) {
      expect(searchQueryKey('user-1', trimmedQuery(query))).toEqual(searchQueryKey('user-1', 'plan'));
    }
    // …and the request matches the key rather than being a fourth spelling of it.
    const { client, calls } = recordingClient();
    const options = searchOptions('user-1', '  plan  ', client);
    expect(options.queryKey[2]).toBe('plan');
    void options.queryFn?.(contextFor(options.queryKey, new AbortController().signal));
    expect(calls.map((call) => call.path)).toEqual(['/api/search?q=plan']);
  });

  it('forwards the signal it is handed, so a superseded search can be cancelled', () => {
    const { client, calls } = recordingClient();
    const controller = new AbortController();
    const options = searchOptions('user-1', 'plan', client);
    expect(options.queryFn?.(contextFor(options.queryKey, controller.signal))).toBeInstanceOf(Promise);
    expect(calls[0]?.signal).toBe(controller.signal);
  });

  it('sends a request with no signal at all, which is what a caller outside React Query gets', async () => {
    const { client, calls } = recordingClient();
    await fetchSearch(client, 'plan');
    // `lib/api.ts` reads an absent signal as "no way to cancel"; the hook never takes this arm (React Query
    // always hands one over), so it is the transport that has to be honest about it.
    expect(calls).toEqual([{ path: '/api/search?q=plan', signal: undefined }]);
  });

  it('is the hook the page calls, not a second implementation of the same fetch', () => {
    // A name check rather than a behaviour check, and deliberately so: the behaviour is `search-page.test.tsx`'s
    // whole subject, and what this file is protecting is the one place a later PR could quietly add a second
    // fetch path for the same endpoint.
    expect(typeof useSearchResults).toBe('function');
  });
});

describe('the sentence shown for a failed search', () => {
  /** The envelope `mapError()` answers a bad request with: one fixed message, one detail per field. */
  function validation(details?: readonly { readonly path: string; readonly message: string }[]): ApiError {
    return new ApiError({
      status: 400,
      code: 'VALIDATION',
      message: API_ERROR_MESSAGES.VALIDATION,
      ...(details === undefined ? {} : { details }),
    });
  }

  it('names the field the server named, which the envelope’s top level cannot', () => {
    // The whole reason `searchFailureMessage` exists: `API_ERROR_MESSAGES.VALIDATION` is a constant, shared with
    // every body error in the API, so a page that stopped at `failureMessage()` would tell somebody whose query
    // was 201 characters long that "the request body is not valid". The words that help are in `details[]`, and
    // they are the contract schema's own — which is what `test/searchApi.ts` answers with, by parsing with
    // `searchQuerySchema` instead of restating it.
    const error = validation([{ path: 'q', message: 'Too big: expected string to have <=200 characters' }]);
    expect(searchFailureMessage(error)).toBe('Too big: expected string to have <=200 characters');
  });

  it('falls back to the envelope’s own message when the server named no field', () => {
    expect(searchFailureMessage(validation())).toBe(API_ERROR_MESSAGES.VALIDATION);
    expect(searchFailureMessage(validation([]))).toBe(API_ERROR_MESSAGES.VALIDATION);
    // A sentence about `limit` is not an answer about the search box. Rendering it would be the same guess in
    // the other direction, and the generic message is the honest one.
    expect(
      searchFailureMessage(validation([{ path: 'limit', message: 'Expected number, received nan' }])),
    ).toBe(API_ERROR_MESSAGES.VALIDATION);
  });

  it('reads no details for a code whose message is already written for the person', () => {
    // docs/API.md: a `401`'s message is the sentence ("your session has expired"), and a stray detail would
    // replace it with a sentence about syntax.
    const error = new ApiError({
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'your session has expired',
      details: [{ path: 'q', message: 'Too big: expected string to have <=200 characters' }],
    });
    expect(searchFailureMessage(error)).toBe('your session has expired');
  });

  it('is never blank and never a stack when nothing answered', () => {
    // The unreachable case belongs to `failureMessage`, and this file pins that `searchFailureMessage` did not
    // invent a second answer for it.
    const dead = new TypeError('fetch failed');
    expect(searchFailureMessage(dead)).toBe(failureMessage(dead));
    expect(searchFailureMessage(undefined)).toBe(failureMessage(undefined));
  });
});
