// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';

// Enter the BufferedTTSClient <-> constants import cycle where the app does.
import '@/services/environment';
import { BufferedTTSClient } from '@/services/tts/BufferedTTSClient';
import { TTSUtils } from '@/services/tts/TTSUtils';
import type { SpeechProvider } from '@/services/tts/providers/types';

const provider: SpeechProvider = {
  id: 'locked-test',
  label: 'Locked',
  init: async () => true,
  getAllVoices: async () => [
    { id: 'off-1', name: 'Off', lang: 'en-US', disabled: true },
    { id: 'on-1', name: 'Zed', lang: 'en-US' },
  ],
  synthesize: async () => ({ audio: new ArrayBuffer(0), boundaries: [] }),
};

describe('BufferedTTSClient with disabled voices', () => {
  it('never picks a disabled voice, even a remembered one', async () => {
    const client = new BufferedTTSClient(provider);
    await client.init();
    expect(await client.getVoiceIdFromLang('en')).toBe('on-1');
    // Remembered while it could still play.
    TTSUtils.setPreferredVoice('locked-test', 'en', 'off-1');
    expect(await client.getVoiceIdFromLang('en')).toBe('on-1');
  });

  it('lists voices in the order the provider gives, when it has one', async () => {
    const client = new BufferedTTSClient({
      ...provider,
      compareVoices: (a, b) => b.name.localeCompare(a.name),
    });
    await client.init();
    expect((await client.getVoices('en'))[0]!.voices.map((v) => v.id)).toEqual(['on-1', 'off-1']);
  });
});
