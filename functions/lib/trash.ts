// Deleting pictures and videos together with their JSON sidecars.
//
// The studio saves a JSON file with every output, so deleting only the picture would leave that
// JSON behind. After the pictures are trashed, their folders are listed once and each deleted
// file's own JSON is trashed too, unless a file that stays still uses it (an upscale shares its
// source's sidecar; every file of a video job shares its metadata.json).

import type { BatchResponse } from '../../shared/types';
import { type BatchResult, batchFailure } from './batch';
import type { Env } from './env';
import { type FolderSnapshot, type JsonFileRef, orphanedSidecars } from './generation';
import { readGenerationIndex } from './generation-index';
import {
  type DriveFile,
  folderOf,
  getFolderTree,
  listFolderChildren,
  mapWithConcurrency,
  trashFile,
  trashJsonFile,
} from './google-drive';

/** Trashes `ids` and the JSON files they leave behind. Sidecar trouble never fails a file. */
export async function trashWithSidecars(env: Env, ids: string[]): Promise<BatchResponse> {
  const trashed: DriveFile[] = [];
  const results = await mapWithConcurrency(ids, 4, async (id): Promise<BatchResult> => {
    try {
      trashed.push(await trashFile(env, id));
      return { id, ok: true };
    } catch (err) {
      return batchFailure(id, err);
    }
  });
  if (trashed.length === 0) return { results };

  let orphans: Map<string, JsonFileRef>;
  try {
    orphans = await findOrphanedSidecars(env, trashed);
  } catch (err) {
    console.error('Could not look up JSON sidecars of deleted files', err);
    return { results };
  }

  const byMedia = new Map(results.map((result) => [result.id, result]));
  await mapWithConcurrency([...orphans], 4, async ([mediaId, json]) => {
    try {
      await trashJsonFile(env, json.id);
      const result = byMedia.get(mediaId);
      if (result) result.sidecars = [...(result.sidecars ?? []), json.id];
    } catch (err) {
      console.error('Could not trash a JSON sidecar', json.id, err);
    }
  });
  return { results };
}

/** For each trashed file, the JSON file that nothing left in its folder uses. */
async function findOrphanedSidecars(env: Env, trashed: DriveFile[]): Promise<Map<string, JsonFileRef>> {
  const tree = await getFolderTree(env);
  const deleted: Array<{ id: string; name: string; folderId: string }> = [];
  for (const file of trashed) {
    const folderId = folderOf(file, tree.byId);
    if (folderId) deleted.push({ id: file.id, name: file.name, folderId });
  }
  const folderIds = [...new Set(deleted.map((file) => file.folderId))];
  if (folderIds.length === 0) return new Map();

  const [children, entries] = await Promise.all([listFolderChildren(env, folderIds), readGenerationIndex(env)]);
  if (!children) {
    console.warn('Too many files in these folders to clean up JSON sidecars safely');
    return new Map();
  }
  // The listing may run before Drive's search reflects the trashing, so leave those out by ID.
  const trashedIds = new Set(trashed.map((file) => file.id));
  const folders = new Map<string, FolderSnapshot>();
  for (const [folderId, folder] of children) {
    folders.set(folderId, {
      json: folder.json,
      keptMedia: folder.media.filter((file) => !trashedIds.has(file.id)).map((file) => file.name),
    });
  }
  return orphanedSidecars(deleted, folders, entries);
}
