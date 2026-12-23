import type { Env } from '../../lib/env';
import { scanGenerationMetadata } from '../../lib/generation-index';
import { HttpError, isValidDriveId, json, readJsonBody } from '../../lib/http';

/**
 * POST /api/generation/scan  { folder?: string | null, recursive?: boolean }
 * Reads a batch of not-yet-indexed JSON sidecars (the given view's first) so the model / LoRA
 * filters know about them. Call again while `remaining` > 0.
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const body = await readJsonBody(request);
  const folderId = body.folder ?? null;
  if (folderId !== null && !isValidDriveId(folderId)) {
    throw new HttpError(400, 'invalid_folder', 'Invalid folder ID.');
  }
  const recursive = body.recursive === undefined ? true : body.recursive === true;
  return json(await scanGenerationMetadata(env, { folderId, recursive }));
};
