/**
 * The shell's `Ctrl/Cmd+K`, and the one rule that keeps it out of a note (docs/plans/mvp/MVP-17.md §5).
 *
 * Two chords in this app want the same keys. PR-13 bound the editor's keymap on the textarea — `Ctrl/Cmd+B`,
 * `+I` and `+K`, where `+K` inserts a link **while the buffer has focus** — and this file owns the shell's
 * half, which focuses the `TopBar`'s search link (a command palette is backlog PR-26; the MVP's chord is one
 * link and the `Enter` that follows it). The plan's §11.3 states the precedence in one sentence: **the editor
 * is scoped against the shell**, so the chord must never pull the caret out of a note somebody is typing into,
 * and link insertion must never leak out of the editor.
 *
 * ## Mechanism, in the order it fires
 *
 * 1. **PR-13's `stopPropagation()` does the real work.** React 19 listens on the root container, so a chord
 *    the textarea handled never reaches `document` — the bubble-phase listener below literally cannot hear it.
 *    `editor-pane.test.tsx` asserts that half from the editor's side.
 * 2. **This file does not depend on it.** The handler also asks whether the focused element is a control that
 *    is taking input, and yields. That is not a redundant check, it is a *different* guarantee: the first only
 *    holds while the buffer is PR-13's textarea with that handler on it (PR-13's own header explains why the
 *    buffer is a textarea rather than CodeMirror, and R7 of the plan says that may not be forever), and a
 *    shell that grabbed the caret from whatever the editor becomes is the same bug with a new file name. It is
 *    also wider than the editor, which is the point: a chord that moves focus should not move it out of the
 *    rename field, the move dialog's text box, or the search box you are already typing into.
 *
 * So the rule is: **a focused text control owns the chord.** `document.activeElement` is the whole input, and
 * the answer is a CSS selector rather than an import of a component — the shell has no business knowing which
 * components in the app are editors.
 *
 * The browser-reserved "open a new window" chord stays unbound here, as it is in every file under
 * `apps/web/src`: the browser acts on it before any page handler sees the key (PR-15 §5), and
 * `new-note-dialog.test.tsx` greps the tree to keep that claim true — which is why this file names the chord by
 * what it does rather than by what it types.
 */
import { type RefObject, useEffect } from 'react';

/**
 * The elements that are taking input right now.
 *
 * `input` covers the search box and every credential field; `textarea` is PR-13's buffer; `select` is
 * PR-16's theme picker (a chord with a modifier is not a browser-native control action, but a control that is
 * about to change shape is not a thing to yank focus from either); `[contenteditable]` and `[role=textbox]`
 * are the two spellings a future rich buffer would use. `a[href]`, buttons and the tree rows are **not** in
 * the list: they take no text, and they are exactly where a person who wants to search has just clicked past.
 */
const TAKES_INPUT = 'textarea, input, select, [contenteditable="true"], [role="textbox"]';

/** What this module asks the event about — wide enough for a `KeyboardEvent` or a React one. */
export interface ChordKeys {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/**
 * `Ctrl/Cmd+K`, and only that.
 *
 * `Alt` or `Shift` on top makes it somebody else's chord (the browser's, or a later PR's), and `key` is read
 * lower-cased because Caps Lock and a French keyboard both hand back something else. `event.key` rather than
 * `event.code` because the target is the letter, not a physical position on one layout.
 */
export function isSearchChord(event: ChordKeys): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
  return event.key.toLowerCase() === 'k';
}

/**
 * Whether the chord belongs to whatever has focus rather than to the shell.
 *
 * Takes the element rather than reading `document.activeElement` itself, so the decision has a test that does
 * not need a page: `<body>` is the "nobody" answer, and `matches()` is the answer a browser gives.
 */
export function takesChordHere(element: Element | null): boolean {
  if (element === null || element === element.ownerDocument.body) return false;
  return element.matches(TAKES_INPUT);
}

/** A key event's target is an `EventTarget`; only an `Element` can be a text control. */
function elementOf(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : null;
}

/**
 * Focuses `target` on the shell's chord, and does nothing else, ever.
 *
 * It does not navigate: the MVP's chord focuses the **link** (MVP-17 §5), so the keyboard user decides with
 * `Enter` and the browser keeps its own back-stack honest. `preventDefault()` is asked for only once the
 * handler has decided to act, because a handler that prevents a key it did not use is how an app quietly
 * switches off a browser shortcut.
 *
 * The listener is on `document`, in the bubble phase, for the reason in the header: that is the phase PR-13's
 * `stopPropagation()` can beat, and it is the only place that sees the chord from a note row, a dialog, the
 * sidebar and a bare page alike.
 */
export function useSearchChord(target: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (!isSearchChord(event)) return;
      // The focused element is the one with the caret, and in a browser it is also the target of the key — but
      // a synthetic event can name either, and this handler would rather yield twice than steal once.
      if (takesChordHere(document.activeElement) || takesChordHere(elementOf(event.target))) return;
      const link = target.current;
      if (link === null) return;
      event.preventDefault();
      link.focus();
    }

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [target]);
}
