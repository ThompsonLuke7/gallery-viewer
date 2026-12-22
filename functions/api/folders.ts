import type { FoldersResponse } from '../../shared/types';
import type { Env } from '../lib/env';
import { getFolderTree } from '../lib/google-drive';
import { json } from '../lib/http';

/** GET /api/folders: every folder under the configured root, root first. */
export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const tree = await getFolderTree(env);
  const body: FoldersResponse = {
    rootId: tree.rootId,
    folders: tree.list,
    generatedAt: new Date(tree.fetchedAt).toISOString(),
  };
  return json(body);
};
