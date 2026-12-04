// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  validateUserAndToken: vi.fn(),
  getTTSQuota: vi.fn(),
  getCatalog: vi.fn(),
  getVoiceService: vi.fn(),
  service: { warmup: vi.fn() },
}));

vi.mock('@/utils/access', async (orig) => ({
  ...(await orig<typeof import('@/utils/access')>()),
  validateUserAndToken: m.validateUserAndToken,
  getTTSQuota: m.getTTSQuota,
}));
vi.mock('@/libs/kalponikVoice/catalog', async (orig) => ({
  ...(await orig<typeof import('@/libs/kalponikVoice/catalog')>()),
  getCatalog: m.getCatalog,
}));
vi.mock('@/libs/kalponikVoice/service', async (orig) => ({
  ...(await orig<typeof import('@/libs/kalponikVoice/service')>()),
  getVoiceService: m.getVoiceService,
}));

import { GET, POST } from '@/app/api/tts/kalponik/route';
import { gateKalponikVoice, isKalponikVoiceEnabled } from '@/libs/kalponikVoice/gate';

const CATALOG = [
  { id: 'kokoro:af_heart', engine: 'kokoro', name: 'Heart', langs: ['en-US'] },
  { id: 'qwen3:serena', engine: 'qwen3', name: 'Serena', langs: ['en-US', 'de-DE'] },
  { id: 'omnivoice:clara', engine: 'omnivoice', name: 'Clara', langs: ['en-US'] },
];

const req = (method: 'GET' | 'POST', body?: unknown) =>
  new NextRequest('https://web.readest.com/api/tts/kalponik', {
    method,
    headers: { authorization: 'Bearer tok', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(() => {
  for (const fn of [
    m.validateUserAndToken,
    m.getTTSQuota,
    m.getCatalog,
    m.getVoiceService,
    m.service.warmup,
  ]) {
    fn.mockReset();
  }
  m.validateUserAndToken.mockResolvedValue({ user: { id: 'user-1' }, token: 'tok' });
  m.getTTSQuota.mockReturnValue(500_000);
  m.getCatalog.mockResolvedValue(CATALOG);
  m.getVoiceService.mockResolvedValue(m.service);
  m.service.warmup.mockResolvedValue(undefined);
});

afterEach(() => vi.restoreAllMocks());

const OFFERED = [
  { id: 'kokoro:af_heart', name: 'Heart', lang: 'en-US', gender: 'female' },
  { id: 'omnivoice:clara', name: 'Clara', lang: 'en-US' },
];

describe('GET /api/tts/kalponik', () => {
  it('lists every offered voice to anyone, signed in or not, without asking for a token', async () => {
    m.validateUserAndToken.mockResolvedValue({});
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ voices: OFFERED, enabled: true });
    expect(m.validateUserAndToken).not.toHaveBeenCalled();
  });

  it('says enabled: false, still listing the voices, while the daily allowance is zero', async () => {
    m.getTTSQuota.mockReturnValue(0);
    expect(await (await GET()).json()).toEqual({ voices: OFFERED, enabled: false });
  });

  it('lists without checking the voice service, which only synthesis needs', async () => {
    m.getVoiceService.mockResolvedValue(null);
    expect((await GET()).status).toBe(200);
    expect(m.getVoiceService).not.toHaveBeenCalled();
  });

  it('503s CATALOG_UNAVAILABLE when the catalog cannot be read', async () => {
    m.getCatalog.mockResolvedValueOnce(null);
    expect(await (await GET()).json()).toEqual({ error: 'CATALOG_UNAVAILABLE' });
  });
});

describe('isKalponikVoiceEnabled', () => {
  it('follows the daily Kalponik Voice allowance', () => {
    m.getTTSQuota.mockReturnValue(0);
    expect(isKalponikVoiceEnabled()).toBe(false);
    m.getTTSQuota.mockReturnValue(1);
    expect(isKalponikVoiceEnabled()).toBe(true);
  });
});

describe('gateKalponikVoice', () => {
  it('403s NOT_AUTHENTICATED without a signed-in user', async () => {
    m.validateUserAndToken.mockResolvedValue({});
    const gate = await gateKalponikVoice(req('POST'));
    expect(gate.ok).toBe(false);
    if (!gate.ok) {
      expect(gate.response.status).toBe(403);
      expect(await gate.response.json()).toEqual({ error: 'NOT_AUTHENTICATED' });
    }
  });

  it('403s NOT_ENABLED for full voices while the daily allowance is zero', async () => {
    m.getTTSQuota.mockReturnValue(0);
    const gate = await gateKalponikVoice(req('POST'));
    expect(gate.ok).toBe(false);
    if (!gate.ok) {
      expect(gate.response.status).toBe(403);
      expect(await gate.response.json()).toEqual({ error: 'NOT_ENABLED' });
    }
  });

  it('lets previews through while the daily allowance is zero', async () => {
    m.getTTSQuota.mockReturnValue(0);
    const gate = await gateKalponikVoice(req('POST'), { preview: true });
    expect(gate.ok).toBe(true);
    if (gate.ok)
      expect(gate.ctx).toEqual({ user: { id: 'user-1' }, service: m.service, catalog: CATALOG });
  });

  it('503s NOT_CONFIGURED without a voice service', async () => {
    m.getVoiceService.mockResolvedValue(null);
    const gate = await gateKalponikVoice(req('POST'));
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(await gate.response.json()).toEqual({ error: 'NOT_CONFIGURED' });
  });
});

describe('POST /api/tts/kalponik', () => {
  it('asks the service to warm a GPU worker', async () => {
    const res = await POST(req('POST', { warmup: true }));
    expect(await res.json()).toEqual({ ok: true });
    expect(m.service.warmup).toHaveBeenCalled();
  });

  it('stays best-effort when the service cannot warm up', async () => {
    m.service.warmup.mockRejectedValueOnce(new Error('unreachable'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await POST(req('POST', { warmup: true }));
    expect(await res.json()).toEqual({ ok: true });
  });

  it('accepts a plain value, as the next dev platform proxy answers RPC calls', async () => {
    m.service.warmup.mockReturnValueOnce(undefined);
    const res = await POST(req('POST', { warmup: true }));
    expect(await res.json()).toEqual({ ok: true });
  });

  it('is refused while Kalponik Voice is not enabled', async () => {
    m.getTTSQuota.mockReturnValue(0);
    expect((await POST(req('POST', { warmup: true }))).status).toBe(403);
    expect(await (await POST(req('POST', { warmup: true }))).json()).toEqual({
      error: 'NOT_ENABLED',
    });
    expect(m.service.warmup).not.toHaveBeenCalled();
  });

  it('400s on anything but a warmup', async () => {
    const res = await POST(req('POST', { input: 'Hello' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'INVALID_INPUT' });
  });
});
