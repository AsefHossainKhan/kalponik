import { NextResponse } from 'next/server';
import { getTTSQuota, validateUserAndToken } from '@/utils/access';
import { type CatalogVoice, getCatalog } from './catalog';
import { getVoiceService, type KalponikVoiceService } from './service';

// Checks shared by the Kalponik Voice routes, in order: auth, the service
// (absent or switched off: NOT_CONFIGURED), the operator's daily allowance
// (zero: NOT_ENABLED), catalog. Error bodies are flat string codes:
// fetchWithAuth throws body.error as the Error message, so an object would
// reach the client as "[object Object]".

export interface KalponikVoiceContext {
  user: { id: string };
  service: KalponikVoiceService;
  catalog: CatalogVoice[];
}

export const errorResponse = (error: string, status: number, headers?: HeadersInit) =>
  NextResponse.json({ error }, { status, headers });

/** Whether the operator gave readers a daily Kalponik Voice allowance. */
export const isKalponikVoiceEnabled = (): boolean => getTTSQuota() > 0;

// `preview`: voice previews, open to every signed-in reader even when full
// voices are off.
export const gateKalponikVoice = async (
  request: Request,
  { preview = false } = {},
): Promise<{ ok: true; ctx: KalponikVoiceContext } | { ok: false; response: NextResponse }> => {
  const { user, token } = await validateUserAndToken(request.headers.get('authorization'));
  if (!user || !token) return { ok: false, response: errorResponse('NOT_AUTHENTICATED', 403) };
  const service = await getVoiceService();
  if (!service) return { ok: false, response: errorResponse('NOT_CONFIGURED', 503) };
  if (!preview && !isKalponikVoiceEnabled()) {
    return { ok: false, response: errorResponse('NOT_ENABLED', 403) };
  }
  const catalog = await getCatalog();
  if (!catalog) return { ok: false, response: errorResponse('NOT_CONFIGURED', 503) };
  return { ok: true, ctx: { user, service, catalog } };
};
