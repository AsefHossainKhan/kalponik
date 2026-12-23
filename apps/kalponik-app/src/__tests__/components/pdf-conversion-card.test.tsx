// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Book } from '@/types/book';
import type { PdfConversionFailure, PdfConversionJob } from '@/store/pdfConversionStore';

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  cancel: vi.fn(),
  interrupted: null as { hash: string; title: string } | null,
  navigate: vi.fn(),
  router: {},
  env: {},
}));
vi.mock('@/services/reflow/convertPdfBook', () => ({
  startPdfConversion: mocks.start,
  cancelPdfConversion: mocks.cancel,
  takeInterruptedConversion: async () => mocks.interrupted,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: mocks.env, appService: null }),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useAppRouter', () => ({ useAppRouter: () => mocks.router }));
vi.mock('@/hooks/useScreenWakeLock', () => ({ useScreenWakeLock: () => {} }));
vi.mock('@/hooks/useMakeBookAvailable', () => ({ useMakeBookAvailable: () => vi.fn() }));
vi.mock('@/app/library/hooks/useBookTransferActions', () => ({
  useBookTransferActions: () => ({ handleBookDownload: vi.fn() }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation:
    () =>
    (text: string, values: Record<string, unknown> = {}) =>
      text.replace(/{{(\w+)}}/g, (_, key) => String(values[key])),
}));
vi.mock('@/utils/nav', () => ({ navigateToReader: mocks.navigate, showReaderWindow: vi.fn() }));

const { useLibraryStore } = await import('@/store/libraryStore');
const { usePdfConversionStore } = await import('@/store/pdfConversionStore');
const { eventDispatcher } = await import('@/utils/event');
const { default: PdfConversionCard } = await import('@/components/PdfConversionCard');

const PDF = 'a'.repeat(32);
const EPUB = 'b'.repeat(32);
const pdf = {
  hash: PDF,
  format: 'PDF',
  title: 'Agents',
  author: '',
  createdAt: 1,
  updatedAt: 1,
} as Book;
const epub = {
  ...pdf,
  hash: EPUB,
  format: 'EPUB',
  metadata: { title: 'Agents', author: '', language: 'en', reflowOf: PDF },
} as Book;
const show = (job: Partial<PdfConversionJob>) =>
  act(() =>
    usePdfConversionStore.getState().setJob({
      book: pdf,
      status: 'converting',
      page: 0,
      total: 0,
      fraction: 0,
      hidden: false,
      ...job,
    }),
  );
const ask = (book: Book) =>
  act(async () => {
    await eventDispatcher.dispatch('convert-pdf', { book });
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.interrupted = null;
  usePdfConversionStore.setState({ job: null });
  useLibraryStore.getState().setLibrary([pdf]);
});
afterEach(cleanup);

describe('PdfConversionCard', () => {
  it('shows nothing and converts nothing until asked', async () => {
    const { container } = render(<PdfConversionCard />);
    expect(container.textContent).toBe('');
    expect(mocks.start).not.toHaveBeenCalled();
    await ask(pdf);
    expect(mocks.start).toHaveBeenCalledWith(pdf, expect.anything());
  });

  const offer = (books: Book[]) =>
    act(async () => {
      await eventDispatcher.dispatch('offer-pdf-conversion', { books });
    });

  it('offers to convert a PDF that was just added, and starts only on a yes', async () => {
    render(<PdfConversionCard />);
    await offer([pdf]);
    expect(screen.getByText('Convert to reflowable text?')).toBeTruthy();
    expect(mocks.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Convert'));
    expect(mocks.start).toHaveBeenCalledWith(pdf, expect.anything());
  });

  it('asks nothing when several PDFs are added, or one already converted', async () => {
    render(<PdfConversionCard />);
    await offer([pdf, { ...pdf, hash: 'c'.repeat(32) }]);
    expect(usePdfConversionStore.getState().job).toBeNull();
    useLibraryStore.getState().setLibrary([pdf, epub]);
    await offer([pdf]);
    expect(usePdfConversionStore.getState().job).toBeNull();
  });

  it('asks before it replaces a reflowed version', async () => {
    useLibraryStore.getState().setLibrary([pdf, epub]);
    render(<PdfConversionCard />);
    await ask(pdf);
    expect(mocks.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Convert'));
    expect(mocks.start).toHaveBeenCalledTimes(1);
  });

  it('shows the page it is at, and cancels or hides', () => {
    render(<PdfConversionCard />);
    show({ page: 3, total: 40, fraction: 0.075 });
    expect(screen.getByText('Page 3 of 40')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('value')).toBe('0.075');
    fireEvent.click(screen.getByText('Cancel'));
    expect(mocks.cancel).toHaveBeenCalled();
    fireEvent.click(screen.getByText('Hide'));
    expect(screen.queryByText('Page 3 of 40')).toBeNull();
    expect(usePdfConversionStore.getState().job).not.toBeNull();
  });

  it('reads from the right in a right-to-left language, like the dialogs', () => {
    localStorage.setItem('i18nextLng', 'ar');
    render(<PdfConversionCard />);
    show({ page: 3, total: 40 });
    expect(screen.getByText('Page 3 of 40').closest('[dir]')?.getAttribute('dir')).toBe('rtl');
    localStorage.removeItem('i18nextLng');
  });

  it('offers no cancel once the book is being saved', () => {
    render(<PdfConversionCard />);
    show({ status: 'saving' });
    expect(screen.queryByText('Cancel')).toBeNull();
  });

  it.each<[PdfConversionFailure, RegExp]>([
    ['no_text_layer', /no text to convert/],
    ['password_required', /locked with a password/],
    ['unavailable', /couldn’t be downloaded/],
    ['interrupted', /closed before the conversion finished/],
    ['parse_failed', /original is unchanged/],
  ])('says what went wrong: %s', (failure, message) => {
    render(<PdfConversionCard />);
    show({ status: 'error', failure });
    expect(screen.getByText(message)).toBeTruthy();
    fireEvent.click(screen.getByText('Close'));
    expect(usePdfConversionStore.getState().job).toBeNull();
  });

  it('warns about letters that could not be read, and only then', () => {
    render(<PdfConversionCard />);
    show({ status: 'done', resultHash: EPUB });
    expect(screen.queryByText(/couldn’t be read/)).toBeNull();
    show({ status: 'done', resultHash: EPUB, lettersLost: true });
    expect(screen.getByText(/Some letters in this PDF couldn’t be read/)).toBeTruthy();
    expect(screen.getByText(/reflowed book is ready/)).toBeTruthy();
  });

  it('opens the result in the reader that has the book open, else in a new one', () => {
    render(<PdfConversionCard />);
    show({ status: 'done', resultHash: EPUB });
    fireEvent.click(screen.getByText('Open'));
    expect(mocks.navigate).toHaveBeenCalledWith(mocks.router, [EPUB]);

    const inReader = vi.fn(() => true);
    eventDispatcher.onSync('switch-book-version', inReader);
    show({ status: 'done', resultHash: EPUB });
    fireEvent.click(screen.getByText('Open'));
    eventDispatcher.offSync('switch-book-version', inReader);
    expect(inReader).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
  });

  it('tells about a conversion the app was closed on', async () => {
    mocks.interrupted = { hash: PDF, title: 'Agents' };
    render(<PdfConversionCard />);
    await waitFor(() => expect(screen.getByText(/closed before/)).toBeTruthy());
  });
});
