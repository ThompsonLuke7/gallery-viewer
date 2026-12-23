import { MAX_BATCH_IDS, runBatch } from '../../lib/batch';
import type { Env } from '../../lib/env';
import { canDeleteFiles, restoreFile } from '../../lib/google-drive';
import { HttpError, readIdList, readJsonBody } from '../../lib/http';

/**
 * POST /api/files/restore  { ids: string[] }: takes pictures, videos and JSON sidecars the gallery
 * trashed back out of the trash (Undo).
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!canDeleteFiles(env)) {
    throw new HttpError(503, 'delete_not_configured', 'Restoring needs the owner sign-in used for deleting.');
  }
  const ids = readIdList((await readJsonBody(request)).ids, MAX_BATCH_IDS);
  return runBatch(ids, (id) => restoreFile(env, id));
};
