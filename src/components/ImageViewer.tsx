import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { fetchGeneration, originalUrl, thumbnailUrl } from '../lib/api';
import type { MediaItem } from '../types';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  DownloadIcon,
  InfoIcon,
  MaximizeIcon,
  MinimizeIcon,
  StarIcon,
  TrashIcon,
} from './Icons';
import { MetadataPanel, type FilterPick } from './MetadataPanel';

const CONTROLS_HIDE_DELAY_MS = 2800;

interface ImageViewerProps {
  items: MediaItem[];
  index: number;
  hasMore: boolean;
  infoOpen: boolean;
  onToggleInfo: () => void;
  onNavigate: (id: string) => void;
  onClose: () => void;
  onLoadMore: () => void;
  onToggleStar: (item: MediaItem) => void;
  onDelete: (item: MediaItem) => void;
  canDelete: boolean;
  /** Show only files with this model / LoRA. */
  onFilter: (pick: FilterPick) => void;
}

export const DELETE_UNAVAILABLE_HINT =
  'Deleting needs the owner sign-in: run npm run google:authorize (see README).';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

export function ImageViewer({
  items,
  index,
  hasMore,
  infoOpen,
  onToggleInfo,
  onNavigate,
  onClose,
  onLoadMore,
  onToggleStar,
  onDelete,
  canDelete,
  onFilter,
}: ImageViewerProps) {
  const item = items[index];
  const prev = index > 0 ? items[index - 1] : null;
  const next = index < items.length - 1 ? items[index + 1] : null;

  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const downloadRef = useRef<HTMLAnchorElement>(null);
  const hideTimer = useRef<number | undefined>(undefined);
  const swipe = useRef<{ x: number; y: number; id: number } | null>(null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const fullscreenSupported = typeof document !== 'undefined' && document.fullscreenEnabled;

  const goPrev = useCallback(() => {
    if (prev) onNavigate(prev.id);
  }, [prev, onNavigate]);
  const goNext = useCallback(() => {
    if (next) onNavigate(next.id);
  }, [next, onNavigate]);

  const showControls = useCallback(() => {
    setControlsVisible(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setControlsVisible(false), CONTROLS_HIDE_DELAY_MS);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else {
      void rootRef.current?.requestFullscreen?.().catch(() => undefined);
    }
  }, []);

  // Lock page scroll, move focus into the dialog, and restore both on close.
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = previousOverflow;
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, []);

  // Controls start visible; hide them after a moment of inactivity.
  useEffect(() => {
    hideTimer.current = window.setTimeout(() => setControlsVisible(false), CONTROLS_HIDE_DELAY_MS);
    return () => window.clearTimeout(hideTimer.current);
  }, []);

  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // Keep the list loading ahead of the viewer.
  useEffect(() => {
    if (hasMore && index >= items.length - 4) onLoadMore();
  }, [hasMore, index, items.length, onLoadMore]);

  // Warm the cache for the next image.
  useEffect(() => {
    if (next?.kind !== 'image') return;
    const img = new Image();
    img.decoding = 'async';
    img.src = originalUrl(next);
  }, [next]);

  // …and its generation data, so the details panel fills in instantly.
  useEffect(() => {
    if (next && infoOpen) fetchGeneration(next).catch(() => undefined);
  }, [next, infoOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (isTypingTarget(event.target)) return;
      const onVideo = event.target instanceof HTMLVideoElement;
      switch (event.key) {
        case 'ArrowLeft':
          if (onVideo) return;
          event.preventDefault();
          goPrev();
          break;
        case 'ArrowRight':
          if (onVideo) return;
          event.preventDefault();
          goNext();
          break;
        case 'Escape':
          event.preventDefault();
          onClose();
          return;
        case 'i':
        case 'I':
          onToggleInfo();
          break;
        case 'f':
        case 'F':
          toggleFullscreen();
          break;
        case 'd':
        case 'D':
          downloadRef.current?.click();
          break;
        case 's':
        case 'S':
          onToggleStar(item);
          break;
        case 'Delete':
          if (!canDelete) return;
          event.preventDefault();
          onDelete(item);
          return;
        default:
          return;
      }
      showControls();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goPrev, goNext, onClose, onToggleInfo, toggleFullscreen, showControls, onToggleStar, onDelete, canDelete, item]);

  // Touch: horizontal swipe navigates, a tap toggles the controls.
  const onPointerDown = (event: ReactPointerEvent) => {
    if (event.pointerType === 'mouse' || event.target instanceof HTMLVideoElement) return;
    swipe.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
  };
  const onPointerUp = (event: ReactPointerEvent) => {
    const start = swipe.current;
    swipe.current = null;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      if (dx < 0) goNext();
      else goPrev();
    } else if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && !(event.target as HTMLElement).closest('button, a')) {
      if (controlsVisible) setControlsVisible(false);
      else showControls();
    }
  };

  if (!item) return null;

  const classes = ['viewer'];
  if (!controlsVisible && !infoOpen) classes.push('controls-hidden');
  if (infoOpen) classes.push('info-open');

  return (
    <div
      ref={rootRef}
      className={classes.join(' ')}
      role="dialog"
      aria-modal="true"
      aria-label={item.name}
      onMouseMove={showControls}
    >
      <div
        className="viewer-stage"
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          swipe.current = null;
        }}
      >
        {item.kind === 'video' ? <VideoStage key={item.id} item={item} /> : <ImageStage key={item.id} item={item} />}

        {prev && (
          <button type="button" className="viewer-nav is-prev" onClick={goPrev} aria-label="Previous (←)">
            <ChevronLeftIcon size={28} />
          </button>
        )}
        {next && (
          <button type="button" className="viewer-nav is-next" onClick={goNext} aria-label="Next (→)">
            <ChevronRightIcon size={28} />
          </button>
        )}

        <div className="viewer-topbar">
          <button ref={closeRef} type="button" className="icon-btn" onClick={onClose} aria-label="Close" title="Close (Esc)">
            <CloseIcon />
          </button>
          <div className="viewer-title">
            <span className="viewer-name">{item.name}</span>
            <span className="viewer-counter">
              {index + 1} of {items.length}
              {hasMore ? '+' : ''}
            </span>
          </div>
          <div className="viewer-actions">
            <button
              type="button"
              className={`icon-btn${item.starred ? ' is-starred' : ''}`}
              onClick={() => onToggleStar(item)}
              aria-label={item.starred ? 'Unstar' : 'Star'}
              aria-pressed={item.starred}
              title={item.starred ? 'Unstar (S)' : 'Star (S)'}
            >
              <StarIcon filled={item.starred} />
            </button>
            {fullscreenSupported && (
              <button
                type="button"
                className="icon-btn"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
                title={isFullscreen ? 'Exit full screen (F)' : 'Full screen (F)'}
              >
                {isFullscreen ? <MinimizeIcon /> : <MaximizeIcon />}
              </button>
            )}
            <a
              ref={downloadRef}
              className="icon-btn"
              href={originalUrl(item, true)}
              download={item.name}
              aria-label="Download original"
              title="Download original (D)"
            >
              <DownloadIcon />
            </a>
            <button
              type="button"
              className="icon-btn"
              onClick={() => onDelete(item)}
              disabled={!canDelete}
              aria-label="Move to trash"
              title={canDelete ? 'Move to trash (Delete)' : DELETE_UNAVAILABLE_HINT}
            >
              <TrashIcon />
            </button>
            <button
              type="button"
              className={`icon-btn${infoOpen ? ' is-active' : ''}`}
              onClick={onToggleInfo}
              aria-label="Details"
              aria-pressed={infoOpen}
              title="Details (I)"
            >
              <InfoIcon />
            </button>
          </div>
        </div>
      </div>

      {infoOpen && <MetadataPanel item={item} onClose={onToggleInfo} onFilter={onFilter} />}
    </div>
  );
}

function ImageStage({ item }: { item: MediaItem }) {
  const [loaded, setLoaded] = useState(false);
  const [usePreview, setUsePreview] = useState(false);
  // Formats the browser can't decode (HEIC, TIFF…) fall back to Drive's large preview.
  const src = usePreview ? thumbnailUrl(item, 2048) : originalUrl(item);

  return (
    <div className="viewer-media">
      {!loaded && <img className="viewer-img viewer-placeholder" src={thumbnailUrl(item, 768)} alt="" aria-hidden="true" />}
      <img
        key={src}
        className={`viewer-img${loaded ? ' is-loaded' : ''}`}
        src={src}
        alt={item.name}
        decoding="async"
        fetchPriority="high"
        draggable={false}
        onLoad={() => setLoaded(true)}
        onError={() => {
          if (!usePreview) {
            setUsePreview(true);
            setLoaded(false);
          }
        }}
      />
      {!loaded && (
        <div className="viewer-loading" role="status" aria-label="Loading">
          <span className="spinner" />
        </div>
      )}
      {usePreview && loaded && <div className="viewer-note">Showing a preview: this format can't be displayed in the browser.</div>}
    </div>
  );
}

function VideoStage({ item }: { item: MediaItem }) {
  return (
    <div className="viewer-media">
      <video
        className="viewer-video"
        src={originalUrl(item)}
        poster={item.hasThumbnail ? thumbnailUrl(item, 1536) : undefined}
        controls
        autoPlay
        playsInline
        preload="metadata"
      />
    </div>
  );
}
