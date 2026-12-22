import { CHUNK_ATTRIBUTE } from 'foliate-js/section-chunks.js';
import type { FoliateView } from '@/types/view';

/**
 * The reader's current spot as a history entry. A CFI names a line of text,
 * which is a page in paginated mode but up to a line off in scrolled mode, and
 * the view's last reported location can trail the reader there: the paginator
 * swallows the first scroll after a navigation. So measure the scroll position
 * and keep it as a fraction of the book, which the paginator maps back exactly.
 */
const getCurrentSpot = (view: FoliateView): string | { fraction: number } | undefined => {
  const { renderer } = view;
  if (renderer.scrolled && !view.isFixedLayout) {
    const { primaryIndex, start, viewSize } = renderer;
    const fractions = view.getSectionFractions();
    const from = fractions[primaryIndex] ?? 0;
    const length = (fractions[primaryIndex + 1] ?? 0) - from;
    // `start` and `viewSize` are a chunk's in a section too big to render whole.
    const isChunk = renderer
      .getContents()
      .some(
        ({ doc, index }) => index === primaryIndex && doc.querySelector(`[${CHUNK_ATTRIBUTE}]`),
      );
    if (length > 0 && viewSize > 0 && !isChunk) {
      const fraction = Math.min(1, Math.max(0, start / viewSize));
      return { fraction: from + fraction * length };
    }
  }
  return view.lastLocation?.cfi;
};

/**
 * Keeps `spot` as the current history entry until the jump adds its own. The
 * view overwrites the current entry whenever it reports a scroll, which can
 * happen at the landing first if neighbouring chapters are still loading.
 */
const holdSpot = (view: FoliateView, spot: string | { fraction: number }) => {
  const { history } = view;
  const hold = () => history.replaceState(spot);
  const release = () => {
    view.removeEventListener('relocate', hold);
    view.removeEventListener('navigate-end', release);
    history.removeEventListener('index-change', release);
  };
  hold();
  view.addEventListener('relocate', hold);
  view.addEventListener('navigate-end', release);
  history.addEventListener('index-change', release);
};

/**
 * Call right before following a link in the main view. Records where the reader
 * is, so going back returns there even when a program moved the page last (Read
 * Aloud doesn't touch the history), and tells the back button a jump begins.
 */
export const startLinkJump = (view: FoliateView) => {
  const spot = getCurrentSpot(view);
  if (spot) holdSpot(view, spot);
  view.dispatchEvent(new CustomEvent('link-jump'));
};
