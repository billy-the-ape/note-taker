/**
 * The shape `/app/search` accepts from the address bar (docs/plans/mvp/MVP-17.md §5, §6).
 *
 * Pure and in the plain Node environment, because `validateSearch` is the app's answer to "what may a URL say
 * about a search?" and the interesting cases are all inputs the UI cannot produce: a repeated parameter, a
 * number, a 201-character query, a query of spaces. The two criteria those cases protect are shareability (the
 * query that arrived is the query that runs) and §6's state pair — an over-long query must reach the server so
 * the error state can be shown, and a whitespace-only one must not reach it at all, because `searchQuerySchema`
 * would answer it `400 VALIDATION` and the page would call "the box is empty" a failure.
 *
 * That division of labour is the whole file: **this function never trims, never truncates and never rejects a
 * length.** The trim is the request's (`search.queries.ts` keys and sends the trimmed query, which is the same
 * trim the server applies), and the length check is the server's. A URL is allowed to name a query the app will
 * not send, and the page renders that as the error state it is.
 */

import { SEARCH_QUERY_MAX_LENGTH } from '@note-taker/contracts';
import { describe, expect, it } from 'vitest';

import { validateSearch } from './search';

describe('validateSearch', () => {
  it('reads the query a person typed, unchanged', () => {
    expect(validateSearch({ q: 'plan' })).toEqual({ q: 'plan' });
    // No trim, on either side: the draft in the box has to survive the round trip through the address bar, and
    // `plan ` and `plan` are one cache entry and one request anyway (`trimmedQuery`).
    expect(validateSearch({ q: ' plan ' })).toEqual({ q: ' plan ' });
    expect(validateSearch({ q: '' })).toEqual({ q: '' });
    // A query of spaces is a URL the page renders as "nothing to search for" — and it must arrive as itself, so
    // the page's own blank check is the only thing deciding that, not a parameter parser that quietly emptied it.
    expect(validateSearch({ q: '   ' })).toEqual({ q: '   ' });
  });

  it('passes a query longer than the contract allows, so the server gets to answer it', () => {
    const tooLong = 'x'.repeat(SEARCH_QUERY_MAX_LENGTH + 1);
    expect(validateSearch({ q: tooLong })).toEqual({ q: tooLong });
  });

  it('takes the first string from a repeated parameter and drops what is not one', () => {
    // `?q=a&q=b` is parsed into an array by the router's search-string decoder.
    expect(validateSearch({ q: ['plan', 'other'] })).toEqual({ q: 'plan' });
    expect(validateSearch({ q: ['plan'] })).toEqual({ q: 'plan' });
    // An array whose entries are not strings, a number, a boolean, `null`, and the empty object are all "the
    // URL named no query" rather than a query with a strange value: coercing them would put `[object Object]` in
    // a search box.
    for (const value of [[42, null], 42, true, false, null, undefined]) {
      expect(validateSearch({ q: value })).toEqual({});
    }
    expect(validateSearch({})).toEqual({});
  });

  it('is the only parameter the route claims', () => {
    // `limit` is a *request* parameter (`docs/API.md` #21) and never a URL one; carrying it through would make
    // `/app/search?q=plan&limit=5` mean something the page never asked for.
    expect(validateSearch({ limit: '5', q: 'plan' })).toEqual({ q: 'plan' });
    expect(validateSearch({ limit: '5' })).toEqual({});
  });
});
