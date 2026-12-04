/**
 * A fake of `GET /api/search` for the client tests (docs/plans/mvp/MVP-17.md §6).
 *
 * `test/treeApi.ts` explains why this app's fakes are models rather than tables, and search is the same kind
 * of API with the same failure mode: a stub that returned a hard-coded list of results would let a PR-17 test
 * pass while the client asked for the wrong notes, ranked them itself, or drew a breadcrumb from the wrong
 * place. So this file answers from the *same model* the tree routes answer from — the notes, the folders and
 * the note bodies — and applies the endpoint's own rules: the whole trimmed query as a substring, name hits
 * ranked above content hits, `folderPath` `/`-joined and empty at the root, `snippet` a window around the
 * match in the plaintext and `''` when the match was not in a body, at most `SEARCH_RESULT_MAX` rows, and
 * `400 VALIDATION` built by **parsing with `searchQuerySchema` itself** (blank, whitespace-only, longer than
 * `SEARCH_QUERY_MAX_LENGTH`, a `limit` of `ten`). That last group is the reason the file is not simply a
 * filter, and why it parses rather than restates: the brief's error state is *an over-long query*, the page
 * renders the `details[]` entry that names `q`, and a fake that wrote its own sentence would let that
 * assertion pass on words the server does not send. `errorRequest()` below is `error-handler.ts`'s
 * `detailsFrom()` over the contract's issues, under the contract's fixed top-level message.
 *
 * What it deliberately does **not** model is PR-11's internals — the 500-note scan window, the accent-fold
 * asymmetry between the SQL pass and the in-process pass, the exact 120-code-point snippet budget, the
 * `content_updated_at DESC` tiebreak below the score. Those are `apps/server/src/services/search.service.ts`
 * and its integration tests, and a client fake that reimplements them would be a second specification to keep
 * true. This fake's job is to answer a query with rows whose names, paths and snippets came from the fixtures a
 * test wrote, so the assertions can be about the client.
 */
import {
  API_ERROR_MESSAGES,
  type SearchResponse,
  type SearchResult,
  searchQuerySchema,
} from '@note-taker/contracts';

import type { Reply, Stub } from './fakeApi';
import { errorBody } from './fakeApi';
import { DEFAULT_NOTE_CONTENT, type TreeServer } from './treeApi';

/** The fake's snippet window, in code points. Same order of magnitude as the real one, and not a contract. */
const SNIPPET_MAX = 120;
/** How much context goes before the match: half the window, so a match near the start still has a left edge. */
const SNIPPET_LEAD = 60;

export interface SearchServer {
  /** Hand to `bootAuth`'s `routes` under `` `GET ${ROUTES.search}` ``. */
  readonly stub: Stub;
  /**
   * Hold the **next** request open until the test releases it.
   *
   * The `hold` idea from `treeApi`, for the state that is a sequence rather than a page: "the list is loading,
   * then it is not" cannot be seen by a fake that always answers in the same tick, because React has painted
   * nothing by the time the answer has arrived.
   */
  hold(): { readonly release: (reply?: Reply) => void };
  /**
   * Answer the **next** request this way and then go back to answering honestly.
   *
   * The `failOnce` idea from `treeApi`, for the one state a correct model cannot produce on its own: a search
   * that failed for a reason unrelated to the query (a `500` from a restarting container), which the page has
   * to render as an error rather than as "nothing matched".
   */
  fail(reply: Reply): void;
}

/** The `/`-joined display path of one note's folder, `''` at the root — `docs/API.md` #21's `folderPath`. */
function folderPathOf(
  folders: readonly { readonly id: string; readonly parentId: string | null; readonly name: string }[],
  folderId: string | null,
): string {
  const names: string[] = [];
  let current = folders.find((folder) => folder.id === folderId);
  // A cycle in a fixture would spin this walk forever; the model cannot make one (the cycle rule is enforced
  // in `treeApi`), so the bound is a seatbelt rather than a behaviour.
  while (current !== undefined && names.length < 100) {
    names.unshift(current.name);
    current = folders.find((folder) => folder.id === current?.parentId);
  }
  return names.join('/');
}

/** One code point, lower-cased. Per character so the index into the text never drifts from the index. */
function lower(char: string): string {
  return char.toLowerCase();
}

/** The first code-point index at which `needle` sits in `chars`, case-insensitively, or `-1`. */
function indexOfFolded(chars: readonly string[], needle: readonly string[]): number {
  for (let start = 0; start + needle.length <= chars.length; start += 1) {
    let matched = true;
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (lower(chars[start + offset] ?? '') !== lower(needle[offset] ?? '')) {
        matched = false;
        break;
      }
    }
    if (matched) return start;
  }
  return -1;
}

/**
 * A window of `body` around the first match, in code points, or `''` when the body does not contain the query.
 *
 * Cutting by code point rather than by `slice` is the same rule PR-13's transforms follow: an index into a
 * UTF-16 string can fall inside an emoji, and a snippet that arrives as half a character is a snippet that
 * disagrees with the note it came from.
 */
export function snippetAround(body: string, query: string): string {
  const chars = Array.from(body);
  const needle = Array.from(query);
  if (needle.length === 0 || chars.length === 0) return '';
  const at = indexOfFolded(chars, needle);
  if (at === -1) return '';
  const start = Math.max(0, Math.min(at - SNIPPET_LEAD, chars.length - needle.length));
  const end = Math.min(chars.length, start + SNIPPET_MAX);
  const text = chars.slice(start, end).join('');
  return `${start > 0 ? '…' : ''}${text}${end < chars.length ? '…' : ''}`;
}

/**
 * The fake: `stub` answers `GET /api/search` from `tree`'s notes, folders and bodies.
 *
 * `tree` is passed rather than created, so one test has one model: a fixture written as a tree is searched as
 * that tree, and a test that moves a note into a folder sees the breadcrumb move without touching this file.
 */
export function makeSearchServer(tree: TreeServer): SearchServer {
  // A queued answer may be a promise ({@link SearchServer.hold}), which is what a `Stub` may return and the
  // only way to make "loading, then loaded" observable.
  const queued: Array<Reply | Promise<Reply>> = [];

  const stub: Stub = (request) => {
    if (request.method !== 'GET') {
      // Unreachable through the client (only a `GET` is ever issued for this route), but a `Stub` is keyed by
      // path and a future test could well ask the wrong question of it.
      return {
        status: 405,
        body: errorBody('VALIDATION', API_ERROR_MESSAGES.VALIDATION, { requestId: requestId() }),
      };
    }
    const queuedReply = queued.shift();
    if (queuedReply !== undefined) return queuedReply;

    const url = new URL(request.url, 'http://test.local');
    // The route's own parse of the route's own input: `request.query` is a bag of strings, so a `q` the address
    // bar never named is *absent* here rather than `null`, and `limit` arrives as text for the schema to coerce.
    // Parsing instead of restating is the whole point — the refusal below cannot then drift from the endpoint.
    const q = url.searchParams.get('q');
    const limitParam = url.searchParams.get('limit');
    const parsed = searchQuerySchema.safeParse({
      ...(q === null ? {} : { q }),
      ...(limitParam === null ? {} : { limit: limitParam }),
    });
    if (!parsed.success) {
      return {
        status: 400,
        // The envelope `mapError()` answers with: the contract's fixed message, because the shape is shared with
        // every body error, and the field's own words in `details[]` — which is `error-handler.ts`'s
        // `detailsFrom()` in three lines (an issue path joined with `.`, an issue with no path reported as
        // `body`, the issue's own message). A page that renders the detail therefore renders what the real
        // server sends, which is the assertion `search-page.test.tsx` gets to make.
        body: errorBody('VALIDATION', API_ERROR_MESSAGES.VALIDATION, {
          details: parsed.error.issues.map((issue) => ({
            path: issue.path.length > 0 ? issue.path.join('.') : 'body',
            message: issue.message,
          })),
          requestId: requestId(),
        }),
      };
    }
    const trimmed = parsed.data.q;
    const limit = parsed.data.limit;

    const { folders, notes } = tree.tree();
    const needle = trimmed.toLowerCase();
    const hits: SearchResult[] = [];

    for (const note of notes) {
      const path = folderPathOf(folders, note.folderId);
      const body = tree.noteContent(note.id) ?? DEFAULT_NOTE_CONTENT;
      const nameHit = note.name.toLowerCase().includes(needle);
      const bodyHit = body.toLowerCase().includes(needle);
      // The folder *segments*, not the joined path: `/` is a name character nobody can type, so matching the
      // joined string would answer a search for `a/b` with something no folder is called.
      const pathMatch = path
        .split('/')
        .some((segment) => segment.length > 0 && segment.toLowerCase().includes(needle));
      if (!nameHit && !bodyHit && !pathMatch) continue;
      hits.push({
        noteId: note.id,
        name: note.name,
        folderPath: path,
        // `''` for a hit that was not in a body (the contract's own reading of `snippet`).
        snippet: bodyHit ? snippetAround(body, trimmed) : '',
        // The tier, not a weight: `name 2 > body-or-path 1` (docs/API.md #21).
        score: nameHit ? 2 : 1,
      });
    }

    // Name hits first, then the server's `content_updated_at DESC`, then `id` — and the row order the fake
    // derives from `notes` is stable enough that a test ranking two notes can rely on the tier term alone.
    const byRecency = new Map(notes.map((note) => [note.id, note.contentUpdatedAt]));
    const results = hits
      .slice()
      .sort((a, b) => {
        if (a.score !== b.score) return b.score - a.score;
        const aAt = byRecency.get(a.noteId) ?? '';
        const bAt = byRecency.get(b.noteId) ?? '';
        if (aAt !== bAt) return aAt < bAt ? 1 : -1;
        return a.noteId < b.noteId ? -1 : 1;
      })
      .slice(0, limit);

    const body: SearchResponse = { results };
    return { status: 200, body };
  };

  return {
    stub,
    fail: (reply) => {
      queued.push(reply);
    },
    hold: () => {
      let release: (reply?: Reply) => void = () => {};
      queued.push(
        new Promise<Reply>((resolve) => {
          release = (reply) => {
            resolve(reply ?? { status: 200, body: { results: [] } });
          };
        }),
      );
      return { release };
    },
  };
}

function requestId(): string {
  return `req_test_${Math.random().toString(16).slice(2, 10).padEnd(8, '0')}`;
}
