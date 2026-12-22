import { MAX_BATCH_IDS, runBatch } from '../../lib/batch';
import type { Env } from '../../lib/env';
import { setFileStarred } from '../../lib/google-drive';
import { HttpError, readIdList, readJsonBody } from '../../lib/http';

/** POST /api/files/star  { ids: string[], starred: boolean } */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const body = await readJsonBody(request);
  const ids = readIdList(body.ids, MAX_BATCH_IDS);
  if (typeof body.starred !== 'boolean') throw new HttpError(400, 'invalid_starred', '"starred" must be a boolean.');
  const starred = body.starred;
  return runBatch(ids, (id) => setFileStarred(env, id, starred));
};
