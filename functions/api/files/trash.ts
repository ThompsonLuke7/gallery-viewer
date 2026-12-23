import { MAX_TRASH_IDS } from '../../lib/batch';
import type { Env } from '../../lib/env';
import { canDeleteFiles } from '../../lib/google-drive';
import { HttpError, json, readIdList, readJsonBody } from '../../lib/http';
import { trashWithSidecars } from '../../lib/trash';

/**
 * POST /api/files/trash  { ids: string[] }
 * Moves pictures and videos to the owner's Google Drive trash (restorable for 30 days), with the
 * JSON sidecars nothing else uses. Each result lists the sidecars trashed with it.
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!canDeleteFiles(env)) {
    throw new HttpError(
      503,
      'delete_not_configured',
      'Deleting needs a one-time Google sign-in for the folder owner. See "Enable deleting" in the README.',
    );
  }
  const ids = readIdList((await readJsonBody(request)).ids, MAX_TRASH_IDS);
  return json(await trashWithSidecars(env, ids));
};
