import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useElementWidth } from '../hooks/useElementWidth';
import { originalUrl, thumbnailUrl } from '../lib/api';
import { formatDuration } from '../lib/format';
import type { MediaItem } from '../types';
import { CheckCircleIcon, ImageIcon, PlayIcon, StarIcon, VideoIcon } from './Icons';

const GAP = 6;
/** Requested thumbnail sizes are snapped to these so the browser cache gets reused. */
const THUMB_BUCKETS = [256, 384, 512, 768, 1024, 1536, 2048];
const SKELETON_RATIOS = [1.25, 0.75, 1, 1.5, 0.67, 1.33, 1, 0.8, 1.4, 0.75, 1.2, 1, 0.66, 1.5, 1, 0.8, 1.3, 0.9];
/** Hover this long before a video tile starts playing, so sweeping the mouse across the grid doesn't. */
const PREVIEW_DELAY_MS = 300;
const LONG_PRESS_MS = 450;

interface Tile {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ActivateModifiers {
  /** Shift held: extend the selection as a range. */
  shift: boolean;
  /** Ctrl/Cmd held: toggle this item's selection. */
  toggle: boolean;
}

function pickBucket(px: number): number {
  return THUMB_BUCKETS.find((size) => size >= px) ?? THUMB_BUCKETS[THUMB_BUCKETS.length - 1];
}

/** Height / width, clamped so panoramas and very tall images don't dominate the grid. */
function aspectOf(item: MediaItem, measured: number | undefined): number {
  const ratio = item.width && item.height ? item.height / item.width : (measured ?? 1);
  return Math.min(2.5, Math.max(0.4, ratio));
}

/** Shortest-column masonry using the aspect ratios Drive reports, so nothing reflows as images load. */
function layoutMasonry(ratios: number[], width: number, target: number): { tiles: Tile[]; height: number } {
  if (width <= 0) return { tiles: [], height: 0 };
  const columns = Math.max(1, Math.floor((width + GAP) / (target + GAP)));
  const columnWidth = (width - GAP * (columns - 1)) / columns;
  const heights = new Array<number>(columns).fill(0);

  const tiles = ratios.map((ratio) => {
    let column = 0;
    for (let c = 1; c < columns; c++) if (heights[c] < heights[column] - 1) column = c;
    const h = Math.round(columnWidth * ratio);
    const tile = { x: column * (columnWidth + GAP), y: heights[column], w: columnWidth, h };
    heights[column] += h + GAP;
    return tile;
  });
  return { tiles, height: Math.max(0, Math.max(...heights) - GAP) };
}

interface GalleryProps {
  items: MediaItem[];
  /** Target column width in px. */
  targetWidth: number;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  moreError: string | null;
  onLoadMore: () => void;
  onRetryMore: () => void;
  selectedIds: ReadonlySet<string>;
  /** True while anything is selected: clicking a tile then toggles it instead of opening it. */
  selectionMode: boolean;
  /** A tile was clicked (opens the viewer, or changes the selection). */
  onActivate: (id: string, modifiers: ActivateModifiers) => void;
  /** The select circle was clicked or the tile long-pressed. */
  onSelect: (id: string, range: boolean) => void;
  onToggleStar: (id: string) => void;
  /** Play videos while hovered (mouse only). */
  previewEnabled: boolean;
}

export function Gallery({
  items,
  targetWidth,
  loading,
  hasMore,
  loadingMore,
  moreError,
  onLoadMore,
  onRetryMore,
  selectedIds,
  selectionMode,
  onActivate,
  onSelect,
  onToggleStar,
  previewEnabled,
}: GalleryProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(containerRef);
  const [measured, setMeasured] = useState<Record<string, number>>({});
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

  const showSkeleton = loading && items.length === 0;
  const layout = useMemo(() => {
    const ratios = showSkeleton ? SKELETON_RATIOS : items.map((item) => aspectOf(item, measured[item.id]));
    return layoutMasonry(ratios, width, targetWidth);
  }, [items, measured, width, targetWidth, showSkeleton]);

  const onMeasure = useCallback((id: string, ratio: number) => {
    setMeasured((prev) => (prev[id] ? prev : { ...prev, [id]: ratio }));
  }, []);

  // Infinite scroll. Re-observing after every page makes the observer report immediately if the
  // sentinel is still near the viewport (e.g. a short page), so loading continues until it isn't.
  const loadMoreRef = useRef(onLoadMore);
  useEffect(() => {
    loadMoreRef.current = onLoadMore;
  });
  const canLoadMore = hasMore && !loading && !loadingMore && !moreError;
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !canLoadMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreRef.current();
      },
      { rootMargin: '0px 0px 1600px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [canLoadMore, items.length]);

  return (
    <div className={`gallery${selectionMode ? ' is-selecting' : ''}`}>
      <div ref={containerRef} className="masonry" style={{ height: layout.height }}>
        {showSkeleton
          ? layout.tiles.map((tile, i) => (
              <div
                key={i}
                className="tile tile-skeleton"
                style={{ width: tile.w, height: tile.h, transform: `translate3d(${tile.x}px, ${tile.y}px, 0)` }}
              />
            ))
          : items.map((item, i) => {
              const tile = layout.tiles[i];
              if (!tile) return null;
              return (
                <GalleryTile
                  key={item.id}
                  item={item}
                  x={tile.x}
                  y={tile.y}
                  w={tile.w}
                  h={tile.h}
                  thumbSize={pickBucket(Math.max(tile.w, tile.h) * dpr)}
                  selected={selectedIds.has(item.id)}
                  selectionMode={selectionMode}
                  previewEnabled={previewEnabled}
                  onActivate={onActivate}
                  onSelect={onSelect}
                  onToggleStar={onToggleStar}
                  onMeasure={onMeasure}
                />
              );
            })}
      </div>

      <div ref={sentinelRef} className="gallery-sentinel" aria-hidden="true" />

      {loadingMore && (
        <div className="gallery-status" role="status">
          <span className="spinner" /> Loading more…
        </div>
      )}
      {moreError && (
        <div className="gallery-status is-error" role="alert">
          {moreError}
          <button type="button" className="btn btn-small" onClick={onRetryMore}>
            Retry
          </button>
        </div>
      )}
      {!loading && !hasMore && items.length > 0 && (
        <div className="gallery-end">
          {items.length.toLocaleString()} {items.length === 1 ? 'item' : 'items'}
        </div>
      )}
    </div>
  );
}

interface GalleryTileProps {
  item: MediaItem;
  x: number;
  y: number;
  w: number;
  h: number;
  thumbSize: number;
  selected: boolean;
  selectionMode: boolean;
  previewEnabled: boolean;
  onActivate: (id: string, modifiers: ActivateModifiers) => void;
  onSelect: (id: string, range: boolean) => void;
  onToggleStar: (id: string) => void;
  onMeasure: (id: string, ratio: number) => void;
}

const GalleryTile = memo(function GalleryTile({
  item,
  x,
  y,
  w,
  h,
  thumbSize,
  selected,
  selectionMode,
  previewEnabled,
  onActivate,
  onSelect,
  onToggleStar,
  onMeasure,
}: GalleryTileProps) {
  const src = thumbnailUrl(item, thumbSize);
  const [loaded, setLoaded] = useState(false);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc === src;

  const canPreview = previewEnabled && item.kind === 'video';
  const [previewing, setPreviewing] = useState(false);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const hoverTimer = useRef<number | undefined>(undefined);
  const longPress = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);
  const suppressClick = useRef(false);

  if (previewing && !canPreview) {
    // Preview got disabled (viewer opened, etc.) while playing.
    setPreviewing(false);
    setPreviewPlaying(false);
  }

  useEffect(
    () => () => {
      window.clearTimeout(hoverTimer.current);
      if (longPress.current) window.clearTimeout(longPress.current.timer);
    },
    [],
  );

  const onPointerEnter = (event: ReactPointerEvent) => {
    if (!canPreview || event.pointerType !== 'mouse') return;
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => setPreviewing(true), PREVIEW_DELAY_MS);
  };
  const onPointerLeave = () => {
    window.clearTimeout(hoverTimer.current);
    setPreviewing(false);
    setPreviewPlaying(false);
  };

  // Touch: long-press selects (and starts selection mode).
  const cancelLongPress = () => {
    const press = longPress.current;
    if (!press) return;
    window.clearTimeout(press.timer);
    if (press.fired) suppressClick.current = true;
    longPress.current = null;
  };
  const onHitPointerDown = (event: ReactPointerEvent) => {
    suppressClick.current = false;
    if (event.pointerType === 'mouse') return;
    const timer = window.setTimeout(() => {
      if (longPress.current) longPress.current.fired = true;
      navigator.vibrate?.(12);
      onSelect(item.id, false);
    }, LONG_PRESS_MS);
    longPress.current = { timer, x: event.clientX, y: event.clientY, fired: false };
  };
  const onHitPointerMove = (event: ReactPointerEvent) => {
    const press = longPress.current;
    if (press && !press.fired && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
      window.clearTimeout(press.timer);
      longPress.current = null;
    }
  };

  const style: CSSProperties = { width: w, height: h, transform: `translate3d(${x}px, ${y}px, 0)` };
  const duration = item.kind === 'video' ? formatDuration(item.durationMs) : null;
  const kindLabel = item.kind === 'video' ? 'Video' : 'Image';

  const classes = ['tile'];
  if (loaded) classes.push('is-loaded');
  if (selected) classes.push('is-selected');
  if (item.starred) classes.push('is-starred');

  return (
    <div
      className={classes.join(' ')}
      style={style}
      data-id={item.id}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <button
        type="button"
        className="tile-hit"
        title={item.name}
        aria-label={`${kindLabel}: ${item.name}${item.starred ? ' (starred)' : ''}`}
        aria-pressed={selectionMode ? selected : undefined}
        onPointerDown={onHitPointerDown}
        onPointerMove={onHitPointerMove}
        onPointerUp={cancelLongPress}
        onPointerCancel={cancelLongPress}
        onContextMenu={(event) => {
          if (longPress.current || suppressClick.current) event.preventDefault();
        }}
        onClick={(event) => {
          if (suppressClick.current) {
            suppressClick.current = false;
            return;
          }
          onActivate(item.id, { shift: event.shiftKey, toggle: event.ctrlKey || event.metaKey });
        }}
      >
        <span className="tile-media">
          {failed ? (
            <span className="tile-fallback">{item.kind === 'video' ? <VideoIcon size={32} /> : <ImageIcon size={32} />}</span>
          ) : (
            <img
              src={src}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              onLoad={(event) => {
                setLoaded(true);
                const img = event.currentTarget;
                if ((!item.width || !item.height) && img.naturalWidth > 0) {
                  onMeasure(item.id, img.naturalHeight / img.naturalWidth);
                }
              }}
              onError={() => setFailedSrc(src)}
            />
          )}
          {previewing && (
            <video
              className={`tile-preview${previewPlaying ? ' is-playing' : ''}`}
              src={originalUrl(item)}
              muted
              loop
              autoPlay
              playsInline
              disablePictureInPicture
              preload="auto"
              tabIndex={-1}
              aria-hidden="true"
              onPlaying={() => setPreviewPlaying(true)}
              onError={() => setPreviewing(false)}
            />
          )}
        </span>
        <span className="tile-caption">{item.name}</span>
      </button>

      <button
        type="button"
        className="tile-check"
        aria-label={selected ? `Deselect ${item.name}` : `Select ${item.name}`}
        aria-pressed={selected}
        title={selected ? 'Deselect' : 'Select'}
        onClick={(event) => onSelect(item.id, event.shiftKey)}
      >
        <CheckCircleIcon checked={selected} size={22} />
      </button>

      <div className="tile-corner">
        <button
          type="button"
          className="tile-star"
          aria-label={item.starred ? `Unstar ${item.name}` : `Star ${item.name}`}
          aria-pressed={item.starred}
          title={item.starred ? 'Unstar' : 'Star'}
          onClick={() => onToggleStar(item.id)}
        >
          <StarIcon filled={item.starred} size={18} />
        </button>
        {item.kind === 'video' && (
          <span className="tile-badge">
            <PlayIcon size={12} />
            {duration ?? 'Video'}
          </span>
        )}
      </div>
    </div>
  );
});
