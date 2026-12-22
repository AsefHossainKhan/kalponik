import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DocumentLoader, type BookDoc } from '@/libs/document';
import { startLinkJump } from '@/app/reader/utils/linkJump';
import { wrappedFoliateView, type FoliateView } from '@/types/view';
import { makeNotesEpub } from '../helpers/notes-epub';

const NOTE = 'chapter_2.html#id_C2_01';
const NOTE_FAR = 'chapter_5.html#id_C5_01';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Going back lands where the reader was, whatever they did at the note. */
describe('returning from a link jump (browser)', () => {
  let book: BookDoc;
  let view: FoliateView;

  beforeAll(async () => {
    ({ book } = await new DocumentLoader(await makeNotesEpub(5)).open());
    await import('foliate-js/view.js');
  }, 30000);

  afterEach(() => {
    view.close();
    view.remove();
  });

  const openView = async (flow: 'paginated' | 'scrolled') => {
    view = wrappedFoliateView(document.createElement('foliate-view') as FoliateView);
    view.style.cssText = 'position:fixed;left:0;top:0;width:375px;height:700px;';
    document.body.append(view);
    await view.open(book);
    view.renderer.setAttribute('flow', flow);
    view.renderer.setAttribute('max-column-count', '1');
    await view.goTo('chapter_2.html');
    await sleep(1000);
  };

  // Where the current section's page sits in the window.
  const position = () => {
    const { primaryIndex } = view.renderer;
    const doc = view.renderer.getContents().find((c) => c.index === primaryIndex)!.doc;
    const { left, top } = doc.defaultView!.frameElement!.getBoundingClientRect();
    return { primaryIndex, left, top };
  };

  const scroll = async (px: number) => {
    view.renderer.containerPosition += px;
    await sleep(500);
  };

  const jump = async (href: string) => {
    startLinkJump(view);
    await view.goTo(href);
    await sleep(1000);
  };

  const goBack = async () => {
    view.history.back();
    await sleep(1200);
  };

  const expectSameSpot = (before: ReturnType<typeof position>) => {
    const after = position();
    expect(after.primaryIndex).toBe(before.primaryIndex);
    expect(Math.abs(after.left - before.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
  };

  it.each([NOTE, NOTE_FAR])('returns to the page after turning pages at %s', async (href) => {
    await openView('paginated');
    for (let i = 0; i < 3; i++) await view.next();
    const before = position();

    await jump(href);
    expect(position()).not.toEqual(before);
    await view.next();
    await view.prev();
    await view.prev();
    await goBack();

    expectSameSpot(before);
  }, 30000);

  it.each([NOTE, NOTE_FAR])('returns to the exact line after scrolling at %s', async (href) => {
    await openView('scrolled');
    await scroll(400);
    await scroll(637);
    const before = position();

    await jump(href);
    expect(position()).not.toEqual(before);
    await scroll(-300);
    await scroll(-450);
    await goBack();

    expectSameSpot(before);
  }, 30000);

  // The paginator doesn't report the first scroll after a navigation, so the
  // location the view last reported is still the start of the chapter.
  it('returns to where the reader is, not to the last reported location', async () => {
    await openView('scrolled');
    await scroll(637);
    const before = position();

    await jump(NOTE);
    await goBack();

    expectSameSpot(before);
  }, 30000);

  it('returns to the page a program turned to, as Read Aloud does', async () => {
    await openView('paginated');
    const doc = view.renderer
      .getContents()
      .find((c) => c.index === view.renderer.primaryIndex)!.doc;
    const range = doc.createRange();
    range.selectNodeContents(doc.querySelector('#c2p20')!);
    view.renderer.scrollToAnchor!(range);
    await sleep(500);
    const before = position();

    await jump(NOTE);
    await goBack();

    expectSameSpot(before);
  }, 30000);

  // While neighbouring chapters are still loading, the paginator can report a
  // scroll before the jump has a history entry of its own.
  it('keeps the spot when a scroll is reported halfway through the jump', async () => {
    await openView('scrolled');
    await scroll(400);
    await scroll(637);
    const before = position();

    const landed = new Promise<void>((resolve) => {
      view.renderer.addEventListener(
        'relocate',
        (event) => {
          const { detail } = event as CustomEvent;
          queueMicrotask(() => {
            view.renderer.dispatchEvent(
              new CustomEvent('relocate', { detail: { ...detail, reason: 'scroll' } }),
            );
            resolve();
          });
        },
        { once: true },
      );
    });
    await jump(NOTE);
    await landed;
    await scroll(-300);
    await scroll(-450);
    await goBack();

    expectSameSpot(before);
  }, 30000);
});
