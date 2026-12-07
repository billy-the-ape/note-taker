/**
 * Where a search result would put the highlight (docs/plans/mvp/MVP-17.md §5).
 *
 * The brief's rule is the security one first: a snippet is **plaintext from a note body**, and it is rendered
 * by returning React nodes, never by handing HTML to the DOM — no `dangerouslySetInnerHTML`, no
 * `innerHTML`, nothing that would let `<script>` in somebody's note become markup. That makes "highlight the
 * match" a text-splitting problem rather than a markup problem, and a text-splitting problem that belongs in
 * a pure module: given the snippet and the query, say which ranges are the match. The component's whole job
 * is then to render each segment as a node, which is why this file imports nothing at all — no DOM, no React,
 * and no dependency on what a snippet even looks like.
 *
 * ## What counts as a match
 *
 * The same thing PR-11's in-process pass counts: **the whole trimmed query, as a substring, case-insensitively,
 * accent-folded** (NFD, combining marks stripped — `foldKey` in `apps/server/src/services/search.service.ts`).
 * A UI that highlighted with a *narrower* rule than the server matched would show a result with no highlight
 * on it and read like a broken feature, and one with a *wider* rule would underline text the server never
 * matched, which is a claim about the corpus. The per-code-point fold below is the server's three steps
 * applied one character at a time, so it needs no index mapping between folded and plaintext text — the
 * problem that file solves with `foldedIndexes` at corpus scale, this one avoids by never folding a whole
 * string.
 *
 * The asymmetry is inherited rather than fixed, exactly as `docs/API.md` #21 documents it: outside the
 * 500-candidate window the server matches **names** with `ILIKE`, which folds case but not accents, so an
 * out-of-window `café` answers a search for `cafe` — and arrives with `snippet: ""`, because the match was not
 * in a body. That row is a name with nothing under it, not a snippet this module failed to place, and the two
 * answers are the same shape: one plain segment, no `<mark>`. A non-empty snippet always comes from a body that
 * the in-process pass folded, so it always contains something this module can place; the no-hit fallback below
 * is for the text that genuinely does not contain the query, which the page never hands it but which is the
 * only safe thing to do with it.
 *
 * ## Two rules this file keeps because PR-13 learned them the hard way
 *
 * **Never split a code point.** Segments are cut between code points (`Array.from`), so an emoji in a note
 * body cannot be sliced in half by a match that lands next to it.
 * **Matches never overlap and never nest.** They are taken left to right and each one consumes its needle, so
 * `aa` in `aaaa` highlights two segments and leaves the third `a` alone — the boring answer, and the only one
 * that survives being read twice.
 */

/** One run of text, and whether the query appears in it. */
export interface SnippetSegment {
  readonly text: string;
  readonly matched: boolean;
  /**
   * Where the segment starts, in **code points** of the text it came from — the same unit the segment boundaries
   * are cut in, so it is a real offset into `Array.from(text)`.
   *
   * It exists so a renderer can key a segment by something stable. `key={index}` in a list of highlights is the
   * one key that is guaranteed to mean a different segment on the next keystroke (the first match moves, so
   * every segment after it does), and a key that lies about identity is how a `<mark>` ends up holding another
   * character's text. Offsets increase strictly, so they are unique.
   */
  readonly at: number;
}

/** A combining mark, in the NFD form `foldKey` strips (the same Unicode property the server folds with). */
const COMBINING_MARK = /\p{M}/gu;

/**
 * One code point's own fold: NFD, then the marks away, then case.
 *
 * Per code point rather than per string, which is the whole trick: `é` folds to `e` without the rest of the
 * line moving, so an index into the text stays an index into the text and this module never needs the
 * folded-to-plaintext index mapping `search.service.ts` has to build for a corpus.
 *
 * The order inside is not free either. `toLowerCase()` on its own expands `İ` into two units (`i` plus a
 * combining dot), which is exactly the length change that would put a highlight one character off; stripping
 * the marks **before** the case fold folds `İ` to `i` instead, so a per-character fold stays one character and
 * a match lands where the scan said it lands.
 */
export function foldChar(char: string): string {
  return char.normalize('NFD').replace(COMBINING_MARK, '').toLowerCase();
}

/**
 * Split `text` into the segments the query appears in and the ones it does not, in order.
 *
 * Always lossless: concatenating the segments returns `text` exactly, which is the property the component
 * depends on when it renders them as siblings — a highlight that ate a character would be a snippet that
 * quietly disagreed with the note it came from.
 *
 * Returns one unmatched segment when there is no needle or no hit, so the caller renders plain text rather
 * than choosing between two shapes; an empty `text` returns no segments at all, because there is nothing to
 * render and an empty `<span>` is not a result row's best feature.
 */
export function highlightSegments(text: string, query: string): readonly SnippetSegment[] {
  const chars = Array.from(text);
  const needle = Array.from(query.trim());
  if (chars.length === 0) return [];
  if (needle.length === 0) return [{ text, matched: false, at: 0 }];

  const folded = needle.map(foldChar);
  const segments: SnippetSegment[] = [];
  let plain = '';
  let plainAt = 0;
  let index = 0;

  const flushPlain = (): void => {
    if (plain.length === 0) return;
    segments.push({ text: plain, matched: false, at: plainAt });
    plain = '';
  };

  while (index < chars.length) {
    if (matchesAt(chars, folded, index)) {
      flushPlain();
      // The slice is out of the *unfolded* characters: the fold decides where the match is, and never what
      // it says.
      segments.push({
        text: chars.slice(index, index + folded.length).join(''),
        matched: true,
        at: index,
      });
      index += folded.length;
      plainAt = index;
      continue;
    }
    plain += chars[index];
    index += 1;
  }

  flushPlain();
  return segments;
}

/** Whether the folded needle sits at `at`, comparing one code point at a time. */
function matchesAt(chars: readonly string[], folded: readonly string[], at: number): boolean {
  if (at + folded.length > chars.length) return false;
  for (let offset = 0; offset < folded.length; offset += 1) {
    const char = chars[at + offset];
    if (char === undefined || foldChar(char) !== folded[offset]) return false;
  }
  return true;
}
