/**
 * The cache-key conventions and the retry policy (docs/plans/mvp/MVP-05.md §5).
 *
 * The keys are the part later PRs depend on most, so they are tested against a real `QueryClient`
 * rather than eyeballed: a prefix that stopped matching its keys would silently leave a stale tree on
 * screen after every rename.
 */

import type { QueryClient } from '@tanstack/react-query';
import { QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { ApiError } from './api';
import {
  createQueryClient,
  invalidateSearches,
  NOTE_KEY_PREFIX,
  queryKeys,
  shouldRetryQuery,
  TREE_KEY_PREFIX,
} from './queryClient';

describe('the cache keys of §5', () => {
  it('scopes the tree by user, so signing in as someone else cannot render the previous member', () => {
    expect(queryKeys.tree('user-1')).toEqual(['tree', 'user-1']);
    expect(queryKeys.tree('user-2')).toEqual(['tree', 'user-2']);
  });

  it('keys a note by id and the settings row by nothing at all', () => {
    expect(queryKeys.note('note-1')).toEqual(['note', 'note-1']);
    expect(queryKeys.settings).toEqual(['settings']);
  });

  it('round-trips through a real client, and the prefixes match what they claim to match', async () => {
    const client = createQueryClient();
    const tree = { folders: [], notes: [] };
    client.setQueryData(queryKeys.tree('user-1'), tree);
    client.setQueryData(queryKeys.tree('user-2'), tree);
    client.setQueryData(queryKeys.note('note-1'), { id: 'note-1', content: '', version: 1 });
    client.setQueryData(queryKeys.settings, { autosave: true, theme: 'system' });

    expect(client.getQueryData(queryKeys.tree('user-1'))).toEqual(tree);
    // A rename invalidates the whole tree of everyone, and nothing else (§5, §9.3).
    await client.removeQueries({ queryKey: TREE_KEY_PREFIX });
    await client.removeQueries({ queryKey: NOTE_KEY_PREFIX });

    expect(client.getQueryData(queryKeys.tree('user-1'))).toBeUndefined();
    expect(client.getQueryData(queryKeys.tree('user-2'))).toBeUndefined();
    expect(client.getQueryData(queryKeys.note('note-1'))).toBeUndefined();
    expect(client.getQueryData(queryKeys.settings)).toEqual({ autosave: true, theme: 'system' });
  });

  it('serves a second read of the same key from the cache', async () => {
    const client = createQueryClient();
    let calls = 0;
    const queryFn = async () => {
      calls += 1;
      return { id: 'note-1', content: 'text', version: 3 };
    };

    // `staleTime` comes from the client's defaults, so a fresh entry is not re-fetched.
    await client.fetchQuery({ queryKey: queryKeys.note('note-1'), queryFn });
    await client.fetchQuery({ queryKey: queryKeys.note('note-1'), queryFn });
    expect(calls).toBe(1);

    // …and a different note is a different entry.
    await client.fetchQuery({ queryKey: queryKeys.note('note-2'), queryFn: async () => ({ id: 'note-2' }) });
    expect(calls).toBe(1);
  });
});

describe('invalidateSearches (PR-17)', () => {
  /** Whether the cache holds that entry as *needing* a read — the state `refetchType: 'none'` leaves behind. */
  function isInvalidated(client: QueryClient, key: readonly unknown[]): boolean {
    return client.getQueryCache().find({ queryKey: key as never })?.state.isInvalidated === true;
  }

  /**
   * A client holding two result lists and a tree, each counting its own reads.
   *
   * `prefetchQuery` rather than a mounted observer, because the case this helper exists for is "the search page
   * is *not* mounted": a rename in the sidebar has to make a stored answer untrue whether or not anybody is
   * looking at it, and that is a property of the cache rather than of a component. The observer is added by the
   * test that needs it.
   */
  async function seeded() {
    const client = createQueryClient();
    const counts = { searches: 0, trees: 0 };
    const searchFn = async (): Promise<{ readonly results: readonly [] }> => {
      counts.searches += 1;
      return { results: [] };
    };
    await client.prefetchQuery({ queryKey: queryKeys.search('user-1', 'plan'), queryFn: searchFn });
    await client.prefetchQuery({ queryKey: queryKeys.search('user-1', 'cafe'), queryFn: searchFn });
    await client.prefetchQuery({
      queryKey: queryKeys.tree('user-1'),
      queryFn: async () => {
        counts.trees += 1;
        return { folders: [], notes: [] };
      },
    });
    expect([counts.searches, counts.trees]).toEqual([2, 1]);
    return { client, counts, searchFn };
  }

  /** `useQuery` from the outside: one mounted result list, which is what makes a query *active*. */
  function mount(client: QueryClient, queryFn: () => Promise<unknown>, query: string) {
    const observer = new QueryObserver(client, { queryKey: queryKeys.search('user-1', query), queryFn });
    return { observer, stop: observer.subscribe(() => {}) };
  }

  it('re-reads the list that is on screen, and marks every other one it has ever kept', async () => {
    const { client, counts, searchFn } = await seeded();
    // One list is mounted — the search page, i.e. an active observer. Mounting a *fresh* entry costs nothing,
    // which is the same 30 s of freshness the rest of the app runs on.
    const { stop } = mount(client, searchFn, 'plan');
    try {
      expect(counts.searches).toBe(2);

      await invalidateSearches(client);

      // The mounted list is re-read: a row on screen must not go on quoting a note this mutation renamed,
      // deleted, or just gave a new body.
      expect(counts.searches).toBe(3);
      expect(isInvalidated(client, queryKeys.search('user-1', 'plan'))).toBe(false);
      // Every other stored query is only marked, which is the difference between one request per rename and one
      // per query of the session — and the mark is real, so the next read of `café` is a request rather than the
      // answer from before the rename.
      expect(isInvalidated(client, queryKeys.search('user-1', 'cafe'))).toBe(true);
      // The tree is not this helper's business: each mutation path invalidates it with its own `refetchType`,
      // and a helper that swept the whole cache would have been the easier function to write and the harder one
      // to reason about after a keystroke.
      expect(counts.trees).toBe(1);
      expect(isInvalidated(client, queryKeys.tree('user-1'))).toBe(false);
    } finally {
      stop();
    }
  });

  it('marks without re-reading when asked to, which is the discount autosave pays', async () => {
    const { client, counts, searchFn } = await seeded();
    const { stop } = mount(client, searchFn, 'plan');
    try {
      await invalidateSearches(client, 'none');

      // Not even the mounted list is re-read: PR-14's save lands every debounce window, and a search nobody can
      // see while a note is being edited is not worth a request per keystroke.
      expect(counts.searches).toBe(2);
      expect(counts.trees).toBe(1);
      // Marked, though, which is the whole promise: the next read of `plan` is a real request rather than the
      // paragraph this write replaced.
      expect(isInvalidated(client, queryKeys.search('user-1', 'plan'))).toBe(true);
      expect(isInvalidated(client, queryKeys.tree('user-1'))).toBe(false);
    } finally {
      stop();
    }
  });

  it('is the prefix the hook writes, so an invalidation cannot silently match nothing', () => {
    // The failure mode of a prefix helper is silence: rename a note, invalidate `['search']`, and if the hook had
    // keyed itself differently, every search would still be 30 s stale and no test would say so. The keys come
    // from `queryKeys.search`, which is the one place `searchQueryKey` builds them from.
    expect(queryKeys.search('user-1', 'plan')[0]).toBe('search');
    expect(queryKeys.search('user-2', 'plan')[0]).toBe('search');
  });
});

describe('shouldRetryQuery', () => {
  const apiError = (status: number) =>
    new ApiError({ status, code: status === 409 ? 'VERSION_CONFLICT' : 'INTERNAL', message: 'x' });

  it('never retries a client error, because it is still true the second time', () => {
    // The version-conflict case is the one that matters: a re-sent stale write is the
    // last-write-wins bug §3.6 rules out, not a transient failure.
    expect(shouldRetryQuery(0, apiError(409))).toBe(false);
    expect(shouldRetryQuery(0, apiError(401))).toBe(false);
    expect(shouldRetryQuery(0, apiError(403))).toBe(false);
    expect(shouldRetryQuery(0, apiError(400))).toBe(false);
  });

  it('retries a server error once, and gives up on the second', () => {
    expect(shouldRetryQuery(0, apiError(500))).toBe(true);
    expect(shouldRetryQuery(1, apiError(500))).toBe(false);
  });

  it('retries a network failure once, which is all a dead container justifies', () => {
    expect(shouldRetryQuery(0, new TypeError('fetch failed'))).toBe(true);
    expect(shouldRetryQuery(1, new TypeError('fetch failed'))).toBe(false);
  });
});

describe('createQueryClient', () => {
  it('does not retry mutations, so a double-clicked create stays one row (§9.3)', () => {
    const client = createQueryClient();
    expect(client.getDefaultOptions().mutations?.retry).toBe(false);
  });

  it('does not refetch on focus, which is what keeps a returning tab from stampeding the API', () => {
    const client = createQueryClient();
    expect(client.getDefaultOptions().queries?.refetchOnWindowFocus).toBe(false);
    expect(client.getDefaultOptions().queries?.staleTime).toBe(30_000);
  });
});
