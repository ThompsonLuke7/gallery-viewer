import { useEffect, useState } from 'react';
import type { Toast } from '../hooks/useToasts';
import { AlertIcon, CloseIcon } from './Icons';

const DEFAULT_DURATION_MS = 5000;
const ACTION_DURATION_MS = 9000;

interface ToasterProps {
  toasts: Toast[];
  onDismiss: (id: number) => void;
}

export function Toaster({ toasts, onDismiss }: ToasterProps) {
  return (
    <div className="toaster" role="region" aria-label="Notifications">
      <div className="toaster-list" aria-live="polite">
        {toasts.map((toast) => (
          <ToastView key={toast.id} toast={toast} onDismiss={onDismiss} />
        ))}
      </div>
    </div>
  );
}

function ToastView({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  const [paused, setPaused] = useState(false);
  const duration =
    toast.duration === undefined ? (toast.action ? ACTION_DURATION_MS : DEFAULT_DURATION_MS) : toast.duration;

  useEffect(() => {
    if (duration === null || paused) return;
    const timer = window.setTimeout(() => onDismiss(toast.id), duration);
    return () => window.clearTimeout(timer);
  }, [toast, duration, paused, onDismiss]);

  return (
    <div
      className={`toast${toast.tone === 'error' ? ' is-error' : ''}`}
      role={toast.tone === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {toast.busy && <span className="spinner spinner-small" aria-hidden="true" />}
      {toast.tone === 'error' && <AlertIcon size={18} className="toast-icon" />}
      <span className="toast-message">{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            toast.action?.onClick();
            onDismiss(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      )}
      {!toast.busy && (
        <button type="button" className="icon-btn icon-btn-small toast-close" onClick={() => onDismiss(toast.id)} aria-label="Dismiss">
          <CloseIcon size={16} />
        </button>
      )}
    </div>
  );
}
