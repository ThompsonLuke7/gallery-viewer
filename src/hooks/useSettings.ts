import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchSettings, isAbortError, saveFolderExcluded } from '../lib/api';
import type { SettingsResponse } from '../types';

const DEFAULT_SETTINGS: SettingsResponse = { excludedFolderIds: [], settingsAvailable: true, canDelete: false };

function sameSettings(a: SettingsResponse, b: SettingsResponse): boolean {
  return (
    a.canDelete === b.canDelete &&
    a.settingsAvailable === b.settingsAvailable &&
    [...a.excludedFolderIds].sort().join() === [...b.excludedFolderIds].sort().join()
  );
}

/** Synced gallery settings (server-side KV) plus server capabilities. */
export function useSettings() {
  const [settings, setSettings] = useState<SettingsResponse>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const pendingWrites = useRef(0);

  const apply = useCallback((next: SettingsResponse) => {
    setSettings((prev) => (sameSettings(prev, next) ? prev : next));
    setLoaded(true);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchSettings(controller.signal).then(apply, (err: unknown) => {
      if (!isAbortError(err)) setLoaded(true);
    });
    return () => controller.abort();
  }, [apply]);

  const refresh = useCallback(() => {
    // Don't let a poll overwrite an optimistic change that hasn't been saved yet.
    if (pendingWrites.current > 0) return Promise.resolve();
    return fetchSettings().then(
      (next) => {
        if (pendingWrites.current === 0) apply(next);
      },
      () => undefined,
    );
  }, [apply]);

  /** Optimistically toggles a folder's exclusion; reverts and rethrows if saving fails. */
  const setExcluded = useCallback(
    async (folderId: string, excluded: boolean) => {
      let previous: SettingsResponse | null = null;
      setSettings((prev) => {
        previous = prev;
        const ids = new Set(prev.excludedFolderIds);
        if (excluded) ids.add(folderId);
        else ids.delete(folderId);
        return { ...prev, excludedFolderIds: [...ids] };
      });
      pendingWrites.current++;
      try {
        const next = await saveFolderExcluded(folderId, excluded);
        pendingWrites.current--;
        if (pendingWrites.current === 0) apply(next);
      } catch (err) {
        pendingWrites.current--;
        if (previous) setSettings(previous);
        throw err;
      }
    },
    [apply],
  );

  return { settings, loaded, refresh, setExcluded };
}
