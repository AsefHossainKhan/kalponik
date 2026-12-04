// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTranslationQuota, getTranslationQuotaData } from '@/utils/access';
import { DEFAULT_DAILY_TRANSLATION_QUOTA } from '@/services/constants';
import { saveDailyUsage } from '@/services/translators/dailyUsage';

afterEach(() => {
  vi.unstubAllEnvs();
  localStorage.clear();
});

describe('getTranslationQuota', () => {
  it('gives every account the default daily quota', () => {
    vi.stubEnv('TRANSLATION_FIXED_QUOTA', '');
    expect(getTranslationQuota()).toBe(DEFAULT_DAILY_TRANSLATION_QUOTA);
  });

  it('uses TRANSLATION_FIXED_QUOTA when the operator sets one', () => {
    vi.stubEnv('TRANSLATION_FIXED_QUOTA', '50000');
    expect(getTranslationQuota()).toBe(50000);
  });
});

describe('getTranslationQuotaData', () => {
  it("reports today's use on this device against the daily quota", () => {
    vi.stubEnv('TRANSLATION_FIXED_QUOTA', '');
    expect(getTranslationQuotaData()).toEqual({
      usage: 0,
      quota: DEFAULT_DAILY_TRANSLATION_QUOTA,
    });
    saveDailyUsage(321);
    expect(getTranslationQuotaData().usage).toBe(321);
  });
});
