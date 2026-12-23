import { create } from 'zustand';
import type { Book } from '@/types/book';

export type PdfConversionStatus =
  /** A PDF was just added: asks whether to convert it. */
  'offer' | 'confirm' | 'downloading' | 'converting' | 'saving' | 'done' | 'error';

/** Why a conversion ended without a book. */
export type PdfConversionFailure =
  | 'no_text_layer'
  | 'password_required'
  | 'unavailable'
  /** The app was closed on it. */
  | 'interrupted'
  | 'parse_failed';

export interface PdfConversionJob {
  /** The PDF. */
  book: Pick<Book, 'hash' | 'title'>;
  status: PdfConversionStatus;
  page: number;
  total: number;
  /** Overall share converted, from 0 to 1. */
  fraction: number;
  failure?: PdfConversionFailure;
  /** Hash of the finished reflowed version. */
  resultHash?: string;
  /** Some letters of the PDF could not be read and are missing from it. */
  lettersLost?: boolean;
  /** The user put the progress card away; the job goes on. */
  hidden: boolean;
}

interface PdfConversionState {
  job: PdfConversionJob | null;
  setJob: (job: PdfConversionJob | null) => void;
  updateJob: (patch: Partial<PdfConversionJob>) => void;
}

/** The one PDF conversion this window runs, outside any screen's life. */
export const usePdfConversionStore = create<PdfConversionState>((set) => ({
  job: null,
  setJob: (job) => set({ job }),
  updateJob: (patch) => set(({ job }) => ({ job: job && { ...job, ...patch } })),
}));

export const isConversionRunning = (job: PdfConversionJob | null): boolean =>
  !!job && ['downloading', 'converting', 'saving'].includes(job.status);
