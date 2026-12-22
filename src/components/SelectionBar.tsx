import { CloseIcon, StarIcon, TrashIcon } from './Icons';

interface SelectionBarProps {
  count: number;
  loadedCount: number;
  hasMore: boolean;
  allStarred: boolean;
  canDelete: boolean;
  deleteHint: string;
  onClear: () => void;
  onSelectAll: () => void;
  onStar: (starred: boolean) => void;
  onDelete: () => void;
}

/** Replaces the top bar while items are selected. */
export function SelectionBar({
  count,
  loadedCount,
  hasMore,
  allStarred,
  canDelete,
  deleteHint,
  onClear,
  onSelectAll,
  onStar,
  onDelete,
}: SelectionBarProps) {
  return (
    <header className="topbar selection-bar" role="toolbar" aria-label="Selected items">
      <button type="button" className="icon-btn" onClick={onClear} aria-label="Clear selection" title="Clear selection (Esc)">
        <CloseIcon />
      </button>
      <div className="selection-count" aria-live="polite">
        {count.toLocaleString()} selected
      </div>

      <div className="selection-actions">
        {count < loadedCount && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onSelectAll}
            title={hasMore ? 'Select every item loaded so far (Ctrl+A)' : 'Select all (Ctrl+A)'}
          >
            <span className="label-long">Select all{hasMore ? ' loaded' : ''}</span>
            <span className="label-short">All</span>
          </button>
        )}
        <button
          type="button"
          className="btn"
          onClick={() => onStar(!allStarred)}
          title={allStarred ? 'Unstar selected (S)' : 'Star selected (S)'}
        >
          <StarIcon size={18} filled={allStarred} />
          <span className="btn-label">{allStarred ? 'Unstar' : 'Star'}</span>
        </button>
        <button
          type="button"
          className="btn btn-danger"
          onClick={onDelete}
          disabled={!canDelete}
          title={canDelete ? 'Move selected to trash (Delete)' : deleteHint}
        >
          <TrashIcon size={18} />
          <span className="btn-label">Delete</span>
        </button>
      </div>
    </header>
  );
}
