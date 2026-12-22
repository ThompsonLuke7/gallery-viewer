import { useCallback, useEffect, useState } from 'react';
import { ApiError, fetchFolders, isAbortError, toApiError } from '../lib/api';
import type { FoldersResponse } from '../types';

interface FoldersState {
  data: FoldersResponse | null;
  error: ApiError | null;
  loading: boolean;
}

function sameFolders(a: FoldersResponse | null, b: FoldersResponse): boolean {
  return !!a && a.rootId === b.rootId && JSON.stringify(a.folders) === JSON.stringify(b.folders);
}

export function useFolders() {
  const [state, setState] = useState<FoldersState>({ data: null, error: null, loading: true });

  const load = useCallback(
    (signal?: AbortSignal) =>
      fetchFolders(signal).then(
        (data) => {
          // Keep the previous object when nothing changed so the sidebar doesn't re-render.
          setState((prev) => ({ data: sameFolders(prev.data, data) ? prev.data : data, error: null, loading: false }));
        },
        (err: unknown) => {
          if (isAbortError(err)) return;
          setState((prev) => ({ ...prev, error: toApiError(err), loading: false }));
        },
      ),
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchFolders(controller.signal).then(
      (data) => setState({ data, error: null, loading: false }),
      (err: unknown) => {
        if (!isAbortError(err)) setState({ data: null, error: toApiError(err), loading: false });
      },
    );
    return () => controller.abort();
  }, []);

  const refresh = useCallback(() => load(), [load]);

  return { ...state, refresh };
}
