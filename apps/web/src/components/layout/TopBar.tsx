/**
 * The bar across the top of the app (docs/plans/mvp/MVP-12.md §4).
 *
 * Three things live here, and each is here for a reason: the **brand**, which is the only link that means
 * "the top of the tree" and is how a person on a deep link gets out of it; the **theme**, which PR-08 put in
 * the root chrome and PR-16 moves into settings without changing this line; and the **sign-out**, which is the
 * one control that has to be reachable from anywhere in the app because the reason people reach for it is that
 * something has gone wrong.
 *
 * The sign-out is PR-08's `signOut()` on purpose: that call owns the whole transition — `POST
 * /api/auth/logout`, then `queryClient.clear()`, then the route — so a sidebar cannot end up showing notes to
 * a person whose cookie is already gone. Its `data-testid="sign-out"` is the one selector PR-08 established on
 * `/welcome` and PR-19's e2e suite keeps using: the criterion it proves ("logout really ended the session") is
 * the same criterion, only one route deeper.
 *
 * PR-17's search entry goes in the middle of this bar: a link to `/app/search`, focused by the shell's
 * `Ctrl/Cmd+K`. It is a **link** and not a box on purpose (§5 of that brief) — the MVP has no command palette
 * (backlog PR-26), so the chord's whole job is to move the caret to a page that can take a query, and a link is
 * the thing you `Enter` into that page. The chord itself is `features/search/useSearchChord.ts`, mounted here
 * because this file owns the element it focuses; the rule it obeys (never take the caret from a text control,
 * which is how PR-13's editor keeps its own `Ctrl/Cmd+K` for link insertion) is that file's argument to make.
 */

import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';

import { failureMessage } from '../../features/auth/auth.api';
import { useSession } from '../../features/auth/useSession';
import { useSearchChord } from '../../features/search/useSearchChord';
import { Button } from '../ui/Button';
import { FormMessage } from '../ui/Field';
import { useToast } from '../ui/Toast';
import { ThemeToggle } from './ThemeToggle';

/**
 * The chord's name, as this platform spells it.
 *
 * `⌘K` on the machines that have a Command key and `Ctrl K` on the ones that do not, because a hint naming a
 * key this keyboard does not have is worse than no hint. It reads the user agent rather than the operating
 * system, because that is the only thing a page is handed; the caller may pass the string it wants checked,
 * which is what makes both answers testable without a browser.
 */
export function searchChordLabel(userAgent: string = navigator.userAgent): string {
  return /Mac|iPhone|iPad|iPod/u.test(userAgent) ? '⌘K' : 'Ctrl K';
}

/** The `data-testid` PR-17 §4 pins, and the element the chord focuses. */
export const TOPBAR_SEARCH_TEST_ID = 'topbar-search';

export function TopBar() {
  const { user, signOut } = useSession();
  const { toast } = useToast();
  const [signingOut, setSigningOut] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  // The chord's target. A ref rather than an `id` lookup because the shell has one of these and it is the
  // component that knows which one.
  const searchLink = useRef<HTMLAnchorElement | null>(null);
  useSearchChord(searchLink);
  const chordLabel = searchChordLabel();

  async function onSignOut(): Promise<void> {
    setSigningOut(true);
    setFailure(undefined);
    try {
      await signOut();
    } catch (error) {
      // The context owns the transition, so a failure here means the session is still alive: say so in both
      // places PR-08 established, next to the button that caused it and in the toast that outlives a scroll.
      const message = failureMessage(error);
      setFailure(message);
      toast({ title: 'Could not sign out', description: message, tone: 'error' });
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <header
      className="flex h-12 items-center gap-3 border-b border-line bg-surface px-3"
      data-testid="topbar"
    >
      <Link
        to="/app"
        className="rounded-md px-1 text-sm font-semibold tracking-wide text-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        data-testid="brand-link"
      >
        Note Taker
      </Link>
      {/* The search entry: a link, so `Enter` is the navigation and the chord has nothing else to decide.
          PR-19's suite can also reach the page by clicking this, which is the point of a visible entry rather
          than a keyboard-only one. */}
      <Link
        ref={searchLink}
        to="/app/search"
        className="flex items-center gap-2 rounded-md border border-line bg-paper px-2 py-1 text-sm text-ink-muted
          hover:border-brand hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        data-testid={TOPBAR_SEARCH_TEST_ID}
      >
        <span>Search</span>
        <kbd className="rounded border border-line bg-surface px-1 font-mono text-[10px] text-ink-muted">
          {chordLabel}
        </kbd>
      </Link>
      <span className="flex-1" />
      {user === null ? (
        // The guard should not allow this state, but the bar renders during the moment between the logout
        // response and the route changing under it, and a header that throws there is a white page.
        <span className="text-sm text-ink-muted" data-testid="topbar-user">
          signed out
        </span>
      ) : (
        <span className="truncate text-sm text-ink-muted" data-testid="topbar-user">
          {user.username}
        </span>
      )}
      <ThemeToggle />
      <Button variant="ghost" size="sm" onClick={onSignOut} loading={signingOut} data-testid="sign-out">
        Sign out
      </Button>
      {failure === undefined ? null : (
        <span className="max-w-64 truncate">
          {/* PR-08 put this message on `/welcome` and PR-19 selects it by that id; the control moved into the
              bar, the id did not. */}
          <FormMessage tone="error" testId="sign-out-error">
            {failure}
          </FormMessage>
        </span>
      )}
    </header>
  );
}
