import type { BatchResponse } from '../../shared/types';
import { mapWithConcurrency } from './google-drive';
import { HttpError, json } from './http';

/**
 * Per request cap. Each file can cost two Drive calls, and Workers on the free plan allow 50
 * subrequests per request, so the client sends large selections in chunks.
 */
export const MAX_BATCH_IDS = 20;

/** Applies `fn` to each ID and reports success/failure per file instead of failing the batch. */
export async function runBatch(ids: string[], fn: (id: string) => Promise<void>): Promise<Response> {
  const results = await mapWithConcurrency(ids, 4, async (id): Promise<BatchResponse['results'][number]> => {
    try {
      await fn(id);
      return { id, ok: true };
    } catch (err) {
      if (err instanceof HttpError) return { id, ok: false, error: { code: err.code, message: err.message } };
      console.error('Batch operation failed', id, err);
      return { id, ok: false, error: { code: 'internal_error', message: 'Unexpected server error.' } };
    }
  });
  const body: BatchResponse = { results };
  return json(body);
}
