import type { Env } from '../../lib/env';
import { getMediaFile, streamDriveFile } from '../../lib/google-drive';
import { getRouteParam } from '../../lib/http';

/** GET /api/images/:id: streams the original image. `?download=1` forces a download. */
const handler: PagesFunction<Env, 'id'> = async ({ request, env, params }) => {
  const { file } = await getMediaFile(env, getRouteParam(params, 'id'), 'image');
  return streamDriveFile(env, request, file, {
    download: new URL(request.url).searchParams.has('download'),
    cacheControl: 'private, max-age=3600',
    allowRange: true,
    useEtag: true,
  });
};

export const onRequestGet = handler;
export const onRequestHead = handler;
