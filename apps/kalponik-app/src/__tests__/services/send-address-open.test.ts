// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { NextApiRequest, NextApiResponse } from 'next';

// Email-in (the personal Send to Kalponik address and its sender allowlist)
// is open to every signed-in account: Kalponik has no plans. A token with no
// plan claim, the only kind Kalponik's Supabase issues, gets past the checks.

// Hoisted mocks — installed before importing the route handler.

const validateUserMock = vi.fn();
vi.mock('@/utils/access', async () => {
  const actual = await vi.importActual<typeof import('@/utils/access')>('@/utils/access');
  return {
    ...actual,
    validateUserAndToken: (...args: unknown[]) => validateUserMock(...args),
  };
});

vi.mock('@/utils/cors', () => ({
  corsAllMethods: vi.fn(),
  runMiddleware: vi.fn(async () => undefined),
}));

// Supabase admin client: touched once the request gets past the checks.
const supabaseTouched = vi.fn();

// Permissive chain proxy: every property access returns a callable that
// returns the same proxy; awaiting or calling a terminal returns
// `{ data: null, error: null }`. Sufficient for verifying the gate
// passes without modelling the full PostgREST builder.
const chainProxy = (): unknown => {
  const empty = { data: null, error: null };
  const handler: ProxyHandler<{ then?: unknown }> = {
    get(_target, prop) {
      if (prop === 'then') return undefined;
      return (..._args: unknown[]) => {
        // Terminal methods return the empty result directly.
        if (prop === 'maybeSingle' || prop === 'single') return Promise.resolve(empty);
        return chainProxy();
      };
    },
  };
  return new Proxy({}, handler);
};

vi.mock('@/utils/supabase', () => ({
  createSupabaseAdminClient: () => {
    supabaseTouched();
    return { from: () => chainProxy() };
  },
}));

const { default: addressHandler } = await import('@/pages/api/send/address');
const { default: sendersHandler } = await import('@/pages/api/send/senders');

interface MockRes {
  status: ReturnType<typeof vi.fn>;
  json: ReturnType<typeof vi.fn>;
  _status: number;
  _body: Record<string, unknown> | undefined;
}

function makeRes(): MockRes {
  const res: MockRes = { status: vi.fn(), json: vi.fn(), _status: 0, _body: undefined };
  res.status.mockImplementation((code: number) => {
    res._status = code;
    return res as unknown as NextApiResponse;
  });
  res.json.mockImplementation((body: Record<string, unknown>) => {
    res._body = body;
    return res as unknown as NextApiResponse;
  });
  return res;
}

// A Supabase-shaped access token with no plan claim, as Kalponik issues.
const toBase64Url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const TOKEN = `${toBase64Url({ alg: 'HS256', typ: 'JWT' })}.${toBase64Url({
  sub: 'user-1',
  role: 'authenticated',
})}.signature`;

function makeReq(method: 'GET' | 'POST', body?: unknown): NextApiRequest {
  return {
    method,
    headers: { authorization: `Bearer ${TOKEN}` },
    body,
    query: {},
  } as unknown as NextApiRequest;
}

beforeEach(() => {
  validateUserMock.mockReset();
  // A build without the self-hosted flag, where email-in used to need a plan.
  vi.stubEnv('SELF_HOSTED', '');
  vi.stubEnv('NEXT_PUBLIC_SELF_HOSTED', '');
  supabaseTouched.mockReset();
  validateUserMock.mockResolvedValue({
    user: { id: 'user-1', email: 'u@example.com' },
    token: TOKEN,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('/api/send/address — open to every account', () => {
  test.each(['GET', 'POST'] as const)('lets a %s through', async (method) => {
    const res = makeRes();
    await addressHandler(makeReq(method, { slug: 'myname' }), res as unknown as NextApiResponse);
    expect(supabaseTouched).toHaveBeenCalled();
    expect(res._status).not.toBe(403);
  });

  test('still refuses a signed-out request', async () => {
    validateUserMock.mockResolvedValue({});
    const res = makeRes();
    await addressHandler(makeReq('GET'), res as unknown as NextApiResponse);
    expect(res._status).toBe(403);
    expect(supabaseTouched).not.toHaveBeenCalled();
  });
});

describe('/api/send/senders — open to every account', () => {
  test.each(['GET', 'POST'] as const)('lets a %s through', async (method) => {
    const res = makeRes();
    await sendersHandler(
      makeReq(method, { email: 'friend@example.com' }),
      res as unknown as NextApiResponse,
    );
    expect(supabaseTouched).toHaveBeenCalled();
    expect(res._status).not.toBe(403);
  });
});
