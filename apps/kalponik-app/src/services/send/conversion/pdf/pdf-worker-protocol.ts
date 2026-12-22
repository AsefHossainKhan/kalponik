import type { PdfProgress } from './convertPdf';
import type { PdfEnvironment } from './pdfSource';

export interface PdfWorkerRequest {
  file: File;
  env: PdfEnvironment;
}

export type PdfWorkerResponse =
  | { type: 'progress'; progress: PdfProgress }
  /** The book travels as a Blob, which the browser hands over uncopied. */
  | {
      type: 'success';
      epub: Blob;
      name: string;
      title: string;
      author: string;
      lettersLost?: boolean;
    }
  | { type: 'error'; message: string; code?: string };
