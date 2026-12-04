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
 *
 * What it *does* do is turn a scalar back into the string the route promised, because the router's default codec
 * is JSON rather than text and an unquoted `?q=2024` therefore arrives as a number. That is not pedantry about
 * types: `search-page.test.tsx` boots the app at `/app/search?q=2024` and asserts the search **ran**, which is
 * §6's "loading a URL with `?q=` runs the search" applied to the one spelling the app itself never writes.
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

  it('reads a scalar the router JSON-decoded as the text it spells', () => {
    // The router's default search codec is a JSON codec: the app's own writes are quoted (`?q=%222024%22`) and
    // come back as strings, but a link a person typed, bookmarked or copied out of a history entry is unquoted,
    // and `?q=2024` is then the number 2024. A year is a word somebody searches for, so this is the difference
    // between a shareable link and a link that opens the empty state — and between the box showing `2024` and
    // `String.prototype.trim` being handed a number, which is what the page used to crash on.
    expect(validateSearch({ q: 2024 })).toEqual({ q: '2024' });
    expect(validateSearch({ q: 0 })).toEqual({ q: '0' });
    expect(validateSearch({ q: true })).toEqual({ q: 'true' });
    expect(validateSearch({ q: false })).toEqual({ q: 'false' });
    // The scalar spellings inside a repeated parameter get the same reading.
    expect(validateSearch({ q: [2024, 'other'] })).toEqual({ q: '2024' });
  });

  it('takes the first entry of a repeated parameter and drops what spells no query', () => {
    // `?q=a&q=b` is parsed into an array by the router's search-string decoder.
    expect(validateSearch({ q: ['plan', 'other'] })).toEqual({ q: 'plan' });
    expect(validateSearch({ q: ['plan'] })).toEqual({ q: 'plan' });
    // `null`/`undefined` are an absent parameter, and an object is not a word anybody typed: coercing those would
    // put `[object Object]` in a search box, which is the failure the cases above exist to prevent.
    for (const value of [[null, 'plan'], { q: 'plan' }, null, undefined]) {
      expect(validateSearch({ q: value })).toEqual({});
    }
    // An array whose first entry is an object, and the empty object.
    expect(validateSearch({ q: [{ q: 'plan' }] })).toEqual({});
    expect(validateSearch({})).toEqual({});
  });

  it('is the only parameter the route claims', () => {
    // `limit` is a *request* parameter (`docs/API.md` #21) and never a URL one; carrying it through would make
    // `/app/search?q=plan&limit=5` mean something the page never asked for.
    expect(validateSearch({ limit: '5', q: 'plan' })).toEqual({ q: 'plan' });
    expect(validateSearch({ limit: '5' })).toEqual({});
  });
});
