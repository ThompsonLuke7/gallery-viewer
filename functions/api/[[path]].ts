import type { Env } from '../lib/env';
import { HttpError } from '../lib/http';

// Unknown /api/* routes return a JSON 404 instead of falling through to the SPA's index.html.
export const onRequest: PagesFunction<Env> = () => {
  throw new HttpError(404, 'not_found', 'Unknown API route.');
};
