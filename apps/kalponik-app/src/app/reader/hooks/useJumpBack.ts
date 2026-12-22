import { useCallback, useEffect, useState } from 'react';
import type { FoliateView } from '@/types/view';

const VISIBLE_MS = 10_000;
// A page turn moves by a whole screen, give or take sub-pixel rounding.
const HIDE_AFTER_SCREENS = 0.95;

/**
 * Whether to offer the way back after a link jump (see `startLinkJump`): for
 * ten seconds, or until the reader has moved on by about a screen.
 */
export const useJumpBack = (view: FoliateView | null) => {
  const [canJumpBack, setCanJumpBack] = useState(false);

  useEffect(() => {
    if (!view) return;
    const { history, renderer } = view;
    let jump: { fromCfi?: string; recorded: boolean } | null = null;
    let landing: { cfi?: string; frame?: Element | null; origin: number; last: number } | null =
      null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // The landing section moves with the page, and unlike the scroll offset
    // its place on screen is unaffected by sections loading above it.
    const getPosition = (frame: Element) =>
      frame.getBoundingClientRect()[renderer.scrollProp === 'scrollTop' ? 'top' : 'left'];

    const hide = () => {
      clearTimeout(timer);
      landing = null;
      setCanJumpBack(false);
    };
    const onJump = () => {
      jump = { fromCfi: view.lastLocation?.cfi, recorded: false };
    };
    // Any other move through the history changes what going back means.
    const onHistoryChange = () => {
      if (jump) jump.recorded = true;
      hide();
    };
    const onNavigateEnd = () => {
      const finished = jump;
      jump = null;
      const { cfi, range } = view.lastLocation ?? {};
      if (!finished?.recorded || cfi === finished.fromCfi) return;
      const frame = range?.startContainer.ownerDocument?.defaultView?.frameElement;
      const position = frame ? getPosition(frame) : 0;
      landing = { cfi, frame, origin: position, last: position };
      timer = setTimeout(hide, VISIBLE_MS);
      setCanJumpBack(true);
    };
    const onMove = (event: Event) => {
      if (!landing) return;
      const { frame, cfi } = landing;
      // Fixed-layout pages report no range: there a new page is a screen.
      if (!frame) {
        if (view.lastLocation?.cfi !== cfi) hide();
        return;
      }
      if (!frame.isConnected) return hide();
      const position = getPosition(frame);
      // The page settling into place (the next chapter loading below a note at
      // the end of this one) is not the reader moving on.
      if (event instanceof CustomEvent && event.detail?.reason === 'anchor') {
        landing.origin += position - landing.last;
      }
      landing.last = position;
      if (Math.abs(position - landing.origin) >= renderer.size * HIDE_AFTER_SCREENS) hide();
    };

    view.addEventListener('link-jump', onJump);
    view.addEventListener('navigate-end', onNavigateEnd);
    // The renderer's own event, as it says why the page moved.
    renderer.addEventListener('relocate', onMove);
    renderer.addEventListener('scroll', onMove);
    history.addEventListener('index-change', onHistoryChange);
    return () => {
      hide();
      view.removeEventListener('link-jump', onJump);
      view.removeEventListener('navigate-end', onNavigateEnd);
      renderer.removeEventListener('relocate', onMove);
      renderer.removeEventListener('scroll', onMove);
      history.removeEventListener('index-change', onHistoryChange);
    };
  }, [view]);

  const jumpBack = useCallback(() => view?.history.back(), [view]);

  return { canJumpBack, jumpBack };
};
