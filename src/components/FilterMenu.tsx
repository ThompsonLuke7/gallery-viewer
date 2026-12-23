import { useEffect, useId, useRef, useState } from 'react';
import type { FacetCount, MediaTypeFilter } from '../types';
import { CloseIcon, FilterIcon, SearchIcon } from './Icons';

const TYPE_OPTIONS: Array<{ value: MediaTypeFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'image', label: 'Images' },
  { value: 'video', label: 'Videos' },
];
/** Show a search box once the lists get longer than this. */
const SEARCH_THRESHOLD = 10;

interface FilterMenuProps {
  type: MediaTypeFilter;
  onTypeChange: (value: MediaTypeFilter) => void;
  model: string | null;
  onModelChange: (value: string | null) => void;
  lora: string | null;
  onLoraChange: (value: string | null) => void;
  /** null until the first summary arrives. */
  models: FacetCount[] | null;
  loras: FacetCount[] | null;
  /** True while the lists belong to a previous view and new ones are loading. */
  stale: boolean;
  /** Sidecars the server is still reading in the background, else null. */
  scanRemaining: number | null;
}

/** Toolbar button + popover for the type, model and LoRA filters. */
export function FilterMenu({
  type,
  onTypeChange,
  model,
  onModelChange,
  lora,
  onLoraChange,
  models,
  loras,
  stale,
  scanRemaining,
}: FilterMenuProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const active = (type !== 'all' ? 1 : 0) + (model !== null ? 1 : 0) + (lora !== null ? 1 : 0);
  const showSearch = (models?.length ?? 0) + (loras?.length ?? 0) > SEARCH_THRESHOLD;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element;
      if (rootRef.current?.contains(target)) return;
      setOpen(false);
      // A click on the gallery only dismisses the menu instead of also opening a file.
      if (target.closest?.('.main')) {
        const swallow = (click: MouseEvent) => {
          click.preventDefault();
          click.stopPropagation();
        };
        window.addEventListener('click', swallow, { capture: true, once: true });
        window.addEventListener(
          'pointerup',
          () => window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0),
          { once: true },
        );
      }
    };
    // Esc closes it wherever focus is (the toggle button keeps focus after a click).
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    // Move focus into the menu (not the search box, which would open a phone's keyboard).
    popoverRef.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  const clearAll = () => {
    onTypeChange('all');
    onModelChange(null);
    onLoraChange(null);
  };

  return (
    <div className="filter-menu" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className={`icon-btn${active > 0 ? ' is-filtering' : ''}`}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={active > 0 ? `Filters (${active} active)` : 'Filters'}
        title="Filter by type, model or LoRA"
      >
        <FilterIcon />
        {active > 0 && <span className="filter-badge">{active}</span>}
      </button>

      {open && (
        <div ref={popoverRef} id={popoverId} className="filter-popover" role="dialog" aria-label="Filters" tabIndex={-1}>
          <div className="filter-popover-head">
            <span>Filters</span>
            {active > 0 && (
              <button type="button" className="btn btn-ghost btn-small" onClick={clearAll}>
                Clear all
              </button>
            )}
            <button type="button" className="icon-btn icon-btn-small" onClick={close} aria-label="Close filters">
              <CloseIcon size={16} />
            </button>
          </div>

          <section className="filter-section filter-type-section">
            <h3>Type</h3>
            <div className="segmented segmented-block" role="radiogroup" aria-label="Media type">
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
          </section>

          {showSearch && (
            <label className="filter-search">
              <SearchIcon size={16} />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Find a model or LoRA"
                aria-label="Find a model or LoRA"
                spellCheck={false}
                autoComplete="off"
              />
            </label>
          )}

          <FacetList
            title="Model"
            anyLabel="Any model"
            options={models}
            selected={model}
            onSelect={onModelChange}
            query={query}
            stale={stale}
          />
          <FacetList
            title="LoRA"
            anyLabel="Any LoRA"
            options={loras}
            selected={lora}
            onSelect={onLoraChange}
            query={query}
            stale={stale}
          />

          <p className="filter-footnote">
            {scanRemaining !== null ? (
              <>
                <span className="spinner spinner-small" /> Reading generation data… {scanRemaining.toLocaleString()}{' '}
                {scanRemaining === 1 ? 'file' : 'files'} left
              </>
            ) : (
              'Models and LoRAs come from the JSON file saved with each picture or video.'
            )}
          </p>
        </div>
      )}
    </div>
  );
}

interface FacetListProps {
  title: string;
  anyLabel: string;
  options: FacetCount[] | null;
  selected: string | null;
  onSelect: (value: string | null) => void;
  query: string;
  stale: boolean;
}

function FacetList({ title, anyLabel, options, selected, onSelect, query, stale }: FacetListProps) {
  const needle = query.trim().toLowerCase();
  const visible = (options ?? []).filter((option) => !needle || option.name.toLowerCase().includes(needle));

  return (
    <section className={`filter-section${stale ? ' is-stale' : ''}`}>
      <h3>{title}</h3>
      <div className="facet-list" role="radiogroup" aria-label={title}>
        <FacetOption label={anyLabel} checked={selected === null} onClick={() => onSelect(null)} />
        {visible.map((option) => (
          <FacetOption
            key={option.name}
            label={option.name}
            count={option.count}
            checked={selected === option.name}
            onClick={() => onSelect(selected === option.name ? null : option.name)}
          />
        ))}
        {options === null ? (
          <p className="facet-empty">
            <span className="spinner spinner-small" /> Loading…
          </p>
        ) : visible.length === 0 ? (
          <p className="facet-empty">{needle ? 'No matches.' : `No ${title} info in this view.`}</p>
        ) : null}
      </div>
    </section>
  );
}

function FacetOption({
  label,
  count,
  checked,
  onClick,
}: {
  label: string;
  count?: number;
  checked: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      className={`facet-option${checked ? ' is-checked' : ''}${count === 0 ? ' is-empty' : ''}`}
      onClick={onClick}
      title={label}
    >
      <span className="facet-radio" aria-hidden="true" />
      <span className="facet-label">{label}</span>
      {count !== undefined && <span className="facet-count">{count.toLocaleString()}</span>}
    </button>
  );
}
