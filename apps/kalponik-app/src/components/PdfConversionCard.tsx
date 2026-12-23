import React, { useCallback, useEffect, useState } from 'react';
import type { Book } from '@/types/book';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useThemeStore } from '@/store/themeStore';
import {
  isConversionRunning,
  type PdfConversionJob,
  usePdfConversionStore,
} from '@/store/pdfConversionStore';
import {
  cancelPdfConversion,
  startPdfConversion,
  takeInterruptedConversion,
} from '@/services/reflow/convertPdfBook';
import { findBookVersions } from '@/services/reflow/bookVersions';
import { useBookTransferActions } from '@/app/library/hooks/useBookTransferActions';
import { useAppRouter } from '@/hooks/useAppRouter';
import { useMakeBookAvailable } from '@/hooks/useMakeBookAvailable';
import { useScreenWakeLock } from '@/hooks/useScreenWakeLock';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import { navigateToReader, showReaderWindow } from '@/utils/nav';
import { getDirFromUILanguage } from '@/utils/rtl';
import Alert from './Alert';

const ignoreLoading = () => {};

/**
 * Hosts the PDF conversion a book menu, Book Details or the reader asks for
 * with a 'convert-pdf' event. Mounted for the whole app, so moving between the
 * library and a book neither stops the work nor hides how it is going.
 */
const PdfConversionCard: React.FC = () => {
  const _ = useTranslation();
  const router = useAppRouter();
  const { envConfig, appService } = useEnv();
  const { user } = useAuth();
  const { safeAreaInsets } = useThemeStore();
  const { job, setJob, updateJob } = usePdfConversionStore();
  const running = isConversionRunning(job);
  useScreenWakeLock(running, appService?.hasWindow, appService?.isIOSApp);

  const [, setDownloads] = useState<{ [key: string]: number }>({});
  const { handleBookDownload } = useBookTransferActions(
    envConfig,
    appService,
    useLibraryStore.getState().updateBook,
    setDownloads,
  );
  // The card reports a failed download itself.
  const downloadQuietly = useCallback(
    (book: Book, options?: { queued?: boolean }) =>
      handleBookDownload(book, { ...options, silent: true }),
    [handleBookDownload],
  );
  const ensureAvailable = useMakeBookAvailable({
    setLoading: ignoreLoading,
    handleBookDownload: downloadQuietly,
  });
  const start = useCallback(
    (book: Book) =>
      void startPdfConversion(book, { envConfig, isLoggedIn: !!user, ensureAvailable }),
    [envConfig, user, ensureAvailable],
  );

  useEffect(() => {
    const handleConvert = (event: CustomEvent) => {
      const { book } = event.detail as { book: Book };
      const { job } = usePdfConversionStore.getState();
      const { library } = useLibraryStore.getState();
      if (!isConversionRunning(job) && findBookVersions(library, book)) {
        const idle = { page: 0, total: 0, fraction: 0, hidden: false };
        usePdfConversionStore.getState().setJob({ book, status: 'confirm', ...idle });
      } else {
        start(book);
      }
    };
    // Several PDFs at once get one note rather than a question each.
    const handleOffer = (event: CustomEvent) => {
      const { books } = event.detail as { books: Book[] };
      const { library } = useLibraryStore.getState();
      const [book, ...rest] = books.filter((b) => !findBookVersions(library, b));
      if (!book || usePdfConversionStore.getState().job) return;
      if (rest.length > 0) {
        eventDispatcher.dispatch('toast', {
          type: 'info',
          timeout: 5000,
          message: _('To make a PDF’s text fit your screen, open its details and convert it.'),
        });
        return;
      }
      const idle = { page: 0, total: 0, fraction: 0, hidden: false };
      usePdfConversionStore.getState().setJob({ book, status: 'offer', ...idle });
    };
    eventDispatcher.on('convert-pdf', handleConvert);
    eventDispatcher.on('offer-pdf-conversion', handleOffer);
    return () => {
      eventDispatcher.off('convert-pdf', handleConvert);
      eventDispatcher.off('offer-pdf-conversion', handleOffer);
    };
  }, [start, _]);

  useEffect(() => {
    void takeInterruptedConversion().then((book) => {
      if (!book || usePdfConversionStore.getState().job) return;
      const idle = { page: 0, total: 0, fraction: 0, hidden: false };
      setJob({ book, status: 'error', failure: 'interrupted', ...idle });
    });
  }, [setJob]);

  useEffect(() => {
    if (!running) return;
    const warn = (event: BeforeUnloadEvent) => {
      // An open book closes itself on this event, prompt or not, so asking
      // there would leave whoever stays with a dead page.
      if (Object.keys(useReaderStore.getState().viewStates).length === 0) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [running]);

  if (!job || job.hidden) return null;
  const { title } = job.book;
  const close = () => setJob(null);
  // The page itself is never mirrored, only each dialog.
  const dir = getDirFromUILanguage() === 'rtl' ? 'rtl' : undefined;
  const bottom = { paddingBottom: `${(safeAreaInsets?.bottom || 0) + 16}px` };

  if (job.status === 'confirm' || job.status === 'offer') {
    const isOffer = job.status === 'offer';
    return (
      <div dir={dir} className='fixed inset-x-0 bottom-0 z-50 flex justify-center' style={bottom}>
        <Alert
          title={isOffer ? _('Convert to reflowable text?') : _('Convert Again')}
          message={
            isOffer
              ? _(
                  '“{{title}}” is a PDF with fixed pages. Converting adds a second book whose text fits your screen, with its own place and notes. The PDF stays. You can also do this later from the book’s details.',
                  { title },
                )
              : _('This replaces the reflowed book. Your place and highlights in it may shift.')
          }
          confirmLabel={_('Convert')}
          confirmButtonClassName='btn-contrast'
          onCancel={close}
          onConfirm={() => {
            const book = useLibraryStore.getState().getBookByHash(job.book.hash);
            if (book) start(book);
            else close();
          }}
        />
      </div>
    );
  }

  const openResult = () => {
    const hash = job.resultHash!;
    close();
    if (eventDispatcher.dispatchSync('switch-book-version', { hash })) return;
    const { settings } = useSettingsStore.getState();
    if (appService?.hasWindow && settings.openBookInNewWindow) showReaderWindow(appService, [hash]);
    else navigateToReader(router, [hash]);
  };

  const failureMessage = ({ failure }: PdfConversionJob) => {
    switch (failure) {
      case 'no_text_layer':
        return _('This PDF is made of scanned pages, so it has no text to convert.');
      case 'password_required':
        return _('This PDF is locked with a password, so it can’t be converted.');
      case 'unavailable':
        return _('The PDF couldn’t be downloaded. Check your connection and try again.');
      case 'interrupted':
        return _('The app was closed before the conversion finished. Please start it again.');
      default:
        return _('This PDF couldn’t be converted. The original is unchanged.');
    }
  };

  const statusMessage = () => {
    switch (job.status) {
      case 'downloading':
        return _('Downloading…');
      case 'saving':
        return _('Saving…');
      case 'done':
        return _('The reflowed book is ready. It is in your library next to the original PDF.');
      case 'error':
        return failureMessage(job);
      default:
        return job.page > 0
          ? _('Page {{current}} of {{total}}', { current: job.page, total: job.total })
          : _('Reading the PDF…');
    }
  };

  return (
    <div
      dir={dir}
      className='pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center px-4'
      style={bottom}
    >
      <section
        aria-label={_('PDF conversion')}
        className='eink-bordered bg-base-300 text-base-content pointer-events-auto flex w-full max-w-md flex-col gap-3 rounded-lg p-4 shadow-2xl'
      >
        <div className='flex min-w-0 flex-col gap-1 text-start'>
          <h3 className='truncate text-sm font-medium'>
            {running ? _('Converting “{{title}}”', { title }) : title}
          </h3>
          <p
            className='text-base-content/80 text-sm'
            // Page by page would read out hundreds of updates.
            role={job.status === 'converting' ? undefined : 'status'}
          >
            {statusMessage()}
          </p>
          {job.status === 'done' && job.lettersLost && (
            <p className='text-base-content/80 text-sm' role='status'>
              {_(
                'Some letters in this PDF couldn’t be read and may be missing. The original is unchanged.',
              )}
            </p>
          )}
          {running && (
            <p className='text-base-content/70 text-xs'>
              {_(
                'The original PDF is kept. The reflowed book is added to your library as a separate book.',
              )}
            </p>
          )}
        </div>
        {running && (
          <progress
            className='progress eink-bordered block h-2 w-full'
            aria-label={_('Converting “{{title}}”', { title })}
            max={1}
            value={job.status === 'downloading' ? undefined : job.fraction}
          />
        )}
        <div className='flex justify-end gap-2'>
          {running ? (
            <>
              <button
                type='button'
                className='btn btn-ghost min-h-11'
                onClick={() => updateJob({ hidden: true })}
              >
                {_('Hide')}
              </button>
              {job.status !== 'saving' && (
                <button
                  type='button'
                  className='btn btn-neutral min-h-11'
                  onClick={cancelPdfConversion}
                >
                  {_('Cancel')}
                </button>
              )}
            </>
          ) : (
            <>
              <button type='button' className='btn btn-ghost min-h-11' onClick={close}>
                {_('Close')}
              </button>
              {job.status === 'done' && (
                <button type='button' className='btn btn-contrast min-h-11' onClick={openResult}>
                  {_('Open')}
                </button>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
};

export default PdfConversionCard;
