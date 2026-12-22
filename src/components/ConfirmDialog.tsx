import { useEffect, useRef, type ReactNode } from 'react';

interface ConfirmDialogProps {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  tone?: 'default' | 'danger';
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Modal confirmation built on <dialog> (focus trap, inert background, top layer above the viewer).
 * Key presses never reach the page's own shortcuts while it's open, and Esc only closes the dialog.
 */
export function ConfirmDialog({ title, children, confirmLabel, tone = 'default', onConfirm, onCancel }: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    onCancelRef.current = onCancel;
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    confirmRef.current?.focus();

    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCancelRef.current();
      } else if (!(event.target instanceof Node) || !dialog.contains(event.target)) {
        event.stopPropagation();
      }
    };
    // Keys pressed inside the dialog still do their default thing (Tab, Enter on a button), but
    // stop here so window-level shortcuts (viewer arrows, Delete, S…) don't fire underneath.
    const onDialogKeyDown = (event: KeyboardEvent) => event.stopPropagation();

    window.addEventListener('keydown', onWindowKeyDown, true);
    dialog.addEventListener('keydown', onDialogKeyDown);
    return () => {
      window.removeEventListener('keydown', onWindowKeyDown, true);
      dialog.removeEventListener('keydown', onDialogKeyDown);
      if (dialog.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="dialog"
      aria-labelledby="confirm-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onClick={(event) => {
        // A click on the dialog element itself (not its card) is a click on the backdrop.
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div className="dialog-card">
        <h2 id="confirm-dialog-title">{title}</h2>
        <div className="dialog-body">{children}</div>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={`btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
