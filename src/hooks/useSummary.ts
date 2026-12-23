import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fetchSummary, isAbortError, scanGenerationMetadata } from '../lib/api';
import type { MediaQuery, SummaryResponse } from '../types';

export type SummaryQuery = Omit<MediaQuery, 'sort'>;

/** Safety net: stop a background scan after this many batches (it resumes on the next refresh). */
const MAX_SCAN_ROUNDS = 80;
/** Refresh counts and filter options every few batches so they fill in while the scan runs. */
const SUMMARY_EVERY_ROUNDS = 4;
/**
 * After a scan ends, don't start another one by itself for a while: the server's copy of the
 * index can lag a few seconds, and a file that fails to download shouldn't cause a request loop.
 */
const SCAN_COOLDOWN_MS = 20_000;

export function summaryKey(query: SummaryQuery): string {
  return JSON.stringify([
    query.folderId,
    query.recursive,
    query.type,
    query.search,
    query.starredOnly,
    query.model,
    query.lora,
  ]);
}

/**
 * Totals and model / LoRA options for the current view. When the server reports JSON sidecars
 * it hasn't read yet, reads them in the background (batch by batch) and calls `onIndexed`
 * afterwards so a model / LoRA-filtered list can pick up the newly matched files.
 */
export function useSummary(query: SummaryQuery, onIndexed: () => void) {
  const key = summaryKey(query);
  const [state, setState] = useState<{ key: string | null; data: SummaryResponse | null }>({ key: null, data: null });
  /** Unread sidecars left while a scan runs, else null. */
  const [scanRemaining, setScanRemaining] = useState<number | null>(null);
  const [nonce, setNonce] = useState(0);
  const latest = useRef({ query, onIndexed });
  const scanning = useRef(false);
  const cooldownUntil = useRef(0);
  const mounted = useRef(true);

  useLayoutEffect(() => {
    latest.current = { query, onIndexed };
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  const scan = useCallback(async () => {
    if (scanning.current) return;
    scanning.current = true;
    try {
      for (let round = 1; round <= MAX_SCAN_ROUNDS && mounted.current; round++) {
        const { folderId, recursive } = latest.current.query;
        const res = await scanGenerationMetadata(folderId, recursive);
        if (!mounted.current) return;
        setScanRemaining(res.remaining);
        // No progress means something keeps failing; the next refresh tries again.
        if (res.remaining === 0 || res.indexed === 0) break;
        if (round % SUMMARY_EVERY_ROUNDS === 0) refresh();
      }
    } catch {
      // Silent: counts still work, and the next refresh retries.
    } finally {
      scanning.current = false;
      cooldownUntil.current = Date.now() + SCAN_COOLDOWN_MS;
      if (mounted.current) {
        setScanRemaining(null);
        refresh();
        latest.current.onIndexed();
      }
    }
  }, [refresh]);

  useEffect(() => {
    const controller = new AbortController();
    fetchSummary(latest.current.query, controller.signal)
      .then((data) => {
        setState({ key, data });
        if (data.pendingMetadata > 0 && Date.now() >= cooldownUntil.current) void scan();
      })
      .catch((err: unknown) => {
        // Silent: the header just shows the loaded count, and the next refresh retries.
        if (!isAbortError(err)) setState((prev) => (prev.key === key ? prev : { key: null, data: prev.data }));
      });
    return () => controller.abort();
  }, [key, nonce, scan]);

  return {
    /** Data for the current query, or null while it loads. */
    current: state.key === key ? state.data : null,
    /** Last data received (possibly for a previous query), for lists that shouldn't flicker. */
    last: state.data,
    scanRemaining,
    refresh,
  };
}
