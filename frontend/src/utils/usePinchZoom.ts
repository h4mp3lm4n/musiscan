import { useEffect, useRef, type RefObject } from 'react';

export interface UsePinchZoomOptions {
  ref: RefObject<HTMLElement | null>;
  zoom: number;
  min: number;
  max: number;
  enabled?: boolean;
  /** Optional live preview callback during active pinch (e.g. CSS scale for heavy OSMD re-renders). */
  onLiveScale?: (scaleRatio: number) => void;
  /** Called continuously during pinch (if `commitOnEnd` is false) or once on `touchend` (if `commitOnEnd` is true). */
  onZoomChange: (nextZoom: number) => void;
  commitOnEnd?: boolean;
  /** Pass changing mount condition keys (e.g. `displayMode` or modal open boolean) so listeners bind when conditional elements mount. */
  rebindKey?: unknown;
}

/**
 * Element-scoped 2-finger pinch-to-zoom & Ctrl+wheel zoom handler.
 * Keeps global browser/WebView page chrome stationary while letting viewers zoom smoothly.
 */
export function usePinchZoom({
  ref,
  zoom,
  min,
  max,
  enabled = true,
  onLiveScale,
  onZoomChange,
  commitOnEnd = false,
  rebindKey,
}: UsePinchZoomOptions): void {
  const zoomRef = useRef(zoom);
  const enabledRef = useRef(enabled);
  const onZoomChangeRef = useRef(onZoomChange);
  const onLiveScaleRef = useRef(onLiveScale);
  const commitOnEndRef = useRef(commitOnEnd);

  zoomRef.current = zoom;
  enabledRef.current = enabled;
  onZoomChangeRef.current = onZoomChange;
  onLiveScaleRef.current = onLiveScale;
  commitOnEndRef.current = commitOnEnd;

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;

    let pinching = false;
    let startDist = 0;
    let startZoom = zoomRef.current;
    let pendingZoom = zoomRef.current;

    const clampRound = (val: number) =>
      Math.max(min, Math.min(max, Math.round(val * 100) / 100));

    const getTouchDist = (t: TouchList) =>
      Math.hypot(t[1].clientX - t[0].clientX, t[1].clientY - t[0].clientY);

    const onTouchStart = (e: TouchEvent) => {
      if (!enabledRef.current) return;
      if (e.touches.length === 2) {
        const dist = getTouchDist(e.touches);
        if (dist > 10) {
          pinching = true;
          startDist = dist;
          startZoom = zoomRef.current;
          pendingZoom = startZoom;
        }
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!pinching || !enabledRef.current || e.touches.length !== 2) return;
      e.preventDefault();
      const curDist = getTouchDist(e.touches);
      const rawNext = clampRound(startZoom * (curDist / startDist));
      pendingZoom = rawNext;
      if (commitOnEndRef.current) {
        onLiveScaleRef.current?.(rawNext / Math.max(0.1, startZoom));
      } else {
        onZoomChangeRef.current(rawNext);
      }
    };

    const finishPinch = (e: TouchEvent) => {
      if (!pinching || e.touches.length >= 2) return;
      pinching = false;
      if (commitOnEndRef.current) {
        onLiveScaleRef.current?.(1);
        if (Math.abs(pendingZoom - startZoom) >= 0.02) {
          onZoomChangeRef.current(pendingZoom);
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (!enabledRef.current || !e.ctrlKey) return;
      e.preventDefault();
      const next = clampRound(zoomRef.current * (e.deltaY < 0 ? 1.08 : 0.92));
      onZoomChangeRef.current(next);
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', finishPinch, { passive: true });
    el.addEventListener('touchcancel', finishPinch, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', finishPinch);
      el.removeEventListener('touchcancel', finishPinch);
      el.removeEventListener('wheel', onWheel);
    };
  }, [ref, min, max, enabled, rebindKey]);
}
