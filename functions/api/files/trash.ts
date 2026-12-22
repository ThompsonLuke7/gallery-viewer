import { MAX_BATCH_IDS, runBatch } from '../../lib/batch';
import type { Env } from '../../lib/env';
import { canDeleteFiles, trashFile } from '../../lib/google-drive';
import { HttpError, readIdList, readJsonBody } from '../../lib/http';

/**
 * POST /api/files/trash  { ids: string[] }
 * Moves files to the owner's Google Drive trash (restorable for 30 days).
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!canDeleteFiles(env)) {
    throw new HttpError(
      503,
      'delete_not_configured',
      'Deleting needs a one-time Google sign-in for the folder owner. See "Enable deleting" in the README.',
    );
  }
  const ids = readIdList((await readJsonBody(request)).ids, MAX_BATCH_IDS);
  return runBatch(ids, (id) => trashFile(env, id));
};
