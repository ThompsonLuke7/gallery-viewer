import type {
  ApiErrorBody,
  BatchResponse,
  FoldersResponse,
  GenerationResponse,
  GenerationScanResponse,
  ImagesResponse,
  MediaItem,
  MediaQuery,
  SettingsResponse,
  SummaryResponse,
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

/** Must stay at or below MAX_BATCH_IDS and MAX_TRASH_IDS on the server. */
const BATCH_CHUNK = 10;

export interface BatchOutcome {
  succeeded: string[];
  failed: Array<{ id: string; message: string }>;
  /** Delete only: JSON sidecars trashed along with the files. */
  sidecars: string[];
}

/** Sends a per-file operation in chunks, reporting progress; never throws for per-file failures. */
async function runChunked(
  path: string,
  ids: string[],
  extra: Record<string, unknown>,
  onProgress?: (done: number, total: number, outcome: BatchOutcome) => void,
): Promise<BatchOutcome> {
  const outcome: BatchOutcome = { succeeded: [], failed: [], sidecars: [] };
  // One chunk at a time: deleting decides whether a shared JSON file is still needed from what
  // the earlier chunks left behind.
  for (let i = 0; i < ids.length; i += BATCH_CHUNK) {
    const chunk = ids.slice(i, i + BATCH_CHUNK);
    try {
      const res = await requestJson<BatchResponse>(path, { body: { ...extra, ids: chunk } });
      for (const result of res.results) {
        if (result.ok) outcome.succeeded.push(result.id);
        else outcome.failed.push({ id: result.id, message: result.error?.message ?? 'Failed.' });
        if (result.sidecars) outcome.sidecars.push(...result.sidecars);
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

/** Takes files (and JSON sidecars) the gallery trashed back out of the trash. */
export function restoreFiles(ids: string[]): Promise<BatchOutcome> {
  return runChunked('/api/files/restore', ids, {});
}

/** Filter parameters shared by /api/images and /api/summary. */
function viewParams(query: Omit<MediaQuery, 'sort'>): URLSearchParams {
  const params = new URLSearchParams({ type: query.type });
  if (query.folderId) {
    params.set('folder', query.folderId);
    params.set('recursive', query.recursive ? '1' : '0');
  }
  if (query.search) params.set('q', query.search);
  if (query.starredOnly) params.set('starred', '1');
  if (query.model) params.set('model', query.model);
  if (query.lora) params.set('lora', query.lora);
  return params;
}

export function fetchImages(
  query: MediaQuery & { pageSize: number; cursor?: string | null },
  signal?: AbortSignal,
): Promise<ImagesResponse> {
  const params = viewParams(query);
  params.set('sort', query.sort);
  params.set('pageSize', String(query.pageSize));
  if (query.cursor) params.set('cursor', query.cursor);
  return getJson<ImagesResponse>(`/api/images?${params}`, signal);
}

export function fetchSummary(query: Omit<MediaQuery, 'sort'>, signal?: AbortSignal): Promise<SummaryResponse> {
  return getJson<SummaryResponse>(`/api/summary?${viewParams(query)}`, signal);
}

/** Reads a batch of unread JSON sidecars on the server (the given folder's first). */
export function scanGenerationMetadata(folderId: string | null, recursive: boolean): Promise<GenerationScanResponse> {
  return requestJson<GenerationScanResponse>('/api/generation/scan', { body: { folder: folderId, recursive } });
}

const GENERATION_CACHE_MAX = 200;
const generationCache = new Map<string, Promise<GenerationResponse>>();

/**
 * Generation settings from a file's JSON sidecar. Cached per file version, so flipping back and
 * forth in the viewer (and the prefetch of the next file) costs one request each.
 */
export function fetchGeneration(item: MediaItem): Promise<GenerationResponse> {
  const key = `${item.id}|${item.modifiedTime ?? ''}`;
  const cached = generationCache.get(key);
  if (cached) {
    generationCache.delete(key);
    generationCache.set(key, cached);
    return cached;
  }
  const request = getJson<GenerationResponse>(`/api/generation/${encodeURIComponent(item.id)}`);
  generationCache.set(key, request);
  request.catch(() => generationCache.delete(key));
  if (generationCache.size > GENERATION_CACHE_MAX) {
    const oldest = generationCache.keys().next().value;
    if (oldest !== undefined) generationCache.delete(oldest);
  }
  return request;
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
