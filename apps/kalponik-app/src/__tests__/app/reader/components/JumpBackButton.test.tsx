import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JumpBackButton from '@/app/reader/components/JumpBackButton';
import { startLinkJump } from '@/app/reader/utils/linkJump';
import type { FoliateView } from '@/types/view';

const BOOK_KEY = 'book-1';
const SCREEN = 600;
const h = vi.hoisted(() => ({ view: null as unknown, hoveredBookKey: '' }));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    hoveredBookKey: h.hoveredBookKey,
    getView: () => h.view,
    getViewSettings: () => ({}),
    getViewState: () => ({}),
  }),
}));

class FakeHistory extends EventTarget {
  replaceState = vi.fn();
  back = vi.fn(() => this.change());
  change() {
    this.dispatchEvent(new Event('index-change'));
  }
}

/** The parts of the view the button watches, with one section on screen. */
class FakeView extends EventTarget {
  history = new FakeHistory();
  renderer = Object.assign(new EventTarget(), { size: SCREEN, scrollProp: 'scrollTop' });
  lastLocation: { cfi: string; range: Range | null } = { cfi: 'start', range: null };
  offset = 0;

  constructor() {
    super();
    const frame = document.createElement('iframe');
    document.body.append(frame);
    frame.getBoundingClientRect = () => ({ top: this.offset, left: 0 }) as DOMRect;
    this.lastLocation.range = frame.contentDocument!.createRange();
    this.lastLocation.range.selectNodeContents(frame.contentDocument!.body);
  }
  relocate(cfi: string, reason = 'page') {
    this.lastLocation = { ...this.lastLocation, cfi };
    this.dispatchEvent(new CustomEvent('relocate'));
    this.renderer.dispatchEvent(new CustomEvent('relocate', { detail: { reason } }));
  }
  goTo(cfi: string) {
    this.dispatchEvent(new CustomEvent('navigate-start'));
    this.relocate(cfi);
    this.history.change();
    this.dispatchEvent(new CustomEvent('navigate-end'));
  }
  followLink(cfi: string) {
    startLinkJump(this as unknown as FoliateView);
    this.goTo(cfi);
  }
  scroll(px: number) {
    this.offset -= px;
    this.renderer.dispatchEvent(new Event('scroll'));
  }
  /** The renderer holding its place while the next chapter loads below. */
  reanchor(px: number) {
    this.offset -= px;
    this.relocate(this.lastLocation.cfi, 'anchor');
    this.renderer.dispatchEvent(new Event('scroll'));
  }
}

describe('JumpBackButton', () => {
  let view: FakeView;
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const button = () => screen.queryByRole('button', { name: 'Go Back' });

  beforeEach(() => {
    vi.useFakeTimers();
    h.hoveredBookKey = '';
    view = new FakeView();
    h.view = view;
    render(<JumpBackButton bookKey={BOOK_KEY} gridInsets={insets} />);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('appears after a link jump and goes back through the view history', () => {
    expect(button()).toBeNull();
    act(() => view.followLink('note'));
    fireEvent.click(button()!);
    expect(view.history.back).toHaveBeenCalledTimes(1);
    expect(button()).toBeNull();
  });

  it('stays away for page turns and for jumps that are not links', () => {
    act(() => view.relocate('page-2'));
    act(() => view.goTo('search-result'));
    expect(button()).toBeNull();
  });

  it('stays away when the link leads to the spot already on screen', () => {
    act(() => view.followLink('start'));
    expect(button()).toBeNull();
  });

  it('stays away when the link could not be followed', () => {
    act(() => {
      startLinkJump(view as unknown as FoliateView);
      view.dispatchEvent(new CustomEvent('navigate-end'));
    });
    expect(button()).toBeNull();
  });

  it('hides after ten seconds', () => {
    act(() => view.followLink('note'));
    act(() => vi.advanceTimersByTime(9_900));
    expect(button()).not.toBeNull();
    act(() => vi.advanceTimersByTime(200));
    expect(button()).toBeNull();
  });

  it('starts the ten seconds again for a second jump', () => {
    act(() => view.followLink('note'));
    act(() => vi.advanceTimersByTime(9_000));
    act(() => view.followLink('another-note'));
    act(() => vi.advanceTimersByTime(9_000));
    expect(button()).not.toBeNull();
  });

  it('hides after about a screen of scrolling, in either direction', () => {
    act(() => view.followLink('note'));
    act(() => view.scroll(SCREEN / 2));
    act(() => view.scroll(-SCREEN / 2));
    act(() => view.scroll(-SCREEN / 2));
    expect(button()).not.toBeNull();
    act(() => view.scroll(-SCREEN / 2));
    expect(button()).toBeNull();
  });

  it('does not count the page settling into place as the reader scrolling', () => {
    act(() => view.followLink('note'));
    act(() => view.scroll(-SCREEN / 2));
    act(() => view.reanchor(SCREEN * 2));
    expect(button()).not.toBeNull();
    act(() => view.scroll(-SCREEN / 4));
    expect(button()).not.toBeNull();
    act(() => view.scroll(-SCREEN / 4));
    expect(button()).toBeNull();
  });

  it('hides once the reader turns the page in a book without text ranges', () => {
    view.lastLocation.range = null;
    act(() => view.followLink('pdf-page-9'));
    act(() => view.relocate('pdf-page-9'));
    expect(button()).not.toBeNull();
    act(() => view.relocate('pdf-page-10'));
    expect(button()).toBeNull();
  });

  it('hides when the reader goes elsewhere or back by other means', () => {
    act(() => view.followLink('note'));
    act(() => view.goTo('search-result'));
    expect(button()).toBeNull();
    act(() => view.followLink('note'));
    act(() => view.history.back());
    expect(button()).toBeNull();
  });
});
