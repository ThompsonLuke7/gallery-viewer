import type {
  ApiErrorBody,
  BatchResponse,
  FoldersResponse,
  ImagesResponse,
  MediaItem,
  MediaQuery,
  SettingsResponse,
} from '../types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  return new ApiError(0, 'unknown_error', err instanceof Error ? err.message : 'Something went wrong.');
}

export function isAuthError(err: ApiError | null | undefined): boolean {
  return !!err && (err.status === 401 || err.status === 403 || err.code === 'session_expired');
}

async function requestJson<T>(path: string, init: { signal?: AbortSignal; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    // redirect: 'manual' so an expired Cloudflare Access session (302 to the login page)
    // surfaces as a clear error instead of an opaque CORS failure.
    res = await fetch(path, {
      method: init.body === undefined ? 'GET' : 'POST',
      signal: init.signal,
      redirect: 'manual',
      cache: 'no-store',
      headers:
        init.body === undefined
          ? { Accept: 'application/json' }
          : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new ApiError(0, 'network_error', 'Network error. Check your connection.');
  }

  if (res.type === 'opaqueredirect' || res.status === 0) {
    throw new ApiError(401, 'session_expired', 'Your session has expired. Reload the page to sign in again.');
  }

  const isJson = (res.headers.get('Content-Type') ?? '').includes('application/json');
  if (!res.ok) {
    const body = isJson ? ((await res.json().catch(() => null)) as ApiErrorBody | null) : null;
    throw new ApiError(
      res.status,
      body?.error?.code ?? 'http_error',
      body?.error?.message ?? `Request failed (${res.status}).`,
    );
  }
  if (!isJson) {
    throw new ApiError(
      502,
      'bad_response',
      'The API returned an unexpected response. Is the Pages Functions server (wrangler) running?',
    );
  }
  return (await res.json()) as T;
}

const getJson = <T>(path: string, signal?: AbortSignal) => requestJson<T>(path, { signal });

export function fetchFolders(signal?: AbortSignal): Promise<FoldersResponse> {
  return getJson<FoldersResponse>('/api/folders', signal);
}

export function fetchSettings(signal?: AbortSignal): Promise<SettingsResponse> {
  return getJson<SettingsResponse>('/api/settings', signal);
}

export function saveFolderExcluded(folderId: string, excluded: boolean): Promise<SettingsResponse> {
  return requestJson<SettingsResponse>('/api/settings/excluded-folders', { body: { folderId, excluded } });
}

/** Must match MAX_BATCH_IDS on the server or stay below it. */
const BATCH_CHUNK = 10;

export interface BatchOutcome {
  succeeded: string[];
  failed: Array<{ id: string; message: string }>;
}

/** Sends a per-file operation in chunks, reporting progress; never throws for per-file failures. */
async function runChunked(
  path: string,
  ids: string[],
  extra: Record<string, unknown>,
  onProgress?: (done: number, total: number, outcome: BatchOutcome) => void,
): Promise<BatchOutcome> {
  const outcome: BatchOutcome = { succeeded: [], failed: [] };
  for (let i = 0; i < ids.length; i += BATCH_CHUNK) {
    const chunk = ids.slice(i, i + BATCH_CHUNK);
    try {
      const res = await requestJson<BatchResponse>(path, { body: { ...extra, ids: chunk } });
      for (const result of res.results) {
        if (result.ok) outcome.succeeded.push(result.id);
        else outcome.failed.push({ id: result.id, message: result.error?.message ?? 'Failed.' });
      }
    } catch (err) {
      const message = toApiError(err).message;
      for (const id of chunk) outcome.failed.push({ id, message });
    }
    onProgress?.(Math.min(i + BATCH_CHUNK, ids.length), ids.length, outcome);
  }
  return outcome;
}

export function starFiles(ids: string[], starred: boolean): Promise<BatchOutcome> {
  return runChunked('/api/files/star', ids, { starred });
}

export function trashFiles(
  ids: string[],
  onProgress?: (done: number, total: number, outcome: BatchOutcome) => void,
): Promise<BatchOutcome> {
  return runChunked('/api/files/trash', ids, {}, onProgress);
}

export function restoreFiles(ids: string[]): Promise<BatchOutcome> {
  return runChunked('/api/files/restore', ids, {});
}

export function fetchImages(
  query: MediaQuery & { pageSize: number; cursor?: string | null },
  signal?: AbortSignal,
): Promise<ImagesResponse> {
  const params = new URLSearchParams({
    sort: query.sort,
    type: query.type,
    pageSize: String(query.pageSize),
  });
  if (query.folderId) {
    params.set('folder', query.folderId);
    params.set('recursive', query.recursive ? '1' : '0');
  }
  if (query.search) params.set('q', query.search);
  if (query.starredOnly) params.set('starred', '1');
  if (query.cursor) params.set('cursor', query.cursor);
  return getJson<ImagesResponse>(`/api/images?${params}`, signal);
}

/** Thumbnail URL; `size` is the longest edge in px. The version suffix busts the browser cache when the file changes. */
export function thumbnailUrl(item: MediaItem, size: number): string {
  const version = `${item.modifiedTime ?? ''}${item.hasThumbnail ? '' : '~'}`;
  return `/api/thumbnails/${encodeURIComponent(item.id)}?size=${size}&v=${encodeURIComponent(version)}`;
}

export function originalUrl(item: MediaItem, download = false): string {
  const base = item.kind === 'video' ? '/api/videos' : '/api/images';
  return `${base}/${encodeURIComponent(item.id)}${download ? '?download=1' : ''}`;
}
