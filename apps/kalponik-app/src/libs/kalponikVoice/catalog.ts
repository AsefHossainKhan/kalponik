// Kalponik Voice catalog: server-owned data exported by the TTS worker
// (scripts/export_catalog.py) and uploaded with each worker release, so adding
// a preset voice never needs an app release. Fetched instead of asked from the
// worker because a catalog job would cold-start a GPU on every reader open.

export interface CatalogVoice {
  id: string;
  engine: string;
  name: string;
  langs: string[];
  gender?: 'female' | 'male';
}

export interface OfferedVoice {
  id: string;
  name: string;
  lang: string;
  gender?: 'female' | 'male';
}

const CATALOG_TTL_MS = 10 * 60 * 1000;

// The engines whose voices are offered. An engine missing here is hidden (fail
// closed), so a new worker engine never reaches users before this is decided.
// Qwen3 is left out on purpose: its voices stay blocked.
export const OFFERED_ENGINES: ReadonlySet<string> = new Set(['kokoro', 'omnivoice']);

let cached: { voices: CatalogVoice[]; fetchedAt: number } | null = null;

const isCatalogVoice = (v: unknown): v is CatalogVoice => {
  const r = v as Partial<CatalogVoice> | null;
  return (
    !!r &&
    typeof r.id === 'string' &&
    typeof r.engine === 'string' &&
    typeof r.name === 'string' &&
    Array.isArray(r.langs) &&
    r.langs.every((l) => typeof l === 'string')
  );
};

export const getCatalog = async (): Promise<CatalogVoice[] | null> => {
  const url = process.env['KALPONIK_TTS_CATALOG_URL'];
  if (!url) return null;
  if (cached && Date.now() - cached.fetchedAt < CATALOG_TTL_MS) return cached.voices;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`catalog fetch failed: ${res.status}`);
    const data = (await res.json()) as { voices?: unknown };
    const voices = Array.isArray(data.voices) ? data.voices.filter(isCatalogVoice) : [];
    cached = { voices, fetchedAt: Date.now() };
    return voices;
  } catch (error) {
    console.warn('Kalponik Voice catalog unavailable:', error);
    // A failed refresh keeps serving the last good catalog.
    return cached?.voices ?? null;
  }
};

export const isVoiceOffered = (voice: CatalogVoice): boolean => OFFERED_ENGINES.has(voice.engine);

// The catalog's gender, else the one a Kokoro voice id spells (`kokoro:bm_george`:
// British, male); anything else states none.
const voiceGender = ({ id, gender }: CatalogVoice): OfferedVoice['gender'] => {
  if (gender === 'female' || gender === 'male') return gender;
  const kokoro = id.match(/^kokoro:[a-z]([fm])_/)?.[1];
  return kokoro ? (kokoro === 'f' ? 'female' : 'male') : undefined;
};

// One row per (voice, language): multilingual voices appear under each
// language they are listed for, as the per-language voice picker expects.
const toOfferedVoices = (voices: CatalogVoice[]): OfferedVoice[] =>
  voices.flatMap((voice) => {
    const gender = voiceGender(voice);
    return voice.langs.map((lang) => ({
      id: voice.id,
      name: voice.name,
      lang,
      ...(gender && { gender }),
    }));
  });

// Every offered voice, the same for every reader.
export const offeredVoices = (catalog: CatalogVoice[]): OfferedVoice[] =>
  toOfferedVoices(catalog.filter(isVoiceOffered));

export const findVoice = (catalog: CatalogVoice[], id: string): CatalogVoice | undefined =>
  catalog.find((voice) => voice.id === id);
