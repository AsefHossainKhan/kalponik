import { jwtDecode } from 'jwt-decode';
import { supabase } from '@/utils/supabase';
import {
  DEFAULT_DAILY_TRANSLATION_QUOTA,
  DEFAULT_DAILY_TTS_QUOTA,
  DEFAULT_STORAGE_QUOTA,
} from '@/services/constants';
import { isWebAppPlatform } from '@/services/environment';
import { getDailyUsage } from '@/services/translators/dailyUsage';
import { getRuntimeConfig } from '@/services/runtimeConfig';

// Kalponik has no plans or purchases: every account gets every feature. What
// is left here are the operator's limits (storage, daily translation and
// Kalponik Voice characters), one value for everyone, set by environment.

interface Token {
  storage_usage_bytes: number;
  [key: string]: string | number | boolean;
}

/**
 * Whether this is a self-hosted deployment (every Kalponik build is). Read from
 * the runtime config in the browser, and straight from the environment on the
 * server where the window-injected config does not exist.
 */
export const isSelfHosted = (): boolean =>
  getRuntimeConfig()?.selfHosted === true ||
  // `??` would stop at an empty string, so an explicitly blank SELF_HOSTED
  // would mask NEXT_PUBLIC_SELF_HOSTED. `||` falls through on empty too.
  (process.env['SELF_HOSTED'] || process.env['NEXT_PUBLIC_SELF_HOSTED']) === 'true';

export const STORAGE_QUOTA_GRACE_BYTES = 10 * 1024 * 1024; // 10 MB grace

/** Cloud storage use and limit for the signed-in account. */
export const getStorageQuotaData = (token: string) => {
  const data = jwtDecode<Token>(token) || {};
  const usage = data['storage_usage_bytes'] || 0;
  const runtimeConfig = getRuntimeConfig();
  const fixedQuota =
    runtimeConfig?.storageFixedQuota ?? parseInt(process.env['STORAGE_FIXED_QUOTA'] ?? '0');
  const quota = fixedQuota || DEFAULT_STORAGE_QUOTA;

  return { usage, quota };
};

/** Daily characters each account may translate through the server's DeepL keys. */
export const getTranslationQuota = (): number => {
  const runtimeConfig = getRuntimeConfig();
  const fixedQuota =
    runtimeConfig?.translationFixedQuota ?? parseInt(process.env['TRANSLATION_FIXED_QUOTA'] ?? '0');
  return fixedQuota || DEFAULT_DAILY_TRANSLATION_QUOTA;
};

/**
 * Daily Kalponik Voice characters per account. Zero (the default) leaves the
 * full voices off; only the short previews stay open.
 */
export const getTTSQuota = (): number => {
  const fixedQuota = parseInt(process.env['TTS_FIXED_QUOTA'] ?? '0');
  return fixedQuota || DEFAULT_DAILY_TTS_QUOTA;
};

/** Today's translation use on this device and the daily limit. */
export const getTranslationQuotaData = () => ({
  usage: getDailyUsage() || 0,
  quota: getTranslationQuota(),
});

export const getAccessToken = async (): Promise<string | null> => {
  // In browser context there might be two instances of supabase one in the app route
  // and the other in the pages route, and they might have different sessions
  // making the access token invalid for API calls. In that case we should use localStorage.
  if (isWebAppPlatform()) {
    return localStorage.getItem('token') ?? null;
  }
  const { data } = await supabase.auth.getSession();
  return data?.session?.access_token ?? null;
};

export const getUserID = async (): Promise<string | null> => {
  if (isWebAppPlatform()) {
    const user = localStorage.getItem('user') ?? '{}';
    return JSON.parse(user).id ?? null;
  }
  const { data } = await supabase.auth.getSession();
  return data?.session?.user?.id ?? null;
};

export const validateUserAndToken = async (authHeader: string | null | undefined) => {
  if (!authHeader) return {};

  const token = authHeader.replace('Bearer ', '');
  // getClaims verifies asymmetric (ES256) tokens locally against the cached JWKS, so API
  // routes skip a GET /auth/v1/user round trip per request. HS256 tokens (legacy secret,
  // self-hosted) still fall back to getUser inside getClaims.
  try {
    const { data, error } = await supabase.auth.getClaims(token);
    const claims = data?.claims;
    // The anon and service-role keys are JWTs too.
    if (error || claims?.role !== 'authenticated' || !claims.sub) return {};
    return { user: { id: claims.sub, email: claims.email }, token };
  } catch {
    // getClaims throws, rather than returns, an error for expired tokens.
    return {};
  }
};
