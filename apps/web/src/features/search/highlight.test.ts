/**
 * The highlight splitter (docs/plans/mvp/MVP-17.md §5, §6).
 *
 * Pure and in the plain Node environment, which is the point: "snippets escape HTML" is a rendering claim and
 * `search-page.test.tsx` proves it in a DOM, but *which characters get the highlight* is arithmetic, and the two
 * cases that make it interesting — an emoji next to a match, and an accent the server's own `foldKey` matched —
 * are both cheaper and sharper as table rows here than as a render.
 */
import { describe, expect, it } from 'vitest';

import { foldChar, highlightSegments, type SnippetSegment } from './highlight';

/** The invariant every case has to keep: the segments are the text, cut up, and nothing else. */
function lossless(text: string, query: string): void {
  const segments = highlightSegments(text, query);
  expect(segments.map((segment) => segment.text).join('')).toBe(text);
}

/** The plain/matched shape of a result, as `[text, matched]` pairs — what a case actually reads as. */
function pairs(segments: readonly SnippetSegment[]): readonly (readonly [string, boolean])[] {
  return segments.map((segment) => [segment.text, segment.matched] as const);
}

describe('highlightSegments', () => {
  it('cuts the match out of the text and keeps every character of it', () => {
    const segments = highlightSegments('the plan for the spring', 'plan');
    expect(pairs(segments)).toEqual([
      ['the ', false],
      ['plan', true],
      [' for the spring', false],
    ]);
    lossless('the plan for the spring', 'plan');
  });

  it('is lossless over the awkward cases, which is the only property that matters', () => {
    const texts = [
      'plain',
      'PLAN plan plan',
      'café and cafe',
      'emoji \ud83d\udc4d plan after',
      '<script>alert(1)</script>',
      '   ',
      'planplan',
      '',
      '\ud83d\ude00\ud83d\ude00 plan',
      '\ud83d\udc69\u200d\ud83d\udc69\u200d\ud83d\udc67 plan',
      'line\nwith newline',
    ];
    for (const text of texts) {
      for (const query of ['', 'plan', 'PLAN', 'a', '😀', '  ', 'é']) lossless(text, query);
    }
  });

  it('matches case-insensitively, in both directions', () => {
    expect(pairs(highlightSegments('The PLAN is set', 'plan'))).toEqual([
      ['The ', false],
      ['PLAN', true],
      [' is set', false],
    ]);
    expect(pairs(highlightSegments('a plan', 'PLAN'))).toEqual([
      ['a ', false],
      ['plan', true],
    ]);
  });

  it('folds accents the way the server’s in-process pass does, on both sides', () => {
    // The whole reason this file folds per code point: PR-11 strips combining marks, so `cafe` really does find
    // a note named `café`, and a highlighter that required an exact match would show the hit with no highlight.
    expect(pairs(highlightSegments('un café au lait', 'cafe'))).toEqual([
      ['un ', false],
      ['café', true],
      [' au lait', false],
    ]);
    // …and the other direction, which is the half that a case-only folder would miss entirely.
    expect(pairs(highlightSegments('a cafe stool', 'café'))).toEqual([
      ['a ', false],
      ['cafe', true],
      [' stool', false],
    ]);
  });

  it('takes matches left to right and never overlaps them', () => {
    // `aa` in `aaaaa`: two matches and one leftover character. An overlapping scan would find four, and a
    // nested one would emit the same character twice — both break the losslessness above, which is why that is
    // asserted here rather than assumed. Two a's left over is the other half: an even run is all matches.
    expect(pairs(highlightSegments('aaaaa', 'aa'))).toEqual([
      ['aa', true],
      ['aa', true],
      ['a', false],
    ]);
    expect(pairs(highlightSegments('aaaa', 'aa'))).toEqual([
      ['aa', true],
      ['aa', true],
    ]);
    expect(pairs(highlightSegments('abababa', 'aba'))).toEqual([
      ['aba', true],
      // One character of gap, then a second match that starts as early as it can *after* the first one ended:
      // a scan that allowed overlap would have found a match at index 2 instead, on characters already used.
      ['b', false],
      ['aba', true],
    ]);
  });

  it('answers a query with nowhere to go as one plain segment', () => {
    const segments = highlightSegments('nothing here', 'plan');
    expect(pairs(segments)).toEqual([['nothing here', false]]);
    // The blank query is not a request (`searchQuerySchema` refuses it), so it is not a highlight either — and
    // a whitespace-only query trims to the same answer.
    expect(pairs(highlightSegments('text', ''))).toEqual([['text', false]]);
    expect(pairs(highlightSegments('text', '   '))).toEqual([['text', false]]);
  });

  it('renders nothing at all for an empty snippet, which the contract allows', () => {
    // `''` is a real response: "the match was not in a body" (docs/API.md #21). A highlighter that returned one
    // empty segment would make the component render an empty <mark> in the middle of a result row.
    expect(highlightSegments('', 'plan')).toEqual([]);
    expect(highlightSegments('', '')).toEqual([]);
  });

  it('keeps its offsets honest, which is what a list key is made of', () => {
    const segments = highlightSegments('the plan, the plan', 'plan');
    expect(segments.map((segment) => segment.at)).toEqual([0, 4, 8, 14]);
    // Offsets are code points, so the emoji below counts once per face and not twice per UTF-16 unit — the same
    // reason the segments cannot split one.
    const emoji = highlightSegments('😀 plan 😀', 'plan');
    expect(emoji.map((segment) => segment.at)).toEqual([0, 2, 6]);
    expect(emoji[1]?.text).toBe('plan');
  });

  it('never cuts a character in half, next to one or inside one', () => {
    // A match adjacent to a surrogate pair: the boundary next to the emoji is not a boundary the splitter may
    // choose, and a segment ending mid-pair renders as a replacement character.
    const text = '\ud83d\ude00plan\ud83d\ude00';
    const segments = highlightSegments(text, 'plan');
    expect(pairs(segments)).toEqual([
      ['\ud83d\ude00', false],
      ['plan', true],
      ['\ud83d\ude00', false],
    ]);

    // The general claim, asserted where it can be seen: every boundary between two segments is a code-point
    // boundary, so no segment ever starts with the tail half of a pair. (It is the same test as "the split
    // happened at whole characters", written so a regression names the character it cut.)
    let units = 0;
    for (const segment of segments) {
      expect(isLowSurrogate(text.charCodeAt(units))).toBe(false);
      units += segment.text.length;
    }
    expect(units).toBe(text.length);
  });

  it('leaves text the query is not in unhighlighted rather than guessing', () => {
    // The fallback shape. A non-empty snippet always contains a folded match (PR-11 only cuts a window around a
    // body hit), so what reaches this branch in the app is a name or a path the query did not match — and the
    // right render is the text, plain, with no `mark` and no "no match" marker of its own.
    expect(pairs(highlightSegments('crème brûlée', 'chocolate'))).toEqual([['crème brûlée', false]]);
    // The accent fold is the server's, so this one *does* place a match a case-only folder would have missed:
    // `brulee` underlines `brûlée`, because that is what `foldKey` matched in the first place.
    expect(pairs(highlightSegments('crème brûlée', 'brulee'))).toEqual([
      ['crème ', false],
      ['brûlée', true],
    ]);
  });
});

describe('foldChar', () => {
  it('is one character’s own fold, and never a longer one', () => {
    expect(foldChar('É')).toBe('e');
    expect(foldChar('e')).toBe('e');
    expect(foldChar('Å')).toBe('a');
    expect(foldChar('😀')).toBe('😀');
    expect(foldChar('1')).toBe('1');
    // The ordering property the module header claims, written down: NFD and the mark-strip run *before* the
    // case fold, so `İ` lands on `i` — one unit — rather than on `i` plus a combining dot, which is what
    // `toLowerCase()` alone would have handed back. A per-character fold that grew the string is how a
    // highlight ends up one character off, so this is the line that keeps the offsets above honest.
    expect(foldChar('İ')).toBe('i');
    expect(foldChar('İ').length).toBe(1);
  });
});

/** The tail half of a surrogate pair — the character that must never start a segment. */
function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
