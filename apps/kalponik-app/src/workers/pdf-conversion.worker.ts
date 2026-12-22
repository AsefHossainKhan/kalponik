import { convertPdfToEpub } from '../services/send/conversion/pdf/convertPdf';
import type {
  PdfWorkerRequest,
  PdfWorkerResponse,
} from '../services/send/conversion/pdf/pdf-worker-protocol';
import { ConversionError } from '../services/send/conversion/types';

const workerContext = self as unknown as DedicatedWorkerGlobalScope;
const respond = (response: PdfWorkerResponse) => workerContext.postMessage(response);

workerContext.onmessage = async ({ data }: MessageEvent<PdfWorkerRequest>) => {
  try {
    const { file, title, author, lettersLost } = await convertPdfToEpub(data.file, data.env, {
      onProgress: (progress) => respond({ type: 'progress', progress }),
    });
    respond({ type: 'success', epub: file, name: file.name, title, author, lettersLost });
  } catch (error) {
    respond({
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
      code: error instanceof ConversionError ? error.code : undefined,
    });
  }
};
