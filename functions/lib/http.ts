export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Record<string, string>;

  constructor(status: number, code: string, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
};

/**
 * Applied to every media response. The sandboxing CSP keeps active content (for example
 * scripts inside an SVG) from running if a media URL is opened directly in a tab.
 */
export const MEDIA_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  ...BASE_SECURITY_HEADERS,
  'Content-Security-Policy':
    "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox",
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export function json(
  data: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(data), {
    status: init.status ?? 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      // API responses describe private data and must never be stored by shared caches.
      'Cache-Control': 'no-store',
      ...BASE_SECURITY_HEADERS,
      ...init.headers,
    },
  });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) {
    return json({ error: { code: err.code, message: err.message } }, { status: err.status, headers: err.headers });
  }
  console.error('Unhandled error', err);
  return json({ error: { code: 'internal_error', message: 'Unexpected server error.' } }, { status: 500 });
}

const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,200}$/;

/** Drive IDs are URL-safe base64-ish strings; anything else is rejected before it reaches a query. */
export function isValidDriveId(value: unknown): value is string {
  return typeof value === 'string' && DRIVE_ID_RE.test(value);
}

export function getRouteParam(params: Record<string, string | string[] | undefined>, name: string): string {
  const value = params[name];
  return Array.isArray(value) ? value.join('/') : (value ?? '');
}

export function clampInt(raw: string | null, min: number, max: number, fallback: number): number {
  if (raw === null || raw.trim() === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function contentDisposition(type: 'inline' | 'attachment', filename: string): string {
  const withoutControlChars = Array.from(filename)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code > 0x1f && code !== 0x7f;
    })
    .join('');
  const safe = withoutControlChars.trim() || 'download';
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(safe)}`;
}

const MAX_JSON_BODY_BYTES = 64 * 1024;

/** Parses a small JSON request body; rejects anything that isn't application/json. */
export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  if (!(request.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'unsupported_media_type', 'Expected a JSON request body.');
  }
  const text = await request.text();
  if (text.length > MAX_JSON_BODY_BYTES) throw new HttpError(413, 'body_too_large', 'Request body too large.');
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new HttpError(400, 'invalid_json', 'Request body must be a JSON object.');
}

/** Validates a list of Drive IDs from a request body. */
export function readIdList(value: unknown, max: number): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new HttpError(400, 'invalid_ids', '"ids" must be a non-empty array of file IDs.');
  }
  if (value.length > max) throw new HttpError(400, 'too_many_ids', `At most ${max} files per request.`);
  if (!value.every(isValidDriveId)) throw new HttpError(400, 'invalid_ids', '"ids" contains an invalid file ID.');
  return [...new Set(value)];
}

export function etagMatches(request: Request, etag: string): boolean {
  const header = request.headers.get('If-None-Match');
  if (!header) return false;
  if (header.trim() === '*') return true;
  const normalize = (tag: string) => tag.trim().replace(/^W\//, '');
  const target = normalize(etag);
  return header.split(',').some((tag) => normalize(tag) === target);
}
