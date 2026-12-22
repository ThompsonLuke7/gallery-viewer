import type { MediaTypeFilter, SortKey } from '../../../shared/types';
import type { Env } from '../../lib/env';
import { listMedia } from '../../lib/google-drive';
import { HttpError, clampInt, isValidDriveId, json } from '../../lib/http';
import { readSettings } from '../../lib/settings';

const SORTS: readonly SortKey[] = ['newest', 'oldest', 'name'];
const TYPES: readonly MediaTypeFilter[] = ['all', 'image', 'video'];

/**
 * GET /api/images
 *   folder     Drive folder ID (default: whole library)
 *   recursive  include subfolders of `folder` (default 1)
 *   sort       newest | oldest | name (default newest)
 *   type       all | image | video (default all)
 *   q          case-insensitive filename search (all words must match)
 *   starred    1 = only starred files
 * Excluded folders (synced settings) are left out of aggregate views automatically.
 *   pageSize   1-500 (default 60)
 *   cursor     nextCursor from the previous page
 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const params = new URL(request.url).searchParams;

  const folderId = params.get('folder')?.trim() || null;
  if (folderId && !isValidDriveId(folderId)) {
    throw new HttpError(400, 'invalid_folder', 'Invalid folder ID.');
  }

  const sort = (params.get('sort') ?? 'newest') as SortKey;
  if (!SORTS.includes(sort)) throw new HttpError(400, 'invalid_sort', `sort must be one of: ${SORTS.join(', ')}.`);

  const type = (params.get('type') ?? 'all') as MediaTypeFilter;
  if (!TYPES.includes(type)) throw new HttpError(400, 'invalid_type', `type must be one of: ${TYPES.join(', ')}.`);

  const cursor = params.get('cursor') || null;
  if (cursor && cursor.length > 4096) {
    throw new HttpError(400, 'invalid_cursor', 'The pagination cursor is no longer valid. Reload the list.');
  }

  const settings = await readSettings(env);
  const result = await listMedia(env, {
    folderId,
    recursive: !['0', 'false', 'no'].includes((params.get('recursive') ?? '1').toLowerCase()),
    sort,
    type,
    starred: ['1', 'true'].includes((params.get('starred') ?? '').toLowerCase()),
    excludedFolderIds: settings.excludedFolderIds,
    search: (params.get('q') ?? '').trim().slice(0, 200),
    pageSize: clampInt(params.get('pageSize'), 1, 500, 60),
    cursor,
  });
  return json(result);
};
