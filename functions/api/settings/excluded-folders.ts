import type { SettingsResponse } from '../../../shared/types';
import type { Env } from '../../lib/env';
import { canDeleteFiles, getFolderTree } from '../../lib/google-drive';
import { HttpError, isValidDriveId, json, readJsonBody } from '../../lib/http';
import { setFolderExcluded, settingsAvailable } from '../../lib/settings';

/**
 * POST /api/settings/excluded-folders  { folderId: string, excluded: boolean }
 * Excluded folders (and their subfolders) are left out of All media, Starred and parent-folder
 * views. The folder itself can still be opened directly.
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const body = await readJsonBody(request);
  const { folderId, excluded } = body;
  if (!isValidDriveId(folderId)) throw new HttpError(400, 'invalid_folder', 'Invalid folder ID.');
  if (typeof excluded !== 'boolean') throw new HttpError(400, 'invalid_excluded', '"excluded" must be a boolean.');

  const tree = await getFolderTree(env);
  if (folderId === tree.rootId) throw new HttpError(400, 'cannot_exclude_root', 'The gallery root cannot be excluded.');
  if (excluded && !tree.byId.has(folderId)) throw new HttpError(404, 'folder_not_found', 'Folder not found.');

  const settings = await setFolderExcluded(env, folderId, excluded);
  const response: SettingsResponse = {
    excludedFolderIds: settings.excludedFolderIds,
    settingsAvailable: settingsAvailable(env),
    canDelete: canDeleteFiles(env),
  };
  return json(response);
};
