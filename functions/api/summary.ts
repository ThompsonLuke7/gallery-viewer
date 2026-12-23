import type { Env } from '../lib/env';
import { summarizeView } from '../lib/generation-index';
import { json } from '../lib/http';
import { readSettings } from '../lib/settings';
import { readViewParams } from '../lib/view-params';

/**
 * GET /api/summary: totals for a view (before and after filters), the models / LoRAs found in
 * its JSON sidecars, and how many sidecars haven't been read yet. Takes the same filter
 * parameters as GET /api/images (folder, recursive, type, q, starred, model, lora).
 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const view = readViewParams(new URL(request.url).searchParams);
  const settings = await readSettings(env);
  return json(await summarizeView(env, { ...view, excludedFolderIds: settings.excludedFolderIds }));
};
