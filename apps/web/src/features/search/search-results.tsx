/**
 * One search result: the note, where it lives, and the part of it that matched
 * (docs/plans/mvp/MVP-17.md §4, §5).
 *
 * ## The snippet is text, and it stays text
 *
 * `SearchResult.snippet` is up to 120 code points of **somebody's note body**, and §5's rule about it is not
 * a style note: it renders escaped, never through `dangerouslySetInnerHTML`. That is only possible because
 * "highlight the match" is a split of the string into segments (`highlight.ts`) rather than a string with
 * markup in it, so this file renders an array of React children and there is no channel left for a
 * `<script>` in a note to become a node. A snippet that *looked* like markup is the normal case here —
 * Markdown notes contain HTML, and PR-11 hands back the plaintext around the match — which is the case §6
 * asks to assert.
 *
 * ## Rows are buttons, not links
 *
 * `routes/app/route.tsx` owns "which note is open", and its `openNote` is the door every row in this app goes
 * through — the sidebar's rows, `/app`'s recent list, and here. A `<Link>` would render the same URL and be a
 * second, unguarded door: the layout's `openNote` is what PR-13's navigation guard and PR-12's
 * delete-clears-the-opened-note logic are written against. Buttons are also what makes §5's keyboard selection
 * ordinary: ↑ ↓ move the DOM focus between real controls, and `Enter` on a focused one is a click.
 *
 * ## The breadcrumb
 *
 * `folderPath` arrives on the row (`docs/API.md` #21 spells it out: `/`-joined, `""` for a note at the root),
 * because the search endpoint is the one read that has no tree to be joined with. The empty string is not
 * rendered as an empty span: it is the root, and the root has one name in this app — `ROOT_LABEL`, the words
 * `breadcrumbFor` already uses, so `/app`'s "No folder" and a search row's agree.
 */
import { type SearchResult, withMd } from '@note-taker/contracts';

import { ROOT_LABEL } from '../tree/tree.selectors';
import { highlightSegments } from './highlight';

/** What a row needs from the page: the query (for the highlight), and the two ways to act on it. */
export interface SearchResultsProps {
  readonly results: readonly SearchResult[];
  /** The query as sent, which is what {@link highlightSegments} matches with. */
  readonly query: string;
  /** The row the keyboard is on, or `null` while the caret is in the search box. */
  readonly activeIndex: number | null;
  readonly onOpenNote: (result: SearchResult) => void;
  /** Keeps the page's idea of "the active row" in step with where the focus actually went (Tab included). */
  readonly onRowFocus: (index: number) => void;
  /** Lets ↑ ↓ focus a row by position; `null` on unmount clears the slot. */
  readonly registerRow: (index: number, element: HTMLButtonElement | null) => void;
}

/** The `data-testid` PR-19's suite selects a result by — one per row, keyed by the note, not by the index. */
export function searchResultTestId(noteId: string): string {
  return `search-result-${noteId}`;
}

/**
 * The result list, in the server's order — which is §9.2 #21's order (name hit, then body hit, then most
 * recently updated), and the one thing this component must not improve on. Re-sorting here by score, or
 * folding equal scores together, would be a second ranking to keep correct.
 */
export function SearchResults({
  results,
  query,
  activeIndex,
  onOpenNote,
  onRowFocus,
  registerRow,
}: SearchResultsProps) {
  return (
    <ul className="flex flex-col gap-1" data-testid="search-results">
      {results.map((result, index) => (
        <li key={result.noteId}>
          <button
            type="button"
            // `data-testid` keyed by the note id rather than by the row number, so a test that means "open
            // the note called work-plan" still means that when the ranking moves.
            data-testid={searchResultTestId(result.noteId)}
            data-active={activeIndex === index ? 'true' : 'false'}
            onClick={() => onOpenNote(result)}
            onFocus={() => onRowFocus(index)}
            ref={(element) => {
              registerRow(index, element);
            }}
            className="flex w-full flex-col gap-1 rounded-md border border-transparent px-3 py-2 text-left
              hover:bg-paper-2 focus-visible:border-brand focus-visible:outline-none
              focus-visible:ring-2 focus-visible:ring-brand data-[active=true]:bg-paper-2"
          >
            <span className="flex flex-wrap items-baseline gap-x-3">
              <span className="text-sm font-medium text-ink">
                <Highlighted text={withMd(result.name)} query={query} />
              </span>
              <span className="truncate text-xs text-ink-muted">
                <Highlighted text={result.folderPath === '' ? ROOT_LABEL : result.folderPath} query={query} />
              </span>
            </span>
            {/* `""` is the contract's answer for a hit that was not in a body (name-only, or a folder-path
                match): there is no window to show, and an empty paragraph would read as a note with nothing
                in it. */}
            {result.snippet === '' ? null : (
              <span className="line-clamp-2 text-sm text-ink-muted">
                <Highlighted text={result.snippet} query={query} />
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * Render `text` with the query's ranges in a `<mark>` — and only ever as text.
 *
 * The segments are React children (`mark` for a match, a bare string for everything else, which is what keeps
 * the DOM one node per match rather than one per character), so the escaping is React's own and this component
 * has no way to accept markup. Text the query is not in renders plain, because the splitter hands back one
 * unmatched segment rather than an empty one — which is why the component has no "no match" case of its own to
 * keep correct, and no name, path or snippet needs one.
 */
export function Highlighted({
  text,
  query,
}: {
  readonly text: string;
  readonly query: string;
}): React.JSX.Element {
  return (
    <>
      {highlightSegments(text, query).map((segment) =>
        segment.matched ? (
          // Keyed by the segment's offset, not by its position in this list: the first match moves whenever the
          // query changes, and every segment behind it would change name with it.
          <mark key={segment.at} className="bg-brand/20 font-semibold text-ink">
            {segment.text}
          </mark>
        ) : (
          segment.text
        ),
      )}
    </>
  );
}
