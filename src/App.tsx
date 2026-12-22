import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from './components/ConfirmDialog';
import { Gallery, type ActivateModifiers } from './components/Gallery';
import { AlertIcon, CloseIcon, EyeOffIcon, ImageIcon, SearchIcon, StarIcon } from './components/Icons';
import { DELETE_UNAVAILABLE_HINT, ImageViewer } from './components/ImageViewer';
import { SelectionBar } from './components/SelectionBar';
import { Sidebar } from './components/Sidebar';
import { Toaster } from './components/Toaster';
import { THUMB_MAX, THUMB_MIN, TopBar } from './components/TopBar';
import { useDebouncedValue } from './hooks/useDebouncedValue';
import { useFolders } from './hooks/useFolders';
import { useMediaList } from './hooks/useMediaList';
import { useMediaQuery } from './hooks/useMediaQuery';
import {
  isBoolean,
  isNullableString,
  isNumber,
  isStringArray,
  oneOf,
  usePersistentState,
} from './hooks/usePersistentState';
import { useSettings } from './hooks/useSettings';
import { useToasts } from './hooks/useToasts';
import { useVisibleInterval } from './hooks/useVisibleInterval';
import { isAuthError, restoreFiles, starFiles, toApiError, trashFiles, type ApiError } from './lib/api';
import { formatRelative } from './lib/format';
import type { FolderInfo, MediaItem, MediaTypeFilter, SortKey } from './types';
import './App.css';

const REFRESH_INTERVAL_MS = 30_000;
const SORT_KEYS: readonly SortKey[] = ['newest', 'oldest', 'name'];
const TYPE_FILTERS: readonly MediaTypeFilter[] = ['all', 'image', 'video'];
/** Show a progress toast for deletes bigger than this. */
const DELETE_PROGRESS_THRESHOLD = 10;

const EMPTY_SELECTION: ReadonlySet<string> = new Set();

function countLabel(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'item' : 'items'}`;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

interface PendingDelete {
  items: MediaItem[];
  fromViewer: boolean;
}

export default function App() {
  const isMobile = useMediaQuery('(max-width: 899px)');
  const hoverCapable = useMediaQuery('(hover: hover) and (pointer: fine)');
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [desktopSidebarOpen, setDesktopSidebarOpen] = usePersistentState('cg.sidebarOpen', true, isBoolean);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [folderId, setFolderId] = usePersistentState<string | null>('cg.folder', null, isNullableString);
  const [recursive, setRecursive] = usePersistentState('cg.recursive', true, isBoolean);
  const [sort, setSort] = usePersistentState<SortKey>('cg.sort', 'newest', oneOf(SORT_KEYS));
  const [type, setType] = usePersistentState<MediaTypeFilter>('cg.type', 'all', oneOf(TYPE_FILTERS));
  const [starredOnly, setStarredOnly] = usePersistentState('cg.starredOnly', false, isBoolean);
  const [thumbSize, setThumbSize] = usePersistentState('cg.thumbSize', 280, isNumber);
  const [toggledList, setToggledList] = usePersistentState<string[]>('cg.toggledFolders', [], isStringArray);
  const [infoOpen, setInfoOpen] = usePersistentState('cg.infoOpen', false, isBoolean);

  const [searchInput, setSearchInput] = useState('');
  const search = useDebouncedValue(searchInput.trim(), 300);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const folders = useFolders();
  const { settings, refresh: refreshSettings, setExcluded } = useSettings();
  const media = useMediaList({ folderId, recursive, sort, search, type, starredOnly });
  const { toasts, show: showToast, dismiss: dismissToast } = useToasts();
  const { refresh: refreshFolders } = folders;
  const { refresh: refreshMedia, patchItems, removeItems, unhideItems, trackEdit } = media;
  const canDelete = settings.canDelete;

  const refreshAll = useCallback(() => {
    void refreshFolders();
    void refreshSettings();
    void refreshMedia();
  }, [refreshFolders, refreshSettings, refreshMedia]);
  useVisibleInterval(refreshAll, REFRESH_INTERVAL_MS);

  // Forget a remembered folder that no longer exists.
  const folderMissing =
    folderId !== null &&
    ((folders.data !== null && !folders.data.folders.some((f) => f.id === folderId)) ||
      media.error?.code === 'folder_not_found');
  useEffect(() => {
    if (folderMissing) setFolderId(null);
  }, [folderMissing, setFolderId]);

  // New query: start at the top.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [folderId, recursive, sort, search, type, starredOnly]);

  const selectedFolder = folders.data?.folders.find((f) => f.id === folderId) ?? null;
  const toggled = useMemo(() => new Set(toggledList), [toggledList]);
  const toggleFolder = useCallback(
    (id: string) =>
      setToggledList((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id])),
    [setToggledList],
  );

  // ------------------------------------------------------------ Folder exclusions

  const excluded = useMemo(() => new Set(settings.excludedFolderIds), [settings.excludedFolderIds]);
  /** The selected folder itself, or its nearest ancestor, if that is hidden. */
  const hiddenBy = useMemo<FolderInfo | null>(() => {
    if (!selectedFolder || !folders.data || excluded.size === 0) return null;
    const byId = new Map(folders.data.folders.map((f) => [f.id, f]));
    for (let f: FolderInfo | undefined = selectedFolder; f; f = f.parentId ? byId.get(f.parentId) : undefined) {
      if (excluded.has(f.id)) return f;
    }
    return null;
  }, [selectedFolder, folders.data, excluded]);

  const changeExcluded = useCallback(
    async (id: string, hide: boolean) => {
      try {
        await setExcluded(id, hide);
        void refreshMedia();
      } catch (err) {
        showToast({
          tone: 'error',
          message: `Couldn't ${hide ? 'hide' : 'show'} that folder: ${toApiError(err).message}`,
        });
      }
    },
    [setExcluded, refreshMedia, showToast],
  );

  // ------------------------------------------------------------ Navigation

  const selectFolder = useCallback(
    (id: string | null) => {
      setFolderId(id);
      if (id === null) setStarredOnly(false);
      setMobileSidebarOpen(false);
    },
    [setFolderId, setStarredOnly],
  );
  const selectStarred = useCallback(() => {
    setFolderId(null);
    setStarredOnly(true);
    setMobileSidebarOpen(false);
  }, [setFolderId, setStarredOnly]);

  const toggleSidebar = () => {
    if (isMobile) setMobileSidebarOpen((open) => !open);
    else setDesktopSidebarOpen((open) => !open);
  };

  // ------------------------------------------------------------ Selection

  const [selection, setSelection] = useState<ReadonlySet<string>>(EMPTY_SELECTION);
  const anchorRef = useRef<string | null>(null);
  // A new query starts with nothing selected (render-time state adjustment).
  const queryKey = JSON.stringify([folderId, recursive, sort, search, type, starredOnly]);
  const [selectionQueryKey, setSelectionQueryKey] = useState(queryKey);
  if (selectionQueryKey !== queryKey) {
    setSelectionQueryKey(queryKey);
    setSelection(EMPTY_SELECTION);
  }
  // Only ids that are still loaded count (refreshes and deletes remove items).
  const selectedIds = useMemo(() => {
    if (selection.size === 0) return EMPTY_SELECTION;
    const present = new Set<string>();
    for (const item of media.items) if (selection.has(item.id)) present.add(item.id);
    return present.size === selection.size ? selection : present;
  }, [selection, media.items]);
  const selectionMode = selectedIds.size > 0;
  const allSelectedStarred = useMemo(
    () => selectionMode && media.items.every((item) => !selectedIds.has(item.id) || item.starred),
    [selectionMode, media.items, selectedIds],
  );

  // Latest values for stable callbacks (keeps the memoized gallery tiles from re-rendering).
  const latest = useRef({ items: media.items, selectedIds, viewerId, starredOnly });
  useLayoutEffect(() => {
    latest.current = { items: media.items, selectedIds, viewerId, starredOnly };
  });

  const toggleSelected = useCallback((id: string) => {
    anchorRef.current = id;
    setSelection((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectRange = useCallback(
    (toId: string) => {
      const { items } = latest.current;
      const from = anchorRef.current ? items.findIndex((item) => item.id === anchorRef.current) : -1;
      const to = items.findIndex((item) => item.id === toId);
      if (from === -1 || to === -1) {
        toggleSelected(toId);
        return;
      }
      const [start, end] = from < to ? [from, to] : [to, from];
      setSelection((prev) => {
        const next = new Set(prev);
        for (let i = start; i <= end; i++) next.add(items[i].id);
        return next;
      });
    },
    [toggleSelected],
  );

  const handleSelect = useCallback(
    (id: string, range: boolean) => {
      if (range && latest.current.selectedIds.size > 0) selectRange(id);
      else toggleSelected(id);
    },
    [selectRange, toggleSelected],
  );

  const handleActivate = useCallback(
    (id: string, modifiers: ActivateModifiers) => {
      const selecting = latest.current.selectedIds.size > 0;
      if (modifiers.shift && selecting) selectRange(id);
      else if (selecting || modifiers.toggle) toggleSelected(id);
      else setViewerId(id);
    },
    [selectRange, toggleSelected],
  );

  const clearSelection = useCallback(() => setSelection(EMPTY_SELECTION), []);
  const selectAll = useCallback(() => setSelection(new Set(latest.current.items.map((item) => item.id))), []);

  /** If the viewer shows one of `ids`, move it to the nearest neighbour that stays (or close it). */
  const advanceViewerPast = useCallback((ids: ReadonlySet<string>) => {
    const { items, viewerId: current } = latest.current;
    if (!current || !ids.has(current)) return;
    const index = items.findIndex((item) => item.id === current);
    const after = items.slice(index + 1).find((item) => !ids.has(item.id));
    const before = items
      .slice(0, Math.max(0, index))
      .reverse()
      .find((item) => !ids.has(item.id));
    setViewerId((after ?? before)?.id ?? null);
  }, []);

  // ------------------------------------------------------------ Starring

  const setStarred = useCallback(
    async (ids: string[], starred: boolean) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      // Unstarring in a starred-only view takes the items out of the view.
      const leavesView = latest.current.starredOnly && !starred;
      if (leavesView) {
        advanceViewerPast(idSet);
        removeItems(idSet);
      } else {
        patchItems(idSet, { starred });
      }

      const outcome = await trackEdit(starFiles(ids, starred));
      if (outcome.failed.length > 0) {
        const failed = new Set(outcome.failed.map((f) => f.id));
        if (leavesView) unhideItems(failed);
        else patchItems(failed, { starred: !starred });
        showToast({
          tone: 'error',
          message: `Couldn't ${starred ? 'star' : 'unstar'} ${countLabel(failed.size)}: ${outcome.failed[0].message}`,
        });
      } else if (leavesView) {
        showToast({
          message: `Removed ${countLabel(ids.length)} from Starred`,
          action: {
            label: 'Undo',
            onClick: () => {
              void trackEdit(starFiles(ids, true)).then(() => unhideItems(ids));
            },
          },
        });
      }
    },
    [advanceViewerPast, removeItems, patchItems, trackEdit, unhideItems, showToast],
  );

  const toggleStar = useCallback(
    (id: string) => {
      const item = latest.current.items.find((i) => i.id === id);
      if (item) void setStarred([id], !item.starred);
    },
    [setStarred],
  );

  const starSelection = useCallback(
    (starred: boolean) => {
      void setStarred([...latest.current.selectedIds], starred);
      setSelection(EMPTY_SELECTION);
    },
    [setStarred],
  );

  // ------------------------------------------------------------ Deleting

  const requestDelete = useCallback(
    (ids: Iterable<string>, fromViewer: boolean) => {
      if (!canDelete) return;
      const idSet = new Set(ids);
      const items = latest.current.items.filter((item) => idSet.has(item.id));
      if (items.length > 0) setPendingDelete({ items, fromViewer });
    },
    [canDelete],
  );

  const undoDelete = useCallback(
    async (ids: string[]) => {
      const toastId = showToast({ message: `Restoring ${countLabel(ids.length)}…`, busy: true, duration: null });
      const outcome = await trackEdit(restoreFiles(ids));
      unhideItems(ids);
      showToast(
        outcome.failed.length > 0
          ? {
              tone: 'error',
              message: `Couldn't restore ${countLabel(outcome.failed.length)}: ${outcome.failed[0].message}`,
            }
          : { message: `Restored ${countLabel(outcome.succeeded.length)}` },
        toastId,
      );
    },
    [showToast, trackEdit, unhideItems],
  );

  const performDelete = useCallback(
    async ({ items }: PendingDelete) => {
      setPendingDelete(null);
      const ids = items.map((item) => item.id);
      const idSet = new Set(ids);
      advanceViewerPast(idSet);
      removeItems(idSet);
      setSelection((prev) => new Set([...prev].filter((id) => !idSet.has(id))));

      const progressId =
        ids.length > DELETE_PROGRESS_THRESHOLD
          ? showToast({ message: `Moving ${countLabel(ids.length)} to trash…`, busy: true, duration: null })
          : undefined;
      const outcome = await trackEdit(
        trashFiles(ids, (done, total) => {
          if (progressId !== undefined && done < total) {
            showToast({ message: `Moving to trash… ${done} of ${total}`, busy: true, duration: null }, progressId);
          }
        }),
      );

      const restored = outcome.succeeded;
      const undo = restored.length > 0 ? { label: 'Undo', onClick: () => void undoDelete(restored) } : undefined;
      if (outcome.failed.length > 0) {
        unhideItems(outcome.failed.map((f) => f.id));
        showToast(
          {
            tone: 'error',
            message:
              `Couldn't delete ${countLabel(outcome.failed.length)}: ${outcome.failed[0].message}` +
              (restored.length > 0 ? ` (${countLabel(restored.length)} moved to trash)` : ''),
            action: undo,
          },
          progressId,
        );
      } else {
        const name = items.length === 1 ? `“${items[0].name}”` : countLabel(restored.length);
        showToast({ message: `Moved ${name} to trash`, action: undo }, progressId);
      }
    },
    [advanceViewerPast, removeItems, showToast, trackEdit, unhideItems, undoDelete],
  );

  // ------------------------------------------------------------ Viewer

  const viewerIndex = viewerId ? media.items.findIndex((item) => item.id === viewerId) : -1;
  if (viewerId && viewerIndex === -1 && media.status === 'ready') {
    // The open file was deleted or filtered out by a refresh (render-time state adjustment).
    setViewerId(null);
  }

  const closeViewer = useCallback(() => {
    const id = viewerId;
    setViewerId(null);
    if (!id) return;
    // Return focus to the tile of the last item viewed, scrolling it into view if needed.
    requestAnimationFrame(() => {
      const tile = document.querySelector<HTMLElement>(`.tile[data-id="${CSS.escape(id)}"] .tile-hit`);
      tile?.scrollIntoView({ block: 'nearest' });
      tile?.focus({ preventScroll: true });
    });
  }, [viewerId]);
  const toggleInfo = useCallback(() => setInfoOpen((open) => !open), [setInfoOpen]);
  const viewerToggleStar = useCallback((item: MediaItem) => void setStarred([item.id], !item.starred), [setStarred]);
  const viewerDelete = useCallback((item: MediaItem) => requestDelete([item.id], true), [requestDelete]);

  // ------------------------------------------------------------ Keyboard shortcuts (grid)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (viewerId || pendingDelete || event.defaultPrevented || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;

      if (key === '/' && !mod) {
        event.preventDefault();
        searchRef.current?.focus();
      } else if (key === 'a' && mod) {
        if (media.items.length === 0) return;
        event.preventDefault();
        selectAll();
      } else if (mod) {
        return;
      } else if (key === 'Escape' && selectionMode) {
        event.preventDefault();
        clearSelection();
      } else if (key === 'Delete' && selectionMode) {
        event.preventDefault();
        requestDelete(selectedIds, false);
      } else if (key === 's') {
        if (selectionMode) {
          event.preventDefault();
          starSelection(!allSelectedStarred);
        } else {
          // Star the focused tile.
          const tile = event.target instanceof Element ? event.target.closest<HTMLElement>('.tile[data-id]') : null;
          if (tile?.dataset.id) {
            event.preventDefault();
            toggleStar(tile.dataset.id);
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    viewerId,
    pendingDelete,
    media.items.length,
    selectionMode,
    selectedIds,
    allSelectedStarred,
    selectAll,
    clearSelection,
    requestDelete,
    starSelection,
    toggleStar,
  ]);

  // ------------------------------------------------------------ Render

  const title = selectedFolder ? selectedFolder.name : starredOnly ? 'Starred' : 'All media';
  const breadcrumb = selectedFolder?.path.split('/').slice(0, -1).join(' / ');
  const itemCount =
    media.status === 'ready'
      ? `${media.items.length.toLocaleString()}${media.hasMore ? '+' : ''} ${media.items.length === 1 && !media.hasMore ? 'item' : 'items'}`
      : null;
  const clampedThumb = Math.min(THUMB_MAX, Math.max(THUMB_MIN, thumbSize));

  const layoutClasses = ['layout'];
  if (!isMobile && !desktopSidebarOpen) layoutClasses.push('sidebar-collapsed');

  return (
    <div className="app">
      {selectionMode ? (
        <SelectionBar
          count={selectedIds.size}
          loadedCount={media.items.length}
          hasMore={media.hasMore}
          allStarred={allSelectedStarred}
          canDelete={canDelete}
          deleteHint={DELETE_UNAVAILABLE_HINT}
          onClear={clearSelection}
          onSelectAll={selectAll}
          onStar={starSelection}
          onDelete={() => requestDelete(selectedIds, false)}
        />
      ) : (
        <TopBar
          searchRef={searchRef}
          search={searchInput}
          onSearchChange={setSearchInput}
          sort={sort}
          onSortChange={setSort}
          type={type}
          onTypeChange={setType}
          starredOnly={starredOnly}
          onStarredOnlyChange={setStarredOnly}
          thumbSize={clampedThumb}
          onThumbSizeChange={setThumbSize}
          onToggleSidebar={toggleSidebar}
          refreshing={media.refreshing}
          onRefresh={refreshAll}
        />
      )}

      <div className={layoutClasses.join(' ')}>
        <Sidebar
          className={isMobile && mobileSidebarOpen ? 'is-mobile-open' : ''}
          folders={folders.data}
          loading={folders.loading}
          error={folders.error}
          selectedId={folderId}
          starredOnly={starredOnly}
          onSelect={selectFolder}
          onSelectStarred={selectStarred}
          toggled={toggled}
          onToggle={toggleFolder}
          recursive={recursive}
          onRecursiveChange={setRecursive}
          excluded={excluded}
          canExclude={settings.settingsAvailable}
          onExcludedChange={changeExcluded}
        />
        {isMobile && mobileSidebarOpen && (
          <div className="sidebar-backdrop" onClick={() => setMobileSidebarOpen(false)} aria-hidden="true" />
        )}

        <main className="main">
          <div className="content-header">
            <div className="content-title">
              {breadcrumb && <div className="breadcrumb">{breadcrumb}</div>}
              <h1>{title}</h1>
            </div>
            <div className="content-meta">
              {starredOnly && selectedFolder && (
                <span className="chip chip-starred">
                  <StarIcon size={13} filled />
                  Starred only
                  <button type="button" className="chip-remove" onClick={() => setStarredOnly(false)} aria-label="Show everything">
                    <CloseIcon size={12} />
                  </button>
                </span>
              )}
              {search && <span className="chip">Matching “{search}”</span>}
              {itemCount && <span>{itemCount}</span>}
              <LastUpdated timestamp={media.lastUpdated} />
            </div>
          </div>

          {hiddenBy && selectedFolder && (
            <div className="notice">
              <EyeOffIcon size={16} />
              <span>
                {hiddenBy.id === selectedFolder.id
                  ? 'This folder is hidden from All media, Starred and its parent folders.'
                  : `Hidden from All media because “${hiddenBy.name}” is hidden.`}
              </span>
              <button
                type="button"
                className="btn btn-small"
                onClick={() => void changeExcluded(hiddenBy.id, false)}
                disabled={!settings.settingsAvailable}
              >
                {hiddenBy.id === selectedFolder.id ? 'Show it' : `Show “${hiddenBy.name}”`}
              </button>
            </div>
          )}

          {media.status === 'error' && media.error ? (
            <ErrorState error={media.error} onRetry={media.reload} />
          ) : media.status === 'ready' && media.items.length === 0 && !media.hasMore ? (
            <EmptyState search={search} starredOnly={starredOnly} />
          ) : (
            <Gallery
              items={media.items}
              targetWidth={clampedThumb}
              loading={media.status === 'loading'}
              hasMore={media.hasMore}
              loadingMore={media.loadingMore}
              moreError={media.moreError?.message ?? null}
              onLoadMore={media.loadMore}
              onRetryMore={media.retryMore}
              selectedIds={selectedIds}
              selectionMode={selectionMode}
              onActivate={handleActivate}
              onSelect={handleSelect}
              onToggleStar={toggleStar}
              previewEnabled={hoverCapable && !reducedMotion && !viewerId && !pendingDelete}
            />
          )}
        </main>
      </div>

      {viewerId && viewerIndex !== -1 && (
        <ImageViewer
          items={media.items}
          index={viewerIndex}
          hasMore={media.hasMore}
          infoOpen={infoOpen}
          onToggleInfo={toggleInfo}
          onNavigate={setViewerId}
          onClose={closeViewer}
          onLoadMore={media.loadMore}
          onToggleStar={viewerToggleStar}
          onDelete={viewerDelete}
          canDelete={canDelete}
        />
      )}

      {pendingDelete && (
        <ConfirmDialog
          title={
            pendingDelete.items.length === 1
              ? 'Move to trash?'
              : `Move ${countLabel(pendingDelete.items.length)} to trash?`
          }
          confirmLabel="Move to trash"
          tone="danger"
          onConfirm={() => void performDelete(pendingDelete)}
          onCancel={() => setPendingDelete(null)}
        >
          <p>
            {pendingDelete.items.length === 1 ? (
              <>
                “<strong>{pendingDelete.items[0].name}</strong>” will be moved to your Google Drive trash.
              </>
            ) : (
              <>These files will be moved to your Google Drive trash.</>
            )}{' '}
            You can restore {pendingDelete.items.length === 1 ? 'it' : 'them'} from Drive's trash for 30 days.
          </p>
        </ConfirmDialog>
      )}

      <Toaster toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

function LastUpdated({ timestamp }: { timestamp: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);
  if (!timestamp) return null;
  return (
    <span className="muted" title={new Date(timestamp).toLocaleString()}>
      Updated {formatRelative(timestamp, Math.max(now, timestamp))}
    </span>
  );
}

function ErrorState({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  const auth = isAuthError(error);
  return (
    <div className="state-card" role="alert">
      <AlertIcon size={36} />
      <h2>{auth ? 'Sign-in required' : "Couldn't load the gallery"}</h2>
      <p>{error.message}</p>
      {auth ? (
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          Reload and sign in
        </button>
      ) : (
        <button type="button" className="btn btn-primary" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

function EmptyState({ search, starredOnly }: { search: string; starredOnly: boolean }) {
  let icon = <ImageIcon size={36} />;
  let heading = 'Nothing here yet';
  let text = 'This folder has no images or videos yet. New files show up automatically.';
  if (search) {
    icon = <SearchIcon size={36} />;
    heading = 'No matches';
    text = `No filenames match “${search}” in this view.`;
  } else if (starredOnly) {
    icon = <StarIcon size={36} />;
    heading = 'No starred items';
    text = 'Hover over a photo or video and click its star, or press S in the viewer.';
  }
  return (
    <div className="state-card">
      {icon}
      <h2>{heading}</h2>
      <p>{text}</p>
    </div>
  );
}
