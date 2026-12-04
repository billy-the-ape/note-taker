// @vitest-environment jsdom
/**
 * The two `Ctrl/Cmd+K` rules, asserted in both directions (docs/plans/mvp/MVP-17.md §6, plan §11.3).
 *
 * The brief calls this criterion out twice — once as behaviour, once as a precedence claim — and it is the one
 * part of PR-17 where a passing test can mean nothing at all: an app-wide chord handler that *never* fires
 * would pass a test that only checks "the buffer still says what it said". So both halves are asserted against
 * the same booted note, and each half asserts the thing the other half would be if the rule were broken:
 *
 * * **Editor focused.** The buffer changes (the link went in — the chord did its editor job) *and* the shell's
 *   search link did not take the focus, which is the failure the plan names: "the search-link focus fires
 *   mid-edit".
 * * **Focus elsewhere.** The search link is focused, the buffer is *byte for byte what it was*, and nobody
 *   navigated — the chord focuses the page link in the MVP, it does not go to the page.
 *
 * The second line of defence gets its own case, and it needs one: PR-13's `stopPropagation()` is what makes
 * the editor case work today, and `editor-pane.test.tsx` already proves that half from the editor's side. What
 * this file proves is the shell's own check, which has to hold even when the key arrives from somewhere the
 * editor never sees — dispatched at `document.body` while the buffer holds the caret, which is the shape of a
 * synthetic event that PR-13's handler never had a chance to stop.
 *
 * `Ctrl/Cmd+N` is not tested here because nothing binds it; `new-note-dialog.test.tsx` greps the tree for that
 * claim, and PR-15's rule still holds (the browser opens a window before any page handler sees it).
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { searchChordLabel, TOPBAR_SEARCH_TEST_ID } from '../../components/layout/TopBar';
import { bootAuth } from '../../test/authHarness';
import { sessionUser } from '../../test/fakeApi';
import { makeTreeServer, noteNode, testId } from '../../test/treeApi';
import { isSearchChord, takesChordHere } from './useSearchChord';

const N_DRAFT = testId('note', 2);
const BODY = 'lorem ipsum';

async function bootNote() {
  const tree = makeTreeServer({
    folders: [],
    notes: [noteNode(N_DRAFT, 'draft', null)],
    contents: { [N_DRAFT]: BODY },
  });
  const booted = await bootAuth(`/app/note/${N_DRAFT}`, { user: sessionUser(), tree });
  await waitFor(() => expect(editor().value).toBe(BODY));
  return booted;
}

function editor(): HTMLTextAreaElement {
  return screen.getByTestId('editor') as HTMLTextAreaElement;
}

/** Select `length` characters from the caret, the way a double click would. */
function selectRange(start: number, end: number): void {
  const box = editor();
  box.focus();
  box.setSelectionRange(start, end);
}

function pressChord(target: Element, key = 'k'): void {
  fireEvent.keyDown(target, { key, ctrlKey: true });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Ctrl/Cmd+K with the editor focused', () => {
  it('inserts the link in the buffer and does not move the caret out of it', async () => {
    const { app } = await bootNote();
    const searchLink = screen.getByTestId(TOPBAR_SEARCH_TEST_ID);

    selectRange(0, 'lorem'.length);
    pressChord(editor());

    // The editor's own transform ran: `[lorem]()` with the caret inside the target (PR-13's link shape).
    expect(editor().value).toBe('[lorem]() ipsum');
    // …and the caret never left. This is the assertion that would fail if the shell grabbed the chord anyway:
    // `searchLink.focus()` would make it the active element, and the person typing would lose their place.
    expect(document.activeElement).toBe(editor());
    expect(document.activeElement).not.toBe(searchLink);
    expect(app.router.state.location.pathname).toBe(`/app/note/${N_DRAFT}`);
  });

  it('yields even when the key arrives from somewhere the editor did not stop', async () => {
    const { app } = await bootNote();
    const searchLink = screen.getByTestId(TOPBAR_SEARCH_TEST_ID);
    editor().focus();

    // Not a browser's event shape (a browser aims the key at the focused textarea, where PR-13's
    // `stopPropagation()` handles it) but the shape that tests the shell's own check: the event target is
    // `document.body`, so only `document.activeElement` can say where the caret is.
    pressChord(document.body);

    expect(document.activeElement).toBe(editor());
    expect(editor().value).toBe(BODY);
    expect(app.router.state.location.pathname).toBe(`/app/note/${N_DRAFT}`);
    expect(searchLink).not.toBe(document.activeElement);
  });
});

describe('Ctrl/Cmd+K with focus anywhere else', () => {
  it('focuses the search link, changes no buffer, and navigates to nothing', async () => {
    const { app } = await bootNote();
    // A control that takes no text: the shell's own brand link, at the other end of the bar the search link
    // lives in. (PR-13's navigation guard is not mounted on this page and a focus change is not a navigation.)
    const brand = screen.getByTestId('brand-link');
    brand.focus();
    expect(document.activeElement).toBe(brand);

    pressChord(brand);

    expect(document.activeElement).toBe(screen.getByTestId(TOPBAR_SEARCH_TEST_ID));
    // The other half of the criterion, and the one a chord that fires "too late" would break: the text is
    // untouched, so nothing is queued to the save machine and nothing has to be saved back.
    expect(editor().value).toBe(BODY);
    // Focusing the link is the whole action — the page itself is a `Enter` away, which is the MVP's design.
    expect(app.router.state.location.pathname).toBe(`/app/note/${N_DRAFT}`);
  });

  it('reaches the search page from the link the chord focused', async () => {
    const { app, user } = await bootNote();

    pressChord(screen.getByTestId('brand-link'));
    const searchLink = screen.getByTestId(TOPBAR_SEARCH_TEST_ID);
    expect(searchLink.getAttribute('href')).toBe('/app/search');

    await user.click(searchLink);
    await waitFor(() => expect(app.router.state.location.pathname).toBe('/app/search'));
    // The page the link is for is the page that answers, with its box ready.
    expect(screen.getByTestId('search-input')).toBeTruthy();
  });

  it('leaves the search box alone, because a text control owns its keystrokes', async () => {
    await bootAuth('/app/search', { user: sessionUser(), tree: true });
    const box = screen.getByTestId('search-input');
    box.focus();

    pressChord(box);

    // The chord's job is to get somebody *to* a text control, not to bounce them out of one: on the search page
    // that means the box keeps the caret. Same rule as the editor, one file wider.
    expect(document.activeElement).toBe(box);
  });
});

describe('the chord itself', () => {
  it('is Ctrl/Cmd+K and no other combination', () => {
    expect(isSearchChord({ key: 'k', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })).toBe(
      true,
    );
    expect(isSearchChord({ key: 'k', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false })).toBe(
      true,
    );
    // Caps Lock and a layout that names the key in capitals.
    expect(isSearchChord({ key: 'K', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })).toBe(
      true,
    );

    for (const event of [
      // A bare key, and a modifier with no control key beside it.
      { key: 'k', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
      { key: 'k', ctrlKey: false, metaKey: false, altKey: true, shiftKey: false },
      { key: 'b', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
      { key: 's', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
      // A modifier on top is a different chord, and one PR-13 or the browser may already own. (`Cmd+K` is not
      // in this list: on the machines with a Command key it *is* the chord, which is why the platform hint in
      // `TopBar` says `⌘K` there.)
      { key: 'k', ctrlKey: true, metaKey: false, altKey: true, shiftKey: false },
      { key: 'k', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true },
    ]) {
      expect(isSearchChord(event)).toBe(false);
    }
  });

  it('yields to whatever is taking input', () => {
    const element = (tag: string, attribute?: readonly [string, string]): Element => {
      const created = document.createElement(tag);
      if (attribute !== undefined) created.setAttribute(attribute[0], attribute[1]);
      return created;
    };

    expect(takesChordHere(element('textarea'))).toBe(true);
    expect(takesChordHere(element('input'))).toBe(true);
    expect(takesChordHere(element('select'))).toBe(true);
    // The two spellings a future rich buffer would use, so the rule does not have to be rewritten the day the
    // textarea in PR-13 becomes something else.
    expect(takesChordHere(element('div', ['contenteditable', 'true']))).toBe(true);
    expect(takesChordHere(element('div', ['role', 'textbox']))).toBe(true);

    // The controls a person who wants to search has just clicked past.
    expect(takesChordHere(element('button'))).toBe(false);
    expect(takesChordHere(element('a', ['href', '/app/search']))).toBe(false);
    expect(takesChordHere(element('div'))).toBe(false);
    // "Nobody" is not a text control, and neither is the absence of an element.
    expect(takesChordHere(document.body)).toBe(false);
    expect(takesChordHere(null)).toBe(false);
  });

  it('names the key this platform has', () => {
    expect(searchChordLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36')).toBe('⌘K');
    expect(searchChordLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('⌘K');
    expect(searchChordLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('Ctrl K');
    expect(searchChordLabel('Mozilla/5.0 (X11; Linux x86_64)')).toBe('Ctrl K');
    // The default is the browser's own answer, so the hint cannot name a key this keyboard does not have.
    expect(searchChordLabel()).toBe(/Mac|iPhone|iPad|iPod/u.test(navigator.userAgent) ? '⌘K' : 'Ctrl K');
  });
});
