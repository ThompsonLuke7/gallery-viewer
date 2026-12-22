import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { originalUrl } from '../lib/api';
import { formatBytes, formatDate, formatDimensions, formatDuration } from '../lib/format';
import { fetchPngTextChunks, type PngTextEntry } from '../lib/png-metadata';
import type { MediaItem } from '../types';
import { CheckIcon, CloseIcon, CopyIcon, ExternalLinkIcon } from './Icons';

interface MetadataPanelProps {
  item: MediaItem;
  onClose: () => void;
}

export function MetadataPanel({ item, onClose }: MetadataPanelProps) {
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

  return (
    <aside className="info-panel" aria-label="Details">
      <header className="info-header">
        <h2>Details</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close details" title="Close (I)">
          <CloseIcon size={18} />
        </button>
      </header>

      <div className="info-name">{item.name}</div>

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

      {item.mimeType === 'image/png' && <GenerationData key={item.id} url={originalUrl(item)} />}
    </aside>
  );
}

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

function GenerationData({ url }: { url: string }) {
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

  return (
    <section className="gen-section">
      <h3>Embedded data</h3>
      {state.status === 'loading' && (
        <p className="muted">
          <span className="spinner spinner-small" /> Reading PNG metadata…
        </p>
      )}
      {state.status === 'error' && <p className="muted">Couldn't read embedded metadata.</p>}
      {state.status === 'done' && state.entries.length === 0 && (
        <p className="muted">No embedded text (prompts, parameters) found in this file.</p>
      )}
      {state.entries.map((entry, i) => (
        <TextEntry key={`${entry.keyword}-${i}`} entry={entry} />
      ))}
    </section>
  );
}

function TextEntry({ entry }: { entry: PngTextEntry }) {
  const pretty = useMemo(() => prettify(entry.text), [entry.text]);
  const [copied, setCopied] = useState(false);
  const collapsed = entry.keyword === 'workflow' || pretty.length > 2000;

  const copy = () => {
    navigator.clipboard
      .writeText(entry.text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  };

  return (
    <details className="gen-entry" open={!collapsed}>
      <summary>
        <span>{KEYWORD_LABELS[entry.keyword] ?? entry.keyword}</span>
        <button
          type="button"
          className="icon-btn icon-btn-small"
          onClick={(event) => {
            event.preventDefault();
            copy();
          }}
          aria-label={`Copy ${entry.keyword}`}
          title="Copy"
        >
          {copied ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
        </button>
      </summary>
      <pre>{pretty}</pre>
    </details>
  );
}
