// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTTSQuota } from '@/utils/access';
import { DEFAULT_DAILY_TTS_QUOTA } from '@/services/constants';

describe('getTTSQuota', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('defaults to no daily Kalponik Voice characters, leaving full voices off', () => {
    vi.stubEnv('TTS_FIXED_QUOTA', '');
    expect(getTTSQuota()).toBe(DEFAULT_DAILY_TTS_QUOTA);
    expect(getTTSQuota()).toBe(0);
  });

  it('honors the TTS_FIXED_QUOTA env override, the same for every account', () => {
    vi.stubEnv('TTS_FIXED_QUOTA', '12345');
    expect(getTTSQuota()).toBe(12345);
  });
});
