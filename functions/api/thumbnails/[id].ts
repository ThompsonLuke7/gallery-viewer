import type { Env } from '../../lib/env';
import { fetchDriveThumbnail, getMediaFile, streamDriveFile } from '../../lib/google-drive';
import { HttpError, MEDIA_SECURITY_HEADERS, clampInt, etagMatches, getRouteParam } from '../../lib/http';

/**
 * GET /api/thumbnails/:id?size=512
 * Proxies Drive's thumbnail (size = longest edge, 64-2048). Drive thumbnail URLs are never
 * exposed to the browser. If Drive has no thumbnail yet (common for files uploaded seconds ago),
 * images fall back to the original file with a short cache lifetime.
 */
export const onRequestGet: PagesFunction<Env, 'id'> = async ({ request, env, params }) => {
  const id = getRouteParam(params, 'id');
  const size = clampInt(new URL(request.url).searchParams.get('size'), 64, 2048, 512);

  const lookup = await getMediaFile(env, id, 'any');
  let file = lookup.file;

  const etag = `"t${size}-${file.md5Checksum ?? file.modifiedTime ?? 'x'}"`;
  const cachedHeaders = { ...MEDIA_SECURITY_HEADERS, ETag: etag, 'Cache-Control': 'private, max-age=3600' };
  if (file.thumbnailLink && etagMatches(request, etag)) {
    return new Response(null, { status: 304, headers: cachedHeaders });
  }

  let thumbnail = await fetchDriveThumbnail(env, file, size);
  if (!thumbnail && lookup.fromCache) {
    // Thumbnail links are short-lived; retry once with fresh metadata.
    ({ file } = await getMediaFile(env, id, 'any', { allowCached: false }));
    thumbnail = await fetchDriveThumbnail(env, file, size);
  }

  if (thumbnail) {
    return new Response(thumbnail.body, {
      headers: {
        ...cachedHeaders,
        'Content-Type': thumbnail.headers.get('Content-Type') ?? 'image/jpeg',
      },
    });
  }

  if (file.mimeType.startsWith('image/')) {
    return streamDriveFile(env, request, file, {
      download: false,
      cacheControl: 'private, max-age=60',
      allowRange: false,
      useEtag: false,
      extraHeaders: { 'X-Thumbnail-Source': 'original' },
    });
  }

  throw new HttpError(404, 'thumbnail_unavailable', 'No thumbnail is available for this file yet.');
};
