import type { BatchResponse } from '../../shared/types';
import { mapWithConcurrency } from './google-drive';
import { HttpError, json } from './http';

/**
 * Per request cap. Each file can cost two Drive calls, and Workers on the free plan allow 50
 * subrequests per request, so the client sends large selections in chunks.
 */
export const MAX_BATCH_IDS = 20;
/** Deleting can also cost a folder listing and a second write (the JSON sidecar) per file. */
export const MAX_TRASH_IDS = 10;

export type BatchResult = BatchResponse['results'][number];

/** A per-file failure, reported in the batch response instead of failing the whole batch. */
export function batchFailure(id: string, err: unknown): BatchResult {
  if (err instanceof HttpError) return { id, ok: false, error: { code: err.code, message: err.message } };
  console.error('Batch operation failed', id, err);
  return { id, ok: false, error: { code: 'internal_error', message: 'Unexpected server error.' } };
}

/** Applies `fn` to each ID and reports success/failure per file instead of failing the batch. */
export async function runBatch(ids: string[], fn: (id: string) => Promise<void>): Promise<Response> {
  const results = await mapWithConcurrency(ids, 4, async (id): Promise<BatchResult> => {
    try {
      await fn(id);
      return { id, ok: true };
    } catch (err) {
      return batchFailure(id, err);
    }
  });
  const body: BatchResponse = { results };
  return json(body);
}
