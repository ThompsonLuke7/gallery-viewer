import type { ReactNode, RefObject } from 'react';
import type { MediaTypeFilter, SortKey } from '../types';
import { CloseIcon, GridLargeIcon, GridSmallIcon, Logo, MenuIcon, RefreshIcon, SearchIcon, StarIcon } from './Icons';

export const THUMB_MIN = 160;
export const THUMB_MAX = 480;

interface TopBarProps {
  searchRef: RefObject<HTMLInputElement | null>;
  search: string;
  onSearchChange: (value: string) => void;
  sort: SortKey;
  onSortChange: (value: SortKey) => void;
  type: MediaTypeFilter;
  onTypeChange: (value: MediaTypeFilter) => void;
  starredOnly: boolean;
  onStarredOnlyChange: (value: boolean) => void;
  thumbSize: number;
  onThumbSizeChange: (value: number) => void;
  onToggleSidebar: () => void;
  refreshing: boolean;
  onRefresh: () => void;
  /** The model / LoRA filter menu. */
  filters: ReactNode;
}

const TYPE_OPTIONS: Array<{ value: MediaTypeFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'image', label: 'Images' },
  { value: 'video', label: 'Videos' },
];

export function TopBar({
  searchRef,
  search,
  onSearchChange,
  sort,
  onSortChange,
  type,
  onTypeChange,
  starredOnly,
  onStarredOnlyChange,
  thumbSize,
  onThumbSizeChange,
  onToggleSidebar,
  refreshing,
  onRefresh,
  filters,
}: TopBarProps) {
  return (
    <header className="topbar">
      <button type="button" className="icon-btn" onClick={onToggleSidebar} aria-label="Toggle folders" title="Toggle folders">
        <MenuIcon />
      </button>

      <div className="brand">
        <Logo />
        <span className="brand-name">Cynolycus</span>
        <span className="brand-sub">Gallery</span>
      </div>

      <div className="search" role="search">
        <SearchIcon size={18} className="search-icon" />
        <input
          ref={searchRef}
          type="search"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              onSearchChange('');
              e.currentTarget.blur();
            }
          }}
          placeholder="Search by filename"
          aria-label="Search by filename"
          spellCheck={false}
          autoComplete="off"
        />
        {search ? (
          <button type="button" className="icon-btn icon-btn-small" onClick={() => onSearchChange('')} aria-label="Clear search">
            <CloseIcon size={16} />
          </button>
        ) : (
          <kbd className="search-hint" aria-hidden="true">/</kbd>
        )}
      </div>

      <div className="toolbar">
        <button
          type="button"
          className={`icon-btn${starredOnly ? ' is-starred-filter' : ''}`}
          onClick={() => onStarredOnlyChange(!starredOnly)}
          aria-pressed={starredOnly}
          aria-label="Show only starred"
          title={starredOnly ? 'Showing only starred: click to show everything' : 'Show only starred'}
        >
          <StarIcon filled={starredOnly} />
        </button>

        {filters}

        <div className="segmented" role="radiogroup" aria-label="Media type">
          {TYPE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={type === option.value}
              className={type === option.value ? 'is-active' : ''}
              onClick={() => onTypeChange(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>

        <label className="select">
          <span className="visually-hidden">Sort by</span>
          <select value={sort} onChange={(e) => onSortChange(e.target.value as SortKey)}>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="name">Filename</option>
          </select>
        </label>

        <label className="size-slider" title="Thumbnail size">
          <GridSmallIcon size={16} />
          <input
            type="range"
            min={THUMB_MIN}
            max={THUMB_MAX}
            step={10}
            value={thumbSize}
            onChange={(e) => onThumbSizeChange(Number(e.target.value))}
            aria-label="Thumbnail size"
          />
          <GridLargeIcon size={16} />
        </label>

        <button
          type="button"
          className={`icon-btn${refreshing ? ' is-spinning' : ''}`}
          onClick={onRefresh}
          aria-label="Refresh"
          title="Refresh"
        >
          <RefreshIcon />
        </button>
      </div>
    </header>
  );
}
