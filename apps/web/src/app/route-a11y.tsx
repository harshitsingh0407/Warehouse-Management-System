import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router';
import { MAIN_ID, titleFor } from '../lib/page-title';

/** Wait this long at most for a lazily loaded page to render its heading. */
const HEADING_WAIT_MS = 5_000;

/**
 * Page title + focus after navigation (Phase 10, accessibility).
 *
 * A single-page app changes the screen without a page load, so by default:
 *   - the browser tab title stays "WMS" on every page (useless in history, bookmarks, tabs);
 *   - keyboard focus stays on the link that was clicked, and a screen reader says nothing:
 *     a blind user doesn't know the page changed.
 * What a real page load does, we do by hand: when the PATH changes (not just ?filters), wait for
 * the page's <h1> (pages are lazy, so it can arrive a moment later), put its text in the title,
 * and move focus to it so a screen reader reads it out. The title keeps following the heading
 * (a detail page's heading changes from "Loading…" to "ASN-0007").
 *
 * Every page has exactly one <h1>; this component relies on that convention (docs/conventions).
 */
export function RouteFocusAndTitle() {
  const { pathname } = useLocation();
  const firstRender = useRef(true);

  useEffect(() => {
    const main = document.getElementById(MAIN_ID);
    if (!main) return;
    const moveFocus = !firstRender.current; // first load: leave focus where the browser put it
    firstRender.current = false;
    let focused = !moveFocus;

    const apply = () => {
      const h1 = main.querySelector('h1');
      const title = titleFor(h1?.textContent);
      if (document.title !== title) document.title = title;
      if (h1 && !focused) {
        focused = true;
        if (!h1.hasAttribute('tabindex')) h1.setAttribute('tabindex', '-1');
        h1.focus({ preventScroll: true });
      }
    };

    apply();
    const observer = new MutationObserver(apply);
    observer.observe(main, { childList: true, subtree: true, characterData: true });
    // Focus only for a while after navigating; the title keeps following until the next one.
    const stopFocusing = window.setTimeout(() => {
      focused = true;
    }, HEADING_WAIT_MS);
    return () => {
      observer.disconnect();
      window.clearTimeout(stopFocusing);
    };
  }, [pathname]);

  return null;
}

/**
 * "Skip to main content": the first thing Tab reaches on every page. Keyboard users jump past
 * the navigation (a dozen links) straight to the page. Invisible until focused.
 */
export function SkipLink() {
  return (
    <a
      href={`#${MAIN_ID}`}
      onClick={(e) => {
        // Move focus explicitly: some browsers scroll to the anchor but leave focus behind.
        const main = document.getElementById(MAIN_ID);
        if (main) {
          e.preventDefault();
          main.focus();
        }
      }}
      className="sr-only z-50 rounded-md bg-white px-3 py-2 text-sm font-semibold text-slate-900 shadow focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:outline-2 focus:outline-blue-600"
    >
      Skip to main content
    </a>
  );
}
