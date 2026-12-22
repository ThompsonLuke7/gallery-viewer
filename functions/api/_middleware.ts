import { verifyAccess } from '../lib/access';
import type { Env } from '../lib/env';
import { HttpError, errorResponse } from '../lib/http';

/** Outermost: turns thrown errors (from the guard or any handler) into JSON responses. */
const handleErrors: PagesFunction<Env> = async (context) => {
  try {
    return await context.next();
  } catch (err) {
    return errorResponse(err);
  }
};

/**
 * Blocks cross-site request forgery on state-changing requests. Browsers always send Origin on
 * POST, so a mismatch (or a cross-site Sec-Fetch-Site) means another site triggered it.
 * Requests without Origin come from non-browser clients, which still need a valid Access JWT.
 */
function assertSameOrigin(request: Request): void {
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) {
    throw new HttpError(403, 'cross_origin', 'Cross-origin requests are not allowed.');
  }
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    throw new HttpError(403, 'cross_origin', 'Cross-site requests are not allowed.');
  }
}

/** Every /api route requires a verified Cloudflare Access identity. */
const requireAccess: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  if (request.method === 'POST') assertSameOrigin(request);
  else if (request.method !== 'GET' && request.method !== 'HEAD') {
    throw new HttpError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'GET, HEAD, POST' });
  }
  context.data.identity = await verifyAccess(request, env);
  return context.next();
};

export const onRequest: PagesFunction<Env>[] = [handleErrors, requireAccess];
