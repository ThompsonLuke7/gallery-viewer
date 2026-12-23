import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import {
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  applySidebarWidth,
  clampSidebarWidth,
} from '../lib/sidebar-width';

const KEY_STEP = 16;

interface SidebarResizerProps {
  width: number;
  /** Called once a drag (or key press) ends with the new width. */
  onChange: (width: number) => void;
}

/** Drag handle on the sidebar's right edge. Arrow keys resize too; double-click resets. */
export function SidebarResizer({ width, onChange }: SidebarResizerProps) {
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number; width: number } | null>(null);
  const current = clampSidebarWidth(width);

  const finish = () => {
    const state = drag.current;
    if (!state) return;
    drag.current = null;
    document.body.classList.remove('is-resizing-sidebar');
    onChange(state.width);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: current, width: current };
    document.body.classList.add('is-resizing-sidebar');
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    state.width = clampSidebarWidth(state.startWidth + event.clientX - state.startX);
    applySidebarWidth(state.width);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? KEY_STEP * 3 : KEY_STEP;
    let next: number | null = null;
    if (event.key === 'ArrowLeft') next = current - step;
    else if (event.key === 'ArrowRight') next = current + step;
    else if (event.key === 'Home') next = SIDEBAR_MIN;
    else if (event.key === 'End') next = SIDEBAR_MAX;
    if (next === null) return;
    event.preventDefault();
    onChange(clampSidebarWidth(next));
  };

  return (
    <div
      className="sidebar-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize folders panel"
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      aria-valuenow={current}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={() => onChange(SIDEBAR_DEFAULT)}
      onKeyDown={onKeyDown}
    />
  );
}
