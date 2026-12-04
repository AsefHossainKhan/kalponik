// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogVoice } from '@/libs/kalponikVoice/catalog';

const CATALOG: CatalogVoice[] = [
  { id: 'kokoro:af_heart', engine: 'kokoro', name: 'Heart', langs: ['en-US'] },
  { id: 'qwen3:serena', engine: 'qwen3', name: 'Serena', langs: ['en-US', 'de-DE'] },
  { id: 'future:x', engine: 'future', name: 'X', langs: ['en-US'] },
  { id: 'omnivoice:clara', engine: 'omnivoice', name: 'Clara', langs: ['en-US'] },
];

const fetchMock = vi.fn();

// Fresh module per test: the catalog cache is module state.
const load = async () => {
  vi.resetModules();
  return import('@/libs/kalponikVoice/catalog');
};

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('KALPONIK_TTS_CATALOG_URL', 'https://example.test/catalog.json');
  fetchMock
    .mockReset()
    .mockImplementation(async () => Response.json({ version: 1, voices: CATALOG }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('getCatalog', () => {
  it('fetches the catalog once per TTL', async () => {
    vi.useFakeTimers();
    const { getCatalog } = await load();
    expect(await getCatalog()).toEqual(CATALOG);
    expect(await getCatalog()).toEqual(CATALOG);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('https://example.test/catalog.json');
    vi.advanceTimersByTime(10 * 60 * 1000 + 1);
    await getCatalog();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns null when unconfigured or unreachable', async () => {
    let { getCatalog } = await load();
    vi.stubEnv('KALPONIK_TTS_CATALOG_URL', '');
    expect(await getCatalog()).toBeNull();

    vi.stubEnv('KALPONIK_TTS_CATALOG_URL', 'https://example.test/catalog.json');
    ({ getCatalog } = await load());
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(await getCatalog()).toBeNull();
    fetchMock.mockResolvedValueOnce(new Response('nope', { status: 500 }));
    expect(await getCatalog()).toBeNull();
  });

  it('keeps serving the last good catalog when a refresh fails', async () => {
    vi.useFakeTimers();
    const { getCatalog } = await load();
    await getCatalog();
    vi.advanceTimersByTime(10 * 60 * 1000 + 1);
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(await getCatalog()).toEqual(CATALOG);
  });

  it('drops malformed rows', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ voices: [CATALOG[0], { id: 'bad' }, null, { ...CATALOG[1], langs: 'en' }] }),
    );
    const { getCatalog } = await load();
    expect(await getCatalog()).toEqual([CATALOG[0]]);
  });
});

describe('offered voices', () => {
  it('offers Kokoro and OmniVoice voices to everyone, never Qwen3', async () => {
    // Qwen3 voices stay blocked, even though the catalog lists them.
    const { offeredVoices } = await load();
    expect(offeredVoices(CATALOG)).toEqual([
      { id: 'kokoro:af_heart', name: 'Heart', lang: 'en-US', gender: 'female' },
      { id: 'omnivoice:clara', name: 'Clara', lang: 'en-US' },
    ]);
  });

  it('hides engines not on the offered list (fail closed)', async () => {
    const { isVoiceOffered } = await load();
    expect(isVoiceOffered(CATALOG[0]!)).toBe(true);
    expect(isVoiceOffered(CATALOG[1]!)).toBe(false);
    expect(isVoiceOffered(CATALOG[2]!)).toBe(false);
  });

  it('lists a multilingual voice once per language', async () => {
    const { offeredVoices } = await load();
    const multi = { id: 'omnivoice:m', engine: 'omnivoice', name: 'M', langs: ['en-US', 'de-DE'] };
    expect(offeredVoices([multi]).map((v) => v.lang)).toEqual(['en-US', 'de-DE']);
  });

  it("states each voice's gender: the catalog's, else the one a Kokoro id spells", async () => {
    const { offeredVoices, getCatalog } = await load();
    fetchMock.mockResolvedValueOnce(
      Response.json({
        voices: [
          { ...CATALOG[3], gender: 'female' },
          { id: 'kokoro:bm_george', engine: 'kokoro', name: 'George', langs: ['en-GB'] },
          { id: 'kokoro:zf_001', engine: 'kokoro', name: 'Zifang', langs: ['zh-CN'] },
          { id: 'omnivoice:x', engine: 'omnivoice', name: 'X', langs: ['en-US'], gender: 'robot' },
        ],
      }),
    );
    const genders = offeredVoices((await getCatalog())!).map(({ id, gender }) => [id, gender]);
    expect(genders).toEqual([
      ['omnivoice:clara', 'female'],
      ['kokoro:bm_george', 'male'],
      ['kokoro:zf_001', 'female'],
      ['omnivoice:x', undefined],
    ]);
  });

  it('finds voices by id', async () => {
    const { findVoice } = await load();
    expect(findVoice(CATALOG, 'qwen3:serena')?.name).toBe('Serena');
    expect(findVoice(CATALOG, 'kokoro:nope')).toBeUndefined();
  });
});
