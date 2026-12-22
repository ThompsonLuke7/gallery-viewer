import { createLocalJWKSet, jwtVerify, type JSONWebKeySet, type JWTPayload } from 'jose';
import type { Env } from './env';
import { HttpError } from './http';

export interface AccessIdentity {
  email: string | null;
  subject: string | null;
  /** True when the local-development bypass was used. */
  bypass: boolean;
}

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const JWKS_TTL_MS = 60 * 60 * 1000;
const JWKS_MIN_REFETCH_MS = 60 * 1000;

// Cloudflare Access signing keys, cached per isolate. Kept as plain data (not a shared
// promise) because Workers forbid awaiting I/O started by a different request.
let jwksCache: { issuer: string; keys: JSONWebKeySet; fetchedAt: number } | null = null;

function normalizeTeamDomain(value: string): string {
  let domain = value.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(domain)) domain = `https://${domain}`;
  return domain;
}

function parseList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1 || part.slice(0, eq).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

async function loadJwks(issuer: string, force: boolean): Promise<JSONWebKeySet> {
  const cached = jwksCache;
  if (cached && cached.issuer === issuer) {
    const age = Date.now() - cached.fetchedAt;
    if (!force && age < JWKS_TTL_MS) return cached.keys;
    // Don't let requests with unknown key IDs hammer the certs endpoint.
    if (force && age < JWKS_MIN_REFETCH_MS) return cached.keys;
  }

  let res: Response;
  try {
    res = await fetch(`${issuer}/cdn-cgi/access/certs`, { headers: { Accept: 'application/json' } });
  } catch (err) {
    console.error('Failed to fetch Cloudflare Access certs', err);
    throw new HttpError(503, 'access_unavailable', 'Could not reach Cloudflare Access to verify your session.');
  }
  const body = (await res.json().catch(() => null)) as { keys?: unknown } | null;
  if (!res.ok || !body || !Array.isArray(body.keys)) {
    console.error('Unexpected response from Cloudflare Access certs endpoint', res.status);
    throw new HttpError(503, 'access_unavailable', 'Could not load Cloudflare Access signing keys.');
  }
  const keys = { keys: body.keys } as JSONWebKeySet;
  jwksCache = { issuer, keys, fetchedAt: Date.now() };
  return keys;
}

async function verifyAccessJwt(token: string, issuer: string, audience: string[]): Promise<JWTPayload> {
  for (const force of [false, true]) {
    const keys = await loadJwks(issuer, force);
    try {
      const { payload } = await jwtVerify(token, createLocalJWKSet(keys), {
        issuer,
        audience,
        algorithms: ['RS256'],
      });
      return payload;
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      // Access rotates its signing keys; refetch once if the token's key ID is unknown.
      if (!force && code === 'ERR_JWKS_NO_MATCHING_KEY') continue;
      throw new HttpError(403, 'forbidden', 'Your Cloudflare Access session is invalid or has expired. Reload to sign in again.');
    }
  }
  throw new HttpError(403, 'forbidden', 'Your Cloudflare Access session could not be verified.');
}

/**
 * Requires a valid Cloudflare Access JWT (Cf-Access-Jwt-Assertion header, or the
 * CF_Authorization cookie). Fails closed: if Access isn't configured, every request is rejected.
 */
export async function verifyAccess(request: Request, env: Env): Promise<AccessIdentity> {
  const { hostname } = new URL(request.url);
  if (env.DEV_BYPASS_ACCESS === 'true' && LOCAL_HOSTNAMES.has(hostname)) {
    return { email: null, subject: null, bypass: true };
  }

  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const audience = (env.CF_ACCESS_AUD ?? '')
    .split(',')
    .map((aud) => aud.trim())
    .filter(Boolean);
  if (!teamDomain || audience.length === 0) {
    throw new HttpError(
      500,
      'access_not_configured',
      'Cloudflare Access is not configured on the server (set CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD).',
    );
  }

  const token = request.headers.get('Cf-Access-Jwt-Assertion') ?? readCookie(request, 'CF_Authorization');
  if (!token) {
    throw new HttpError(401, 'unauthenticated', 'Sign in through Cloudflare Access to view this gallery.');
  }

  const payload = await verifyAccessJwt(token, normalizeTeamDomain(teamDomain), audience);
  const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : null;

  const allowed = parseList(env.ALLOWED_EMAILS);
  if (allowed.length > 0 && (!email || !allowed.includes(email))) {
    throw new HttpError(403, 'forbidden', 'This account is not allowed to view the gallery.');
  }

  return { email, subject: payload.sub ?? null, bypass: false };
}
