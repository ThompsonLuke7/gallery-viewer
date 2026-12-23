import type { SortKey } from '../../../shared/types';
import type { Env } from '../../lib/env';
import { loadGenerationFilter } from '../../lib/generation-index';
import { listMedia, resolveViewScope } from '../../lib/google-drive';
import { HttpError, clampInt, json } from '../../lib/http';
import { readSettings } from '../../lib/settings';
import { readViewParams } from '../../lib/view-params';

const SORTS: readonly SortKey[] = ['newest', 'oldest', 'name'];

/**
 * GET /api/images
 *   folder     Drive folder ID (default: whole library)
 *   recursive  include subfolders of `folder` (default 1)
 *   sort       newest | oldest | name (default newest)
 *   type       all | image | video (default all)
 *   q          case-insensitive filename search (all words must match)
 *   starred    1 = only starred files
 *   model      only files whose JSON sidecar names this model (preset)
 *   lora       only files whose JSON sidecar lists this LoRA
 * Excluded folders (synced settings) are left out of aggregate views automatically.
 *   pageSize   1-500 (default 60)
 *   cursor     nextCursor from the previous page
 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const params = new URL(request.url).searchParams;
  const view = readViewParams(params);

  const sort = (params.get('sort') ?? 'newest') as SortKey;
  if (!SORTS.includes(sort)) throw new HttpError(400, 'invalid_sort', `sort must be one of: ${SORTS.join(', ')}.`);

  const cursor = params.get('cursor') || null;
  if (cursor && cursor.length > 4096) {
    throw new HttpError(400, 'invalid_cursor', 'The pagination cursor is no longer valid. Reload the list.');
  }

  const settings = await readSettings(env);
  const generation =
    view.model !== null || view.lora !== null
      ? await loadGenerationFilter(
          env,
          await resolveViewScope(env, view.folderId, view.recursive, settings.excludedFolderIds),
          view.model,
          view.lora,
        )
      : null;

  const result = await listMedia(env, {
    folderId: view.folderId,
    recursive: view.recursive,
    sort,
    type: view.type,
    starred: view.starred,
    excludedFolderIds: settings.excludedFolderIds,
    search: view.search,
    generation,
    pageSize: clampInt(params.get('pageSize'), 1, 500, 60),
    cursor,
  });
  return json(result);
};
