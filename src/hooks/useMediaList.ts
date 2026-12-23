import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, fetchImages, isAbortError, toApiError } from '../lib/api';
import type { MediaItem, MediaQuery } from '../types';

export const PAGE_SIZE = 60;
/** Above this many loaded items, a refresh only checks the first page for new arrivals. */
const MAX_FULL_REFRESH = 1000;
const MAX_REFRESH_REQUESTS = 10;
/** How long removed items stay hidden even if a (possibly stale) listing still returns them. */
const HIDE_REMOVED_MS = 60_000;

export interface MediaListState {
  items: MediaItem[];
  cursor: string | null;
  status: 'loading' | 'ready' | 'error';
  error: ApiError | null;
  loadingMore: boolean;
  moreError: ApiError | null;
  refreshing: boolean;
  lastUpdated: number | null;
}

const INITIAL_STATE: MediaListState = {
  items: [],
  cursor: null,
  status: 'loading',
  error: null,
  loadingMore: false,
  moreError: null,
  refreshing: false,
  lastUpdated: null,
};

function appendUnique(existing: MediaItem[], incoming: MediaItem[]): MediaItem[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((item) => item.id));
  const additions = incoming.filter((item) => !seen.has(item.id));
  return additions.length ? [...existing, ...additions] : existing;
}

/** Reuses unchanged item objects (and the array itself when nothing changed) to avoid re-rendering tiles. */
function reconcile(previous: MediaItem[], next: MediaItem[]): MediaItem[] {
  const byId = new Map(previous.map((item) => [item.id, item]));
  let changed = previous.length !== next.length;
  const merged = next.map((item, index) => {
    const old = byId.get(item.id);
    if (old && JSON.stringify(old) === JSON.stringify(item)) {
      if (previous[index] !== old) changed = true;
      return old;
    }
    changed = true;
    return item;
  });
  return changed ? merged : previous;
}

/**
 * Paginated media list for a query: initial load, infinite-scroll `loadMore`, a silent `refresh`
 * that re-fetches everything currently loaded (picking up new, changed and deleted files), and
 * optimistic local edits for stars and deletes.
 *
 * Edits: call `patchItems` / `removeItems` for the instant local change and wrap the server call
 * in `trackEdit`, so refresh results that might predate the change are discarded and retried.
 */
export function useMediaList(query: MediaQuery) {
  const [state, setState] = useState<MediaListState>(INITIAL_STATE);
  // `live` mirrors the latest state synchronously for callbacks; `generation` invalidates
  // responses that belong to a previous query; `busy` serialises loads and refreshes.
  const live = useRef<MediaListState>(INITIAL_STATE);
  const queryRef = useRef(query);
  const generation = useRef(0);
  const busy = useRef(false);
  // `editEpoch` changes whenever a local edit starts or a server edit settles; `pendingEdits`
  // counts server edits in flight. Refreshes only apply when neither moved underneath them.
  const editEpoch = useRef(0);
  const pendingEdits = useRef(0);
  const refreshQueued = useRef(false);
  const refreshRef = useRef<() => Promise<void>>(async () => undefined);
  const hidden = useRef(new Map<string, number>());
  const [reloadToken, setReloadToken] = useState(0);

  const update = useCallback((fn: (prev: MediaListState) => MediaListState) => {
    live.current = fn(live.current);
    setState(live.current);
  }, []);

  const withoutHidden = useCallback((items: MediaItem[]) => {
    if (hidden.current.size === 0) return items;
    const now = Date.now();
    for (const [id, until] of hidden.current) if (until <= now) hidden.current.delete(id);
    return items.filter((item) => !hidden.current.has(item.id));
  }, []);

  const runQueuedRefresh = useCallback(() => {
    if (refreshQueued.current && !busy.current && pendingEdits.current === 0) {
      refreshQueued.current = false;
      void refreshRef.current();
    }
  }, []);

  /** Ends a busy operation and runs a refresh that was requested while it was in flight. */
  const release = useCallback(
    (gen: number) => {
      if (gen !== generation.current) return;
      busy.current = false;
      runQueuedRefresh();
    },
    [runQueuedRefresh],
  );

  const { folderId, recursive, sort, search, type, starredOnly, model, lora } = query;

  useEffect(() => {
    const current: MediaQuery = { folderId, recursive, sort, search, type, starredOnly, model, lora };
    queryRef.current = current;
    const gen = ++generation.current;
    const controller = new AbortController();
    busy.current = true;
    refreshQueued.current = false;
    update(() => INITIAL_STATE);

    fetchImages({ ...current, pageSize: PAGE_SIZE }, controller.signal)
      .then((res) => {
        if (gen !== generation.current) return;
        update((prev) => ({
          ...prev,
          items: withoutHidden(appendUnique([], res.items)),
          cursor: res.nextCursor,
          status: 'ready',
          lastUpdated: Date.now(),
        }));
      })
      .catch((err: unknown) => {
        if (gen !== generation.current || isAbortError(err)) return;
        update((prev) => ({ ...prev, status: 'error', error: toApiError(err) }));
      })
      .finally(() => release(gen));

    return () => controller.abort();
  }, [folderId, recursive, sort, search, type, starredOnly, model, lora, reloadToken, update, release, withoutHidden]);

  const reload = useCallback(() => setReloadToken((n) => n + 1), []);

  const loadMore = useCallback(() => {
    const snapshot = live.current;
    if (busy.current || snapshot.status !== 'ready' || !snapshot.cursor || snapshot.moreError) return;
    busy.current = true;
    const gen = generation.current;
    update((prev) => ({ ...prev, loadingMore: true }));

    fetchImages({ ...queryRef.current, pageSize: PAGE_SIZE, cursor: snapshot.cursor })
      .then((res) => {
        if (gen !== generation.current) return;
        update((prev) => ({
          ...prev,
          items: appendUnique(prev.items, withoutHidden(res.items)),
          cursor: res.nextCursor,
          loadingMore: false,
        }));
      })
      .catch((err: unknown) => {
        if (gen !== generation.current) return;
        update((prev) => ({ ...prev, loadingMore: false, moreError: toApiError(err) }));
      })
      .finally(() => release(gen));
  }, [update, release, withoutHidden]);

  const retryMore = useCallback(() => {
    if (live.current.moreError?.code === 'invalid_cursor') {
      reload();
      return;
    }
    update((prev) => ({ ...prev, moreError: null }));
    loadMore();
  }, [loadMore, reload, update]);

  const refresh = useCallback(async () => {
    const snapshot = live.current;
    if (busy.current || pendingEdits.current > 0) {
      refreshQueued.current = true;
      return;
    }
    if (snapshot.status === 'error') {
      reload();
      return;
    }
    if (snapshot.status !== 'ready') return;

    busy.current = true;
    const gen = generation.current;
    const epoch = editEpoch.current;
    const q = queryRef.current;
    update((prev) => ({ ...prev, refreshing: true }));

    // A star/delete that started or finished meanwhile may not be reflected in what we fetched.
    const stale = () => {
      if (epoch === editEpoch.current && pendingEdits.current === 0) return false;
      update((prev) => ({ ...prev, refreshing: false }));
      refreshQueued.current = true;
      return true;
    };

    try {
      if (snapshot.items.length > MAX_FULL_REFRESH) {
        // Very long lists: just prepend anything new from the first page.
        const res = await fetchImages({ ...q, pageSize: PAGE_SIZE });
        if (gen !== generation.current || stale()) return;
        const known = new Set(live.current.items.map((item) => item.id));
        const fresh = withoutHidden(res.items.filter((item) => !known.has(item.id)));
        update((prev) => ({
          ...prev,
          items: fresh.length ? [...fresh, ...prev.items] : prev.items,
          refreshing: false,
          lastUpdated: Date.now(),
        }));
        return;
      }

      const target = Math.max(PAGE_SIZE, snapshot.items.length);
      let items: MediaItem[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < MAX_REFRESH_REQUESTS; i++) {
        const res = await fetchImages({ ...q, pageSize: Math.min(500, target - items.length), cursor });
        items = appendUnique(items, res.items);
        cursor = res.nextCursor;
        if (!cursor || items.length >= target) break;
      }
      if (gen !== generation.current || stale()) return;
      update((prev) => ({
        ...prev,
        items: reconcile(prev.items, withoutHidden(items)),
        cursor,
        moreError: null,
        refreshing: false,
        lastUpdated: Date.now(),
      }));
    } catch {
      // Background refresh failures are silent; the next tick (or a manual refresh) retries.
      if (gen === generation.current) update((prev) => ({ ...prev, refreshing: false }));
    } finally {
      release(gen);
    }
  }, [reload, update, release, withoutHidden]);

  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  /** Optimistically changes fields of loaded items (e.g. starred). */
  const patchItems = useCallback(
    (ids: ReadonlySet<string>, patch: Partial<MediaItem>) => {
      editEpoch.current++;
      update((prev) => ({
        ...prev,
        items: prev.items.map((item) => (ids.has(item.id) ? { ...item, ...patch } : item)),
      }));
    },
    [update],
  );

  /** Optimistically removes loaded items (deleted, or unstarred in the Starred view). */
  const removeItems = useCallback(
    (ids: ReadonlySet<string>) => {
      editEpoch.current++;
      const until = Date.now() + HIDE_REMOVED_MS;
      for (const id of ids) hidden.current.set(id, until);
      update((prev) => ({ ...prev, items: prev.items.filter((item) => !ids.has(item.id)) }));
    },
    [update],
  );

  /** Undoes `removeItems` for ids that turned out not to be removed (or were restored), then refreshes. */
  const unhideItems = useCallback((ids: Iterable<string>) => {
    editEpoch.current++;
    for (const id of ids) hidden.current.delete(id);
    void refreshRef.current();
  }, []);

  /** Holds back refresh results until `work` (a server-side edit) settles. */
  const trackEdit = useCallback(
    async <T,>(work: Promise<T>): Promise<T> => {
      pendingEdits.current++;
      editEpoch.current++;
      try {
        return await work;
      } finally {
        pendingEdits.current--;
        editEpoch.current++;
        runQueuedRefresh();
      }
    },
    [runQueuedRefresh],
  );

  return {
    ...state,
    hasMore: state.cursor !== null,
    loadMore,
    retryMore,
    refresh,
    reload,
    patchItems,
    removeItems,
    unhideItems,
    trackEdit,
  };
}
