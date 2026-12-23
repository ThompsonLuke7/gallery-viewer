import type { GenerationResponse } from '../../../shared/types';
import type { Env } from '../../lib/env';
import { isSharedSidecar, parseGeneration, sidecarCandidates } from '../../lib/generation';
import { downloadJsonFile, folderOf, getFolderTree, getMediaFile, listFolderJson } from '../../lib/google-drive';
import { getRouteParam, json } from '../../lib/http';

/** At most this many candidate JSON files are downloaded per request. */
const MAX_CANDIDATES = 3;

/**
 * GET /api/generation/:id: the generation settings (model, LoRAs, prompt, parameters) from the
 * JSON sidecar of an image or video, or `generation: null` when it has none.
 */
export const onRequestGet: PagesFunction<Env, 'id'> = async ({ env, params }) => {
  const { file } = await getMediaFile(env, getRouteParam(params, 'id'), 'any');
  const tree = await getFolderTree(env);
  const folderId = folderOf(file, tree.byId);
  const none: GenerationResponse = { generation: null, source: null, raw: null };
  if (!folderId) return json(none);

  const candidates = sidecarCandidates(file.name, await listFolderJson(env, folderId));
  for (const candidate of candidates.slice(0, MAX_CANDIDATES)) {
    const raw = await downloadJsonFile(env, candidate);
    const generation = parseGeneration(raw);
    if (!generation) continue;
    const body: GenerationResponse = {
      generation,
      source: { name: candidate.name, shared: isSharedSidecar(candidate) },
      raw,
    };
    return json(body);
  }
  return json(none);
};
