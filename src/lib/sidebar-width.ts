export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 640;
export const SIDEBAR_DEFAULT = 264;
/** The gallery keeps at least this much room next to the sidebar. */
const MAIN_MIN = 360;

export function clampSidebarWidth(width: number): number {
  const viewport = typeof window === 'undefined' ? Infinity : window.innerWidth;
  const max = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, viewport - MAIN_MIN));
  return Math.round(Math.min(max, Math.max(SIDEBAR_MIN, width)));
}

/** The width lives in the --sidebar-w CSS variable, so dragging doesn't re-render React. */
export function applySidebarWidth(width: number): void {
  document.documentElement.style.setProperty('--sidebar-w', `${clampSidebarWidth(width)}px`);
}
