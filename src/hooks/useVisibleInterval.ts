import { useEffect, useRef } from 'react';

/**
 * Calls `callback` every `delayMs` while the page is visible. Pauses in background tabs and
 * catches up immediately when the tab becomes visible again if a tick was missed.
 */
export function useVisibleInterval(callback: () => void, delayMs: number): void {
  const saved = useRef(callback);
  useEffect(() => {
    saved.current = callback;
  });

  useEffect(() => {
    let timer: number | undefined;
    let lastRun = Date.now();

    const tick = () => {
      lastRun = Date.now();
      saved.current();
    };
    const stop = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      stop();
      timer = window.setInterval(tick, delayMs);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (Date.now() - lastRun >= delayMs) tick();
        start();
      } else {
        stop();
      }
    };

    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [delayMs]);
}
