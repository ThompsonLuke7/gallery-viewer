import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fetchGeneration, originalUrl } from '../lib/api';
import { formatBytes, formatDate, formatDimensions, formatDuration } from '../lib/format';
import { fetchPngTextChunks, type PngTextEntry } from '../lib/png-metadata';
import type { GenerationResponse, MediaItem } from '../types';
import { CheckIcon, ChevronRightIcon, CloseIcon, CopyIcon, ExternalLinkIcon, FilterIcon } from './Icons';

export interface FilterPick {
  model?: string;
  lora?: string;
}

interface MetadataPanelProps {
  item: MediaItem;
  onClose: () => void;
  /** Show only files with this model / LoRA (closes the viewer). */
  onFilter: (pick: FilterPick) => void;
}

export function MetadataPanel({ item, onClose, onFilter }: MetadataPanelProps) {
  const [generation, setGeneration] = useState<{ id: string; found: boolean } | null>(null);
  const rows: Array<[string, ReactNode]> = [
    ['Folder', item.folderPath],
    ['Type', item.mimeType],
    ['Dimensions', formatDimensions(item.width, item.height)],
    ['Duration', item.kind === 'video' ? formatDuration(item.durationMs) : null],
    ['File size', formatBytes(item.size)],
    ['Created', formatDate(item.createdTime)],
    ['Modified', formatDate(item.modifiedTime)],
    ['Taken', formatDate(item.takenTime)],
    ['Camera', item.camera],
    ['Description', item.description],
    ['MD5', item.md5 ? <code>{item.md5}</code> : null],
  ];
  // Embedded PNG text is only worth reading (2 MB) when there's no JSON sidecar.
  const showPngText = item.mimeType === 'image/png' && generation?.id === item.id && !generation.found;

  return (
    <aside className="info-panel" aria-label="Details">
      <header className="info-header">
        <h2>Details</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close details" title="Close (I)">
          <CloseIcon size={18} />
        </button>
      </header>

      <div className="info-name">{item.name}</div>

      <GenerationDetails
        key={`${item.id}|${item.modifiedTime ?? ''}`}
        item={item}
        onFilter={onFilter}
        onResult={(found) => setGeneration({ id: item.id, found })}
      />

      <h3 className="info-subheading">File</h3>
      <dl className="info-list">
        {rows
          .filter(([, value]) => value !== null && value !== undefined && value !== '')
          .map(([label, value]) => (
            <Fragment key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </Fragment>
          ))}
      </dl>

      {item.webViewLink && (
        <a className="btn btn-block" href={item.webViewLink} target="_blank" rel="noreferrer noopener">
          <ExternalLinkIcon size={16} /> Open in Google Drive
        </a>
      )}

      {showPngText && <EmbeddedPngText key={item.id} url={originalUrl(item)} />}
    </aside>
  );
}

/* -------------------------------------------------------------------------------------------- */
/* Generation data from the JSON sidecar                                                         */
/* -------------------------------------------------------------------------------------------- */

type GenerationState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'done'; data: GenerationResponse };

function GenerationDetails({
  item,
  onFilter,
  onResult,
}: {
  item: MediaItem;
  onFilter: (pick: FilterPick) => void;
  onResult: (found: boolean) => void;
}) {
  const [state, setState] = useState<GenerationState>({ status: 'loading' });
  const latest = useRef({ item, onResult });
  useLayoutEffect(() => {
    latest.current = { item, onResult };
  });

  // Runs once: the parent keys this component by file version.
  useEffect(() => {
    let cancelled = false;
    const { item, onResult } = latest.current;
    fetchGeneration(item).then(
      (data) => {
        if (cancelled) return;
        setState({ status: 'done', data });
        onResult(data.generation !== null);
      },
      (err: unknown) => {
        if (cancelled) return;
        setState({ status: 'error', message: err instanceof Error ? err.message : 'Request failed.' });
        onResult(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.status === 'loading') {
    return (
      <section className="gen-card" aria-busy="true">
        <h3 className="gen-title">Generation</h3>
        <div className="gen-skeleton">
          {[60, 85, 100, 92, 70].map((w, i) => (
            <span key={i} className="skeleton-line" style={{ width: `${w}%` }} />
          ))}
        </div>
      </section>
    );
  }
  if (state.status === 'error') {
    return (
      <section className="gen-card">
        <h3 className="gen-title">Generation</h3>
        <p className="muted">Couldn't load the generation data: {state.message}</p>
      </section>
    );
  }

  const { generation, source, raw } = state.data;
  if (!generation) {
    return (
      <section className="gen-card is-empty">
        <h3 className="gen-title">Generation</h3>
        <p className="muted">No generation data: there's no JSON file for this {item.kind} in its folder.</p>
      </section>
    );
  }

  return (
    <section className="gen-card">
      <div className="gen-head">
        <h3 className="gen-title">Generation</h3>
        {source && (
          <span
            className="gen-source"
            title={source.shared ? `${source.name}: shared by every file of this job` : source.name}
          >
            {source.name}
          </span>
        )}
      </div>

      <dl className="gen-facts">
        {generation.model && (
          <>
            <dt>Model</dt>
            <dd>
              <button
                type="button"
                className="gen-model"
                onClick={() => onFilter({ model: generation.model! })}
                title="Show only files made with this model"
              >
                <span>{generation.model}</span>
                <FilterIcon size={13} />
              </button>
              {generation.checkpoint && <div className="gen-sub">{generation.checkpoint}</div>}
            </dd>
          </>
        )}
        <dt>LoRAs</dt>
        <dd>
          {generation.loras.length === 0 ? (
            <span className="muted">None</span>
          ) : (
            <div className="lora-chips">
              {generation.loras.map((lora) => (
                <button
                  key={lora.name}
                  type="button"
                  className="lora-chip"
                  onClick={() => onFilter({ lora: lora.name })}
                  title="Show only files made with this LoRA"
                >
                  <span className="lora-name">{lora.name}</span>
                  {lora.strength !== null && <span className="lora-strength">{lora.strength}</span>}
                </button>
              ))}
            </div>
          )}
        </dd>
      </dl>

      {generation.prompt && <TextBlock label="Prompt" text={generation.prompt} />}
      {generation.negativePrompt && <TextBlock label="Negative prompt" text={generation.negativePrompt} startCollapsed />}

      {generation.params.length > 0 && (
        <dl className="gen-params">
          {generation.params.map((param) => (
            <div key={param.label} className="gen-param">
              <dt>{param.label}</dt>
              <dd>{param.value}</dd>
            </div>
          ))}
          {generation.finishedAt && (
            <div className="gen-param">
              <dt>Finished</dt>
              <dd>{formatDate(generation.finishedAt)}</dd>
            </div>
          )}
        </dl>
      )}

      <RawJson raw={raw} />
    </section>
  );
}

const LONG_TEXT = 420;

function TextBlock({ label, text, startCollapsed = false }: { label: string; text: string; startCollapsed?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [hidden, setHidden] = useState(startCollapsed);
  const long = text.length > LONG_TEXT;

  return (
    <div className="gen-text">
      <div className="gen-text-head">
        <button
          type="button"
          className="gen-text-label"
          onClick={() => setHidden((value) => !value)}
          aria-expanded={!hidden}
        >
          <ChevronRightIcon size={12} className="gen-text-chevron" />
          {label}
        </button>
        <CopyButton text={text} label={label} />
      </div>
      {!hidden && (
        <>
          <p className={`gen-text-body${long && !expanded ? ' is-clamped' : ''}`}>{text}</p>
          {long && (
            <button type="button" className="gen-more" onClick={() => setExpanded((value) => !value)}>
              {expanded ? 'Show less' : 'Show all'}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function RawJson({ raw }: { raw: unknown }) {
  const pretty = useMemo(() => JSON.stringify(raw, null, 2) ?? '', [raw]);
  return (
    <details className="gen-entry gen-raw">
      <summary>
        <span>Raw JSON</span>
        <CopyButton text={pretty} label="raw JSON" />
      </summary>
      <pre>{pretty}</pre>
    </details>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="icon-btn icon-btn-small"
      onClick={(event) => {
        event.preventDefault();
        navigator.clipboard
          .writeText(text)
          .then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          })
          .catch(() => undefined);
      }}
      aria-label={`Copy ${label}`}
      title="Copy"
    >
      {copied ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
    </button>
  );
}

/* -------------------------------------------------------------------------------------------- */
/* Text embedded in PNGs (other tools: Automatic1111, ComfyUI…)                                  */
/* -------------------------------------------------------------------------------------------- */

const KEYWORD_LABELS: Record<string, string> = {
  parameters: 'Generation parameters',
  prompt: 'Prompt',
  workflow: 'Workflow',
  Description: 'Description',
  Comment: 'Comment',
  Software: 'Software',
};

function prettify(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      // not JSON
    }
  }
  return text;
}

function EmbeddedPngText({ url }: { url: string }) {
  const [state, setState] = useState<{ status: 'loading' | 'done' | 'error'; entries: PngTextEntry[] }>({
    status: 'loading',
    entries: [],
  });

  useEffect(() => {
    const controller = new AbortController();
    fetchPngTextChunks(url, controller.signal)
      .then((entries) => setState({ status: 'done', entries }))
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: 'error', entries: [] });
      });
    return () => controller.abort();
  }, [url]);

  // Nothing to add when the PNG has no text either.
  if (state.status !== 'loading' && state.entries.length === 0) return null;

  return (
    <section className="gen-section">
      <h3>Embedded data</h3>
      {state.status === 'loading' && (
        <p className="muted">
          <span className="spinner spinner-small" /> Reading PNG metadata…
        </p>
      )}
      {state.entries.map((entry, i) => (
        <TextEntry key={`${entry.keyword}-${i}`} entry={entry} />
      ))}
    </section>
  );
}

function TextEntry({ entry }: { entry: PngTextEntry }) {
  const pretty = useMemo(() => prettify(entry.text), [entry.text]);
  const collapsed = entry.keyword === 'workflow' || pretty.length > 2000;

  return (
    <details className="gen-entry" open={!collapsed}>
      <summary>
        <span>{KEYWORD_LABELS[entry.keyword] ?? entry.keyword}</span>
        <CopyButton text={entry.text} label={entry.keyword} />
      </summary>
      <pre>{pretty}</pre>
    </details>
  );
}
