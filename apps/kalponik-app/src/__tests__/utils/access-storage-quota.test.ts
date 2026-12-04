// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getStorageQuotaData } from '@/utils/access';
import { DEFAULT_STORAGE_QUOTA } from '@/services/constants';

// An unsigned JWT: getStorageQuotaData only decodes the payload.
const token = (payload: Record<string, unknown>) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none', typ: 'JWT' })}.${part(payload)}.`;
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getStorageQuotaData', () => {
  it('gives every account the default quota and reads usage from the token', () => {
    vi.stubEnv('STORAGE_FIXED_QUOTA', '');
    expect(getStorageQuotaData(token({ storage_usage_bytes: 1234 }))).toEqual({
      usage: 1234,
      quota: DEFAULT_STORAGE_QUOTA,
    });
  });

  it('treats a token without a usage claim as nothing used', () => {
    vi.stubEnv('STORAGE_FIXED_QUOTA', '');
    expect(getStorageQuotaData(token({})).usage).toBe(0);
  });

  it('uses STORAGE_FIXED_QUOTA when the operator sets one', () => {
    vi.stubEnv('STORAGE_FIXED_QUOTA', String(2 * 1024 ** 3));
    expect(getStorageQuotaData(token({ storage_usage_bytes: 5 })).quota).toBe(2 * 1024 ** 3);
  });

  it('ignores the token plan claim: there are no plans', () => {
    vi.stubEnv('STORAGE_FIXED_QUOTA', '');
    expect(
      getStorageQuotaData(token({ storage_usage_bytes: 0, plan: 'pro', storage_quota_bytes: 1 }))
        .quota,
    ).toBe(DEFAULT_STORAGE_QUOTA);
  });
});
