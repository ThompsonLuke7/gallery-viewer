import { useCallback, useRef, useState } from 'react';

export interface ToastData {
  message: string;
  tone?: 'default' | 'error';
  action?: { label: string; onClick: () => void };
  /** Shows a spinner (work in progress). */
  busy?: boolean;
  /** Auto-dismiss delay in ms; null keeps the toast until it's replaced or dismissed. */
  duration?: number | null;
}

export interface Toast extends ToastData {
  id: number;
}

const MAX_TOASTS = 4;

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.filter((toast) => toast.id !== id));
  }, []);

  /** Shows a toast, or replaces the one with `replaceId` in place. Returns its id. */
  const show = useCallback((data: ToastData, replaceId?: number) => {
    const id = replaceId ?? nextId.current++;
    setToasts((list) => {
      const toast: Toast = { ...data, id };
      if (list.some((t) => t.id === id)) return list.map((t) => (t.id === id ? toast : t));
      return [...list, toast].slice(-MAX_TOASTS);
    });
    return id;
  }, []);

  return { toasts, show, dismiss };
}
