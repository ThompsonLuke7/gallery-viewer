import type { Env } from './env';
import { HttpError, isValidDriveId } from './http';

const SETTINGS_KEY = 'settings:v1';
const MAX_EXCLUDED = 2000;

export interface StoredSettings {
  excludedFolderIds: string[];
  updatedAt: string | null;
}

const EMPTY: StoredSettings = { excludedFolderIds: [], updatedAt: null };

export function settingsAvailable(env: Env): boolean {
  return Boolean(env.GALLERY_KV);
}

export async function readSettings(env: Env): Promise<StoredSettings> {
  if (!env.GALLERY_KV) return EMPTY;
  try {
    const stored = await env.GALLERY_KV.get<Partial<StoredSettings>>(SETTINGS_KEY, 'json');
    const ids = Array.isArray(stored?.excludedFolderIds) ? stored.excludedFolderIds.filter(isValidDriveId) : [];
    return { excludedFolderIds: ids, updatedAt: typeof stored?.updatedAt === 'string' ? stored.updatedAt : null };
  } catch (err) {
    console.error('Failed to read settings from KV', err);
    return EMPTY;
  }
}

/** Adds or removes one folder from the excluded list (read-modify-write; single user, so no locking). */
export async function setFolderExcluded(env: Env, folderId: string, excluded: boolean): Promise<StoredSettings> {
  if (!env.GALLERY_KV) {
    throw new HttpError(
      503,
      'settings_unavailable',
      'Settings storage is not configured. Bind a KV namespace as GALLERY_KV (see README).',
    );
  }
  const current = await readSettings(env);
  const ids = new Set(current.excludedFolderIds);
  if (excluded) ids.add(folderId);
  else ids.delete(folderId);
  if (ids.size > MAX_EXCLUDED) {
    throw new HttpError(400, 'too_many_exclusions', `At most ${MAX_EXCLUDED} folders can be excluded.`);
  }
  const next: StoredSettings = { excludedFolderIds: [...ids], updatedAt: new Date().toISOString() };
  await env.GALLERY_KV.put(SETTINGS_KEY, JSON.stringify(next));
  return next;
}
