import { NextRequest, NextResponse } from 'next/server';
import { getCatalog, offeredVoices } from '@/libs/kalponikVoice/catalog';
import {
  errorResponse,
  gateKalponikVoice,
  isKalponikVoiceEnabled,
} from '@/libs/kalponikVoice/gate';

// Kalponik Voice voices, read from the catalog alone: listing never asks the
// voice worker, which only synthesis needs, so a worker that is briefly
// unreachable never hides the engine. The same list for every reader, signed
// in or not; `enabled` is false while the operator gives no daily allowance,
// and the app then greys the voices out.
export async function GET() {
  const catalog = await getCatalog();
  if (!catalog) return errorResponse('CATALOG_UNAVAILABLE', 503);
  return NextResponse.json({
    voices: offeredVoices(catalog),
    enabled: isKalponikVoiceEnabled(),
  });
}

// Voice-picker-open warmup: boots a worker so the first window is warm.
export async function POST(request: NextRequest) {
  const gate = await gateKalponikVoice(request);
  if (!gate.ok) return gate.response;
  const body = (await request.json().catch(() => null)) as { warmup?: unknown } | null;
  if (body?.warmup !== true) return errorResponse('INVALID_INPUT', 400);
  // Best effort: the voice picker does not wait on it.
  try {
    await gate.ctx.service.warmup();
  } catch (error) {
    console.warn('Kalponik Voice warmup failed:', error);
  }
  return NextResponse.json({ ok: true });
}
