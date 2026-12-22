import { SignJWT, importPKCS8 } from 'jose';
import type {
  FolderInfo,
  ImagesResponse,
  MediaItem,
  MediaKind,
  MediaTypeFilter,
  SortKey,
} from '../../shared/types';
import type { Env } from './env';
import {
  HttpError,
  MEDIA_SECURITY_HEADERS,
  contentDisposition,
  etagMatches,
  isValidDriveId,
} from './http';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
/** Everything that only reads uses the read-only scope. */
const READ_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
/**
 * Starring needs a write scope. The service account is only a Viewer of the folder, so with this
 * scope it can still change nothing but its own per-user metadata (its stars).
 */
const SERVICE_WRITE_SCOPE = 'https://www.googleapis.com/auth/drive';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

/** Refresh the access token this long before Google says it expires. */
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const FOLDER_TREE_TTL_MS = 30 * 1000;
const FILE_CACHE_TTL_MS = 5 * 60 * 1000;
const FILE_CACHE_MAX = 5000;
const MAX_FOLDERS = 10_000;
/** Max folder IDs OR-ed together in one `'<id>' in parents` query. */
const PARENT_QUERY_LIMIT = 40;
/** Page size used when results are filtered server-side (search / large folder trees). */
const SCAN_PAGE_SIZE = 500;
/** Upper bound on Drive list calls a single filtered request may make. */
const MAX_SCAN_PAGES = 8;

const FILE_FIELDS = [
  'id',
  'name',
  'mimeType',
  'parents',
  'trashed',
  'size',
  'createdTime',
  'modifiedTime',
  'md5Checksum',
  'description',
  'webViewLink',
  'thumbnailLink',
  'hasThumbnail',
  'starred',
  'imageMediaMetadata(width,height,rotation,time,cameraMake,cameraModel)',
  'videoMediaMetadata(width,height,durationMillis)',
].join(',');

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  trashed?: boolean;
  size?: string;
  createdTime?: string;
  modifiedTime?: string;
  md5Checksum?: string;
  description?: string;
  webViewLink?: string;
  thumbnailLink?: string;
  hasThumbnail?: boolean;
  /** Starred by the requesting account (the service account): the gallery's own stars. */
  starred?: boolean;
  imageMediaMetadata?: {
    width?: number;
    height?: number;
    rotation?: number;
    time?: string;
    cameraMake?: string;
    cameraModel?: string;
  };
  videoMediaMetadata?: { width?: number; height?: number; durationMillis?: string };
}

interface DriveFileList {
  nextPageToken?: string;
  files?: DriveFile[];
}

interface GoogleErrorBody {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    errors?: Array<{ reason?: string; message?: string }>;
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Configuration                                                                                 */
/* -------------------------------------------------------------------------------------------- */

interface DriveConfig {
  clientEmail: string;
  privateKey: string;
  rootFolderId: string;
}

const PEM_HEADER = '-----BEGIN PRIVATE KEY-----';
const PEM_FOOTER = '-----END PRIVATE KEY-----';

/**
 * Rebuilds a canonical PKCS#8 PEM from whatever was pasted: tolerates surrounding quotes, a
 * trailing comma copied from the JSON file, literal "\n" escapes, CRLF, or lost line breaks.
 * Error messages describe the problem without echoing any key material.
 */
function normalizePrivateKey(raw: string): string {
  const value = raw.replace(/\\r/g, '').replace(/\\n/g, '\n').replace(/\r\n?/g, '\n');
  const start = value.indexOf(PEM_HEADER);
  const end = value.indexOf(PEM_FOOTER, start + PEM_HEADER.length);

  if (start === -1 || end === -1) {
    const hint = value.includes('BEGIN RSA PRIVATE KEY')
      ? 'It is a PKCS#1 ("BEGIN RSA PRIVATE KEY") key; use the "private_key" value from a Google service account JSON key.'
      : value.includes('BEGIN ENCRYPTED PRIVATE KEY')
        ? 'It is an encrypted key; use the unencrypted "private_key" value from the service account JSON key.'
        : `It must contain the full "${PEM_HEADER}" … "${PEM_FOOTER}" block from the service account JSON key.`;
    throw new HttpError(500, 'server_misconfigured', `GOOGLE_PRIVATE_KEY is not a valid private key. ${hint}`);
  }

  const body = value.slice(start + PEM_HEADER.length, end).replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
    throw new HttpError(
      500,
      'server_misconfigured',
      'GOOGLE_PRIVATE_KEY contains unexpected characters between its BEGIN and END lines. Copy the "private_key" value again from the service account JSON key.',
    );
  }
  const lines = body.match(/.{1,64}/g) ?? [];
  return `${PEM_HEADER}\n${lines.join('\n')}\n${PEM_FOOTER}\n`;
}

export function getDriveConfig(env: Env): DriveConfig {
  const clientEmail = env.GOOGLE_CLIENT_EMAIL?.trim() ?? '';
  const privateKey = env.GOOGLE_PRIVATE_KEY?.trim() ?? '';
  const rootFolderId = env.GOOGLE_DRIVE_FOLDER_ID?.trim() ?? '';

  const missing = [
    !clientEmail && 'GOOGLE_CLIENT_EMAIL',
    !privateKey && 'GOOGLE_PRIVATE_KEY',
    !rootFolderId && 'GOOGLE_DRIVE_FOLDER_ID',
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new HttpError(500, 'server_misconfigured', `Missing server configuration: ${missing.join(', ')}.`);
  }
  if (!isValidDriveId(rootFolderId)) {
    throw new HttpError(500, 'server_misconfigured', 'GOOGLE_DRIVE_FOLDER_ID is not a valid Google Drive folder ID.');
  }
  return { clientEmail, privateKey: normalizePrivateKey(privateKey), rootFolderId };
}

/* -------------------------------------------------------------------------------------------- */
/* Service account authentication                                                                */
/* -------------------------------------------------------------------------------------------- */

/**
 * Which credential a Drive call uses:
 *  - read:  service account, drive.readonly (listing, metadata, downloads)
 *  - star:  service account, drive scope (it is only a Viewer, so this can only change its stars)
 *  - owner: the folder owner's own Google account via OAuth refresh token (trash / restore,
 *           which Google only allows the owner to do)
 */
export type DriveAuth = 'read' | 'star' | 'owner';

interface CachedToken {
  cacheKey: string;
  accessToken: string;
  expiresAt: number;
}

// Module-level caches live for the lifetime of the Worker isolate. Only resolved values are
// cached (never in-flight promises), because Workers don't allow one request to await I/O
// started by another.
const tokenCache = new Map<DriveAuth, CachedToken>();
let signingKeyCache: { cacheKey: string; key: CryptoKey } | null = null;

async function getSigningKey(config: DriveConfig): Promise<CryptoKey> {
  const cacheKey = `${config.clientEmail}:${config.privateKey.length}`;
  if (signingKeyCache?.cacheKey === cacheKey) return signingKeyCache.key;
  try {
    const key = await importPKCS8(config.privateKey, 'RS256');
    signingKeyCache = { cacheKey, key };
    return key;
  } catch (err) {
    console.error('Failed to import GOOGLE_PRIVATE_KEY', err);
    throw new HttpError(
      500,
      'server_misconfigured',
      'GOOGLE_PRIVATE_KEY could not be imported: the key data looks incomplete or corrupted. Copy the "private_key" value again from the service account JSON key.',
    );
  }
}

type TokenResponse = {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
} | null;

function tokenFrom(body: TokenResponse): { accessToken: string; expiresAt: number } {
  const expiresInSeconds = Number(body?.expires_in) > 0 ? Number(body?.expires_in) : 3600;
  return { accessToken: body?.access_token ?? '', expiresAt: Date.now() + expiresInSeconds * 1000 };
}

async function requestServiceAccountToken(
  config: DriveConfig,
  scope: string,
): Promise<{ accessToken: string; expiresAt: number }> {
  const key = await getSigningKey(config);
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({ scope })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(config.clientEmail)
    .setAudience(TOKEN_URL)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(key);

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  const body = (await res.json().catch(() => null)) as TokenResponse;

  if (!res.ok || !body?.access_token) {
    console.error('Google token request failed', res.status, body?.error, body?.error_description);
    throw new HttpError(
      502,
      'google_auth_failed',
      'Could not authenticate with Google. Check GOOGLE_CLIENT_EMAIL and GOOGLE_PRIVATE_KEY.',
    );
  }
  return tokenFrom(body);
}

interface OwnerOAuthConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

function getOwnerOAuthConfig(env: Env): OwnerOAuthConfig | null {
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  const refreshToken = env.GOOGLE_OAUTH_REFRESH_TOKEN?.trim();
  return clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null;
}

/** True when the owner sign-in needed for deleting files is configured. */
export function canDeleteFiles(env: Env): boolean {
  return getOwnerOAuthConfig(env) !== null;
}

async function requestOwnerToken(config: OwnerOAuthConfig): Promise<{ accessToken: string; expiresAt: number }> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: config.refreshToken,
    }),
  });
  const body = (await res.json().catch(() => null)) as TokenResponse;
  if (!res.ok || !body?.access_token) {
    console.error('Google owner token refresh failed', res.status, body?.error, body?.error_description);
    throw new HttpError(
      502,
      'owner_auth_failed',
      body?.error === 'invalid_grant'
        ? 'The Google sign-in used for deleting has expired or was revoked. Run `npm run google:authorize` again and update GOOGLE_OAUTH_REFRESH_TOKEN.'
        : 'Could not sign in to Google for deleting. Check GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and GOOGLE_OAUTH_REFRESH_TOKEN.',
    );
  }
  return tokenFrom(body);
}

async function getAccessToken(env: Env, auth: DriveAuth, forceRefresh = false): Promise<string> {
  let cacheKey: string;
  let request: () => Promise<{ accessToken: string; expiresAt: number }>;

  if (auth === 'owner') {
    const config = getOwnerOAuthConfig(env);
    if (!config) {
      throw new HttpError(
        503,
        'delete_not_configured',
        'Deleting needs a one-time Google sign-in for the folder owner. See "Enable deleting" in the README.',
      );
    }
    cacheKey = `${config.clientId}:${config.refreshToken.slice(-12)}`;
    request = () => requestOwnerToken(config);
  } else {
    const config = getDriveConfig(env);
    cacheKey = config.clientEmail;
    request = () => requestServiceAccountToken(config, auth === 'star' ? SERVICE_WRITE_SCOPE : READ_SCOPE);
  }

  const cached = tokenCache.get(auth);
  if (
    !forceRefresh &&
    cached &&
    cached.cacheKey === cacheKey &&
    Date.now() < cached.expiresAt - TOKEN_REFRESH_MARGIN_MS
  ) {
    return cached.accessToken;
  }
  const fresh = await request();
  tokenCache.set(auth, { cacheKey, ...fresh });
  return fresh.accessToken;
}

/* -------------------------------------------------------------------------------------------- */
/* Drive HTTP helpers                                                                            */
/* -------------------------------------------------------------------------------------------- */

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Authenticated fetch against the Drive API. Retries once with a new token on 401 (expired or
 * revoked token), and once after a short delay on rate limiting / transient server errors.
 */
interface DriveRequest {
  method?: 'GET' | 'PATCH';
  headers?: Record<string, string>;
  /** JSON string; every write we make is idempotent, so retrying it is safe. */
  body?: string;
  auth?: DriveAuth;
}

async function driveFetch(env: Env, url: string, request: DriveRequest = {}): Promise<Response> {
  const auth = request.auth ?? 'read';
  let token = await getAccessToken(env, auth);
  let authRetried = false;
  let transientRetried = false;

  for (;;) {
    const res = await fetch(url, {
      method: request.method ?? 'GET',
      headers: { ...request.headers, Authorization: `Bearer ${token}` },
      body: request.body,
    });

    if (res.status === 401 && !authRetried) {
      authRetried = true;
      await res.body?.cancel();
      token = await getAccessToken(env, auth, true);
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && !transientRetried) {
      transientRetried = true;
      await res.body?.cancel();
      await sleep(300 + Math.random() * 400);
      continue;
    }
    if (res.status === 403) {
      // Drive reports per-user rate limits as 403; only those are worth retrying.
      const text = await res.text();
      if (!transientRetried && /rateLimitExceeded/i.test(text)) {
        transientRetried = true;
        await sleep(500 + Math.random() * 500);
        continue;
      }
      return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
    }
    return res;
  }
}

async function driveError(res: Response, context: string): Promise<HttpError> {
  let reason = '';
  let message = '';
  try {
    const body = (await res.json()) as GoogleErrorBody;
    reason = body.error?.errors?.[0]?.reason ?? body.error?.status ?? '';
    message = body.error?.message ?? '';
  } catch {
    // Non-JSON error body.
  }
  console.error(`Drive API error (${context}): ${res.status} ${reason} ${message}`.trim());

  if (res.status === 404) return new HttpError(404, 'not_found', 'File not found.');
  if (res.status === 429 || /rateLimit/i.test(reason)) {
    return new HttpError(503, 'rate_limited', 'Google Drive rate limit reached. Try again shortly.', {
      'Retry-After': '5',
    });
  }
  if (res.status === 403 && reason === 'insufficientFilePermissions') {
    return new HttpError(
      403,
      'insufficient_permissions',
      'Google Drive refused the change: this account does not have permission for this file (only its owner can delete it).',
    );
  }
  if (res.status === 403) {
    return new HttpError(403, 'drive_forbidden', 'The service account does not have access to this item.');
  }
  if (res.status === 401) {
    return new HttpError(502, 'google_auth_failed', 'Google rejected the service account credentials.');
  }
  if (res.status === 400 && /page ?token/i.test(message)) {
    return new HttpError(400, 'invalid_cursor', 'The pagination cursor is no longer valid. Reload the list.');
  }
  return new HttpError(502, 'drive_error', 'Google Drive request failed.');
}

type QueryParams = Record<string, string | number | boolean | undefined>;

async function driveJson<T>(env: Env, path: string, params: QueryParams, context: string): Promise<T> {
  const url = new URL(`${DRIVE_API}${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const res = await driveFetch(env, url.toString());
  if (!res.ok) throw await driveError(res, context);
  return (await res.json()) as T;
}

/* -------------------------------------------------------------------------------------------- */
/* Folder tree                                                                                   */
/* -------------------------------------------------------------------------------------------- */

export interface FolderTree {
  rootId: string;
  byId: Map<string, FolderInfo>;
  children: Map<string, string[]>;
  /** Root first, then depth-first in natural name order. */
  list: FolderInfo[];
  fetchedAt: number;
}

let folderTreeCache: FolderTree | null = null;

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function parentsClause(ids: string[]): string {
  // IDs are validated against /^[A-Za-z0-9_-]+$/, so they can't break out of the quotes.
  return `(${ids.map((id) => `'${id}' in parents`).join(' or ')})`;
}

async function buildFolderTree(env: Env, rootId: string): Promise<FolderTree> {
  let root: DriveFile;
  try {
    root = await driveJson<DriveFile>(
      env,
      `/files/${rootId}`,
      { fields: 'id,name,mimeType,trashed', supportsAllDrives: true },
      'get root folder',
    );
  } catch (err) {
    if (err instanceof HttpError && (err.status === 404 || err.status === 403)) {
      throw new HttpError(
        500,
        'root_folder_unavailable',
        'The configured Google Drive folder was not found. Check GOOGLE_DRIVE_FOLDER_ID and that the folder is shared with the service account.',
      );
    }
    throw err;
  }
  if (root.mimeType !== FOLDER_MIME || root.trashed) {
    throw new HttpError(500, 'server_misconfigured', 'GOOGLE_DRIVE_FOLDER_ID does not point to an active folder.');
  }

  const raw = new Map<string, { id: string; name: string; parentId: string | null }>();
  raw.set(rootId, { id: rootId, name: root.name, parentId: null });

  // Breadth-first discovery, querying many parents at once to keep the number of API calls low.
  let frontier = [rootId];
  while (frontier.length > 0 && raw.size < MAX_FOLDERS) {
    const next: string[] = [];
    for (const batch of chunk(frontier, PARENT_QUERY_LIMIT)) {
      const batchIds = new Set(batch);
      const q = `${parentsClause(batch)} and mimeType = '${FOLDER_MIME}' and trashed = false`;
      let pageToken: string | undefined;
      do {
        const page = await driveJson<DriveFileList>(
          env,
          '/files',
          {
            q,
            fields: 'nextPageToken,files(id,name,parents)',
            pageSize: 1000,
            pageToken,
            supportsAllDrives: true,
            includeItemsFromAllDrives: true,
          },
          'list folders',
        );
        for (const folder of page.files ?? []) {
          if (raw.has(folder.id)) continue; // already seen (multi-parent folders / cycles)
          const parentId = folder.parents?.find((p) => batchIds.has(p));
          if (!parentId) continue;
          raw.set(folder.id, { id: folder.id, name: folder.name, parentId });
          next.push(folder.id);
        }
        pageToken = page.nextPageToken;
      } while (pageToken && raw.size < MAX_FOLDERS);
    }
    frontier = next;
  }

  const children = new Map<string, string[]>();
  for (const folder of raw.values()) {
    if (!folder.parentId) continue;
    const siblings = children.get(folder.parentId);
    if (siblings) siblings.push(folder.id);
    else children.set(folder.parentId, [folder.id]);
  }
  for (const siblings of children.values()) {
    siblings.sort((a, b) => collator.compare(raw.get(a)?.name ?? '', raw.get(b)?.name ?? ''));
  }

  const byId = new Map<string, FolderInfo>();
  const list: FolderInfo[] = [];
  const stack: Array<{ id: string; path: string; depth: number }> = [{ id: rootId, path: root.name, depth: 0 }];
  while (stack.length > 0) {
    const { id, path, depth } = stack.pop()!;
    const folder = raw.get(id);
    if (!folder) continue;
    const info: FolderInfo = { id, name: folder.name, parentId: folder.parentId, path, depth };
    byId.set(id, info);
    list.push(info);
    const kids = children.get(id) ?? [];
    for (let i = kids.length - 1; i >= 0; i--) {
      const kid = raw.get(kids[i]);
      if (kid) stack.push({ id: kid.id, path: `${path}/${kid.name}`, depth: depth + 1 });
    }
  }

  return { rootId, byId, children, list, fetchedAt: Date.now() };
}

export async function getFolderTree(env: Env, maxAgeMs = FOLDER_TREE_TTL_MS): Promise<FolderTree> {
  const { rootFolderId } = getDriveConfig(env);
  const cached = folderTreeCache;
  if (cached && cached.rootId === rootFolderId && Date.now() - cached.fetchedAt < maxAgeMs) {
    return cached;
  }
  const tree = await buildFolderTree(env, rootFolderId);
  folderTreeCache = tree;
  return tree;
}

/**
 * Folders a view covers. `viewRootId` itself is always included, even if it is excluded (the
 * user navigated to it explicitly); excluded folders below it are skipped with their subtrees.
 */
function collectScope(tree: FolderTree, viewRootId: string, recursive: boolean, excluded: ReadonlySet<string>): string[] {
  if (!recursive) return [viewRootId];
  const out: string[] = [];
  const stack = [viewRootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id !== viewRootId && excluded.has(id)) continue;
    out.push(id);
    for (const child of tree.children.get(id) ?? []) stack.push(child);
  }
  return out;
}

/* -------------------------------------------------------------------------------------------- */
/* File metadata                                                                                 */
/* -------------------------------------------------------------------------------------------- */

// Metadata seen in list responses, so thumbnail/original requests that follow usually skip a
// metadata lookup. Map insertion order doubles as a simple LRU.
const fileCache = new Map<string, { file: DriveFile; cachedAt: number }>();

function rememberFile(file: DriveFile): void {
  fileCache.delete(file.id);
  fileCache.set(file.id, { file, cachedAt: Date.now() });
  if (fileCache.size > FILE_CACHE_MAX) {
    const oldest = fileCache.keys().next().value;
    if (oldest !== undefined) fileCache.delete(oldest);
  }
}

function mediaKindOf(mimeType: string): MediaKind | null {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  return null;
}

const notFound = () => new HttpError(404, 'not_found', 'File not found.');

async function assertInsideRoot(env: Env, file: DriveFile): Promise<void> {
  let tree = await getFolderTree(env);
  if (file.parents?.some((p) => tree.byId.has(p))) return;
  // The file may live in a folder created since the tree was cached.
  if (Date.now() - tree.fetchedAt > 5000) {
    tree = await getFolderTree(env, 0);
    if (file.parents?.some((p) => tree.byId.has(p))) return;
  }
  throw notFound();
}

/**
 * Loads a file's metadata and verifies that it is an untrashed image/video located somewhere
 * under the configured root folder. Anything else is reported as 404.
 */
export async function getMediaFile(
  env: Env,
  id: string,
  kind: MediaKind | 'any',
  options: { allowCached?: boolean; allowTrashed?: boolean } = {},
): Promise<{ file: DriveFile; fromCache: boolean }> {
  if (!isValidDriveId(id)) throw new HttpError(400, 'invalid_id', 'Invalid file ID.');

  let file: DriveFile;
  let fromCache = false;
  const cached = options.allowCached === false ? undefined : fileCache.get(id);
  if (cached && Date.now() - cached.cachedAt < FILE_CACHE_TTL_MS) {
    file = cached.file;
    fromCache = true;
  } else {
    file = await driveJson<DriveFile>(
      env,
      `/files/${id}`,
      { fields: FILE_FIELDS, supportsAllDrives: true },
      'get file',
    );
    rememberFile(file);
  }

  const fileKind = mediaKindOf(file.mimeType);
  if ((file.trashed && !options.allowTrashed) || !fileKind || (kind !== 'any' && fileKind !== kind)) {
    throw notFound();
  }
  await assertInsideRoot(env, file);
  return { file, fromCache };
}

function toMediaItem(file: DriveFile, tree: FolderTree): MediaItem {
  const image = file.imageMediaMetadata;
  const video = file.videoMediaMetadata;
  let width = image?.width ?? video?.width ?? null;
  let height = image?.height ?? video?.height ?? null;
  if (image?.rotation && image.rotation % 2 === 1 && width && height) [width, height] = [height, width];

  const folderId = file.parents?.find((p) => tree.byId.has(p)) ?? null;
  const camera = [image?.cameraMake, image?.cameraModel].filter(Boolean).join(' ');
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    kind: mediaKindOf(file.mimeType) ?? 'image',
    size: file.size ? Number(file.size) : null,
    createdTime: file.createdTime ?? null,
    modifiedTime: file.modifiedTime ?? null,
    width,
    height,
    durationMs: video?.durationMillis ? Number(video.durationMillis) : null,
    folderId,
    folderPath: folderId ? (tree.byId.get(folderId)?.path ?? null) : null,
    md5: file.md5Checksum ?? null,
    description: file.description ?? null,
    webViewLink: file.webViewLink ?? null,
    hasThumbnail: Boolean(file.thumbnailLink),
    starred: Boolean(file.starred),
    camera: camera || null,
    takenTime: image?.time ?? null,
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Listing                                                                                       */
/* -------------------------------------------------------------------------------------------- */

export interface ListMediaOptions {
  folderId: string | null;
  recursive: boolean;
  sort: SortKey;
  search: string;
  type: MediaTypeFilter;
  /** Only files the gallery has starred. */
  starred: boolean;
  /** Folders hidden from aggregate views (with their subfolders). */
  excludedFolderIds: readonly string[];
  pageSize: number;
  cursor: string | null;
}

/**
 * m: query mode ('p' = parents query, 'g' = global query filtered server-side)
 * t: Drive page token, s: matches to skip within that page, n: Drive page size.
 */
interface Cursor {
  v: 1;
  m: 'p' | 'g';
  t: string | null;
  s: number;
  n: number;
}

const ORDER_BY: Record<SortKey, string> = {
  newest: 'createdTime desc,name_natural',
  oldest: 'createdTime,name_natural',
  name: 'name_natural,createdTime desc',
};

const MIME_CLAUSE: Record<MediaTypeFilter, string> = {
  all: "(mimeType contains 'image/' or mimeType contains 'video/')",
  image: "mimeType contains 'image/'",
  video: "mimeType contains 'video/'",
};

function encodeCursor(cursor: Cursor): string {
  return btoa(JSON.stringify(cursor)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeCursor(value: string): Cursor {
  try {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/');
    const parsed = JSON.parse(atob(padded)) as Partial<Cursor>;
    if (
      parsed.v === 1 &&
      (parsed.m === 'p' || parsed.m === 'g') &&
      (parsed.t === null || typeof parsed.t === 'string') &&
      Number.isInteger(parsed.s) &&
      Number.isInteger(parsed.n)
    ) {
      return parsed as Cursor;
    }
  } catch {
    // fall through
  }
  throw new HttpError(400, 'invalid_cursor', 'The pagination cursor is no longer valid. Reload the list.');
}

function searchTerms(search: string): string[] {
  return search.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
}

export async function listMedia(env: Env, options: ListMediaOptions): Promise<ImagesResponse> {
  let tree = await getFolderTree(env);
  if (options.folderId && !tree.byId.has(options.folderId)) {
    tree = await getFolderTree(env, 0); // maybe a folder created since the last refresh
    if (!tree.byId.has(options.folderId)) {
      throw new HttpError(404, 'folder_not_found', 'Folder not found.');
    }
  }

  const excluded = new Set(options.excludedFolderIds);
  const scopeIds = options.folderId
    ? collectScope(tree, options.folderId, options.recursive, excluded)
    : collectScope(tree, tree.rootId, true, excluded);
  const scope = new Set(scopeIds);
  const terms = searchTerms(options.search);

  // Small scopes are expressed directly in the Drive query. Very large folder trees would make
  // the query too long, so those list everything the service account can see and filter here.
  const mode: Cursor['m'] = scopeIds.length <= PARENT_QUERY_LIMIT ? 'p' : 'g';
  const clauses = [MIME_CLAUSE[options.type], 'trashed = false'];
  if (mode === 'p') clauses.unshift(parentsClause(scopeIds));
  const q = clauses.join(' and ');

  // Drive can't do these filters itself: filename search because `name contains` only matches
  // word prefixes, and stars because `starred = true` only works when the query names exactly
  // one parent folder (OR-ed parents or no parents return nothing for folder-shared files). The
  // `starred` field in results is accurate, so starred views scan the listing and filter here.
  const filtered = mode === 'g' || terms.length > 0 || options.starred;

  const cursor: Cursor = options.cursor
    ? decodeCursor(options.cursor)
    : { v: 1, m: mode, t: null, s: 0, n: filtered ? SCAN_PAGE_SIZE : options.pageSize };
  if (cursor.m !== mode) {
    throw new HttpError(400, 'invalid_cursor', 'The folder structure changed. Reload the list.');
  }
  const drivePageSize = Math.min(1000, Math.max(1, cursor.n));

  const fetchPage = (pageToken: string | null) =>
    driveJson<DriveFileList>(
      env,
      '/files',
      {
        q,
        orderBy: ORDER_BY[options.sort],
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        pageSize: drivePageSize,
        pageToken: pageToken ?? undefined,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      },
      'list media',
    );

  const toItems = (files: DriveFile[]) =>
    files.map((file) => {
      rememberFile(file);
      return toMediaItem(file, tree);
    });

  if (!filtered) {
    const page = await fetchPage(cursor.t);
    return {
      items: toItems(page.files ?? []),
      nextCursor: page.nextPageToken
        ? encodeCursor({ v: 1, m: mode, t: page.nextPageToken, s: 0, n: drivePageSize })
        : null,
    };
  }

  // Filtered scan: walk Drive pages, keep matches, and remember how far into the current page
  // we got so the next request resumes exactly there.
  const matches = (file: DriveFile) => {
    if (mode === 'g' && !file.parents?.some((p) => scope.has(p))) return false;
    if (options.starred && !file.starred) return false;
    if (terms.length === 0) return true;
    const name = file.name.toLowerCase();
    return terms.every((term) => name.includes(term));
  };

  const collected: DriveFile[] = [];
  let token = cursor.t;
  let skip = cursor.s;
  for (let scanned = 0; scanned < MAX_SCAN_PAGES; scanned++) {
    const page = await fetchPage(token);
    const hits = (page.files ?? []).filter(matches).slice(skip);
    const needed = options.pageSize - collected.length;

    if (hits.length > needed) {
      collected.push(...hits.slice(0, needed));
      return {
        items: toItems(collected),
        nextCursor: encodeCursor({ v: 1, m: mode, t: token, s: skip + needed, n: drivePageSize }),
      };
    }
    collected.push(...hits);
    if (!page.nextPageToken) return { items: toItems(collected), nextCursor: null };

    token = page.nextPageToken;
    skip = 0;
    if (collected.length >= options.pageSize) break;
  }

  // Page filled exactly, or scan budget used up: the client continues from the next Drive page.
  return {
    items: toItems(collected),
    nextCursor: encodeCursor({ v: 1, m: mode, t: token, s: 0, n: drivePageSize }),
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Changes: star, trash, restore                                                                 */
/* -------------------------------------------------------------------------------------------- */

/** Runs `fn` over `items` with at most `limit` in flight (Workers cap concurrent subrequests). */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function patchFile(env: Env, id: string, body: Record<string, unknown>, auth: DriveAuth, fields: string): Promise<DriveFile> {
  const res = await driveFetch(
    env,
    `${DRIVE_API}/files/${id}?supportsAllDrives=true&fields=${encodeURIComponent(fields)}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), auth },
  );
  if (!res.ok) throw await driveError(res, 'update file');
  return (await res.json()) as DriveFile;
}

/** Stars or unstars a file for the gallery (the service account's own star). */
export async function setFileStarred(env: Env, id: string, starred: boolean): Promise<void> {
  // Validate scope first. Always write: cached metadata may hold a stale star state.
  await getMediaFile(env, id, 'any');
  const updated = await patchFile(env, id, { starred }, 'star', FILE_FIELDS);
  rememberFile(updated);
}

/** Moves a file to the owner's Google Drive trash (restorable there for 30 days). */
export async function trashFile(env: Env, id: string): Promise<void> {
  // Validate with the service account first: only files inside the gallery root may be touched.
  await getMediaFile(env, id, 'any');
  await patchFile(env, id, { trashed: true }, 'owner', 'id,trashed');
  fileCache.delete(id);
}

/** Restores a file the gallery trashed. */
export async function restoreFile(env: Env, id: string): Promise<void> {
  const { file } = await getMediaFile(env, id, 'any', { allowCached: false, allowTrashed: true });
  if (file.trashed) await patchFile(env, id, { trashed: false }, 'owner', 'id,trashed');
  fileCache.delete(id);
}

/* -------------------------------------------------------------------------------------------- */
/* Streaming                                                                                     */
/* -------------------------------------------------------------------------------------------- */

const SINGLE_RANGE_RE = /^bytes=(\d*)-(\d*)$/;

function parseRange(header: string | null): string | null {
  if (!header) return null;
  const match = SINGLE_RANGE_RE.exec(header.trim());
  if (!match || (match[1] === '' && match[2] === '')) return null;
  if (match[1] !== '' && match[2] !== '' && Number(match[2]) < Number(match[1])) return null;
  return `bytes=${match[1]}-${match[2]}`;
}

export interface StreamOptions {
  /** Send Content-Disposition: attachment. */
  download: boolean;
  cacheControl: string;
  /** Forward the client's Range header to Drive (videos / partial reads). */
  allowRange: boolean;
  /** Emit an ETag and honour If-None-Match. */
  useEtag: boolean;
  extraHeaders?: Record<string, string>;
}

/** Streams the original file from Drive without buffering it in the Worker. */
export async function streamDriveFile(
  env: Env,
  request: Request,
  file: DriveFile,
  options: StreamOptions,
): Promise<Response> {
  const headers = new Headers(MEDIA_SECURITY_HEADERS);
  headers.set('Content-Type', file.mimeType || 'application/octet-stream');
  headers.set('Cache-Control', options.cacheControl);
  headers.set('Content-Disposition', contentDisposition(options.download ? 'attachment' : 'inline', file.name));
  headers.set('Accept-Ranges', options.allowRange ? 'bytes' : 'none');
  for (const [key, value] of Object.entries(options.extraHeaders ?? {})) headers.set(key, value);

  const etag = options.useEtag && file.md5Checksum ? `"${file.md5Checksum}"` : null;
  if (etag) headers.set('ETag', etag);

  const range = options.allowRange ? parseRange(request.headers.get('Range')) : null;
  if (etag && !range && etagMatches(request, etag)) {
    return new Response(null, { status: 304, headers });
  }

  if (request.method === 'HEAD') {
    if (file.size) headers.set('Content-Length', file.size);
    return new Response(null, { status: 200, headers });
  }

  const upstream = await driveFetch(
    env,
    `${DRIVE_API}/files/${file.id}?alt=media&supportsAllDrives=true`,
    { headers: range ? { Range: range } : {} },
  );

  if (upstream.status === 416) {
    await upstream.body?.cancel();
    if (file.size) headers.set('Content-Range', `bytes */${file.size}`);
    return new Response(null, { status: 416, headers });
  }
  if (!upstream.ok) throw await driveError(upstream, 'download file');

  for (const name of ['Content-Length', 'Content-Range']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

/* -------------------------------------------------------------------------------------------- */
/* Thumbnails                                                                                    */
/* -------------------------------------------------------------------------------------------- */

const THUMBNAIL_HOST_RE = /(^|\.)(googleusercontent\.com|google\.com)$/i;
const THUMBNAIL_SIZE_RE = /=s\d+(-[\w-]+)?$/;

function sizedThumbnailUrl(link: string, size: number): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  // Only ever contact (and send credentials to) Google-owned hosts.
  if (url.protocol !== 'https:' || !THUMBNAIL_HOST_RE.test(url.hostname)) return null;
  const href = url.toString();
  return THUMBNAIL_SIZE_RE.test(href) ? href.replace(THUMBNAIL_SIZE_RE, `=s${size}`) : href;
}

/**
 * Fetches Drive's generated thumbnail at the requested size (longest edge, in pixels).
 * Returns null when Drive has no usable thumbnail (e.g. it is still being generated).
 */
export async function fetchDriveThumbnail(env: Env, file: DriveFile, size: number): Promise<Response | null> {
  if (!file.thumbnailLink) return null;
  const url = sizedThumbnailUrl(file.thumbnailLink, size);
  if (!url) return null;

  const token = await getAccessToken(env, 'read');
  // Private-file thumbnail links normally need the bearer token; some are pre-signed and work
  // without it. Never follow redirects while the token is attached.
  const attempts: RequestInit[] = [
    { headers: { Authorization: `Bearer ${token}` }, redirect: 'manual' },
    { redirect: 'follow' },
  ];
  for (const init of attempts) {
    try {
      const res = await fetch(url, init);
      if (res.ok && (res.headers.get('Content-Type') ?? '').startsWith('image/')) return res;
      await res.body?.cancel();
    } catch (err) {
      console.warn('Thumbnail fetch failed', err);
    }
  }
  return null;
}
