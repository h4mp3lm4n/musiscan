import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

export type DockZone = 'left' | 'right' | 'top' | 'bottom' | 'floating';
export type DockBarId = 'editor-main' | 'editor-ink' | 'editor-chord' | 'editor-lyric';

export interface BarDockItemState {
  zone: DockZone;
  /** 0 = primary outer track (closest to screen edge), 1 = secondary parallel stacked track */
  lane: 0 | 1;
  /** Inline sort order within the same (zone, lane) */
  order: number;
  floatX: number;
  floatY: number;
}

export interface SnapTarget {
  zone: DockZone;
  lane: 0 | 1;
  order: number;
  floatX: number;
  floatY: number;
  previewRect?: { left: number; top: number; width: number; height: number };
}

type DockLayoutMap = Record<DockBarId, BarDockItemState>;

const LAYOUT_STORAGE_KEY = 'musiscan_toolbar_dock_layout_v2';
const LEGACY_DOCK_KEY = 'musiscan_editor_dock_v1';
const LEGACY_FLOAT_KEY = 'musiscan_editor_float_pos_v1';
const LEGACY_INK_POS_KEY = 'musiscan_ink_hud_pos_v1';
const STACK_GAP = 8;

const DEFAULT_SIZES: Record<DockBarId, { w: number; h: number }> = {
  'editor-main': { w: 46, h: 410 },
  'editor-ink': { w: 320, h: 42 },
  'editor-chord': { w: 440, h: 280 },
  'editor-lyric': { w: 420, h: 120 },
};

function isWidePanel(id: DockBarId): boolean {
  return id === 'editor-chord' || id === 'editor-lyric';
}

function getViewport(): { vw: number; vh: number } {
  if (typeof window === 'undefined') return { vw: 1024, vh: 768 };
  return { vw: window.innerWidth, vh: window.innerHeight };
}

function clampFloat(x: number, y: number, w = 260, h = 48): { x: number; y: number } {
  const { vw, vh } = getViewport();
  const effW = Math.min(w, Math.max(44, vw - 16));
  const effH = Math.min(h, Math.max(44, vh - 72));
  return {
    x: Math.max(8, Math.min(Math.max(8, vw - effW - 8), Math.round(x))),
    y: Math.max(56, Math.min(Math.max(56, vh - effH - 12), Math.round(y))),
  };
}

function defaultLayout(): DockLayoutMap {
  const { vw, vh } = getViewport();
  return {
    'editor-main': {
      zone: 'right',
      lane: 0,
      order: 0,
      floatX: Math.max(12, vw - 360),
      floatY: Math.max(88, Math.round(vh * 0.22)),
    },
    'editor-ink': {
      zone: 'bottom',
      lane: 0,
      order: 1,
      floatX: Math.max(12, Math.round((vw - 320) / 2)),
      floatY: Math.max(88, vh - 170),
    },
    'editor-chord': {
      zone: 'floating',
      lane: 0,
      order: 2,
      floatX: 16,
      floatY: Math.max(72, vh - 380),
    },
    'editor-lyric': {
      zone: 'floating',
      lane: 0,
      order: 3,
      floatX: 16,
      floatY: Math.max(72, vh - 210),
    },
  };
}

function isValidZone(z: unknown): z is DockZone {
  return z === 'left' || z === 'right' || z === 'top' || z === 'bottom' || z === 'floating';
}

function loadInitialLayout(): DockLayoutMap {
  const base = defaultLayout();
  if (typeof window === 'undefined') return base;
  try {
    const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<DockBarId, Partial<BarDockItemState>>>;
      for (const id of Object.keys(base) as DockBarId[]) {
        const item = parsed[id];
        if (!item) continue;
        base[id] = {
          zone: isValidZone(item.zone) ? item.zone : base[id].zone,
          lane: item.lane === 1 ? 1 : 0,
          order: typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : base[id].order,
          floatX: typeof item.floatX === 'number' && Number.isFinite(item.floatX) ? item.floatX : base[id].floatX,
          floatY: typeof item.floatY === 'number' && Number.isFinite(item.floatY) ? item.floatY : base[id].floatY,
        };
      }
      return base;
    }

    // One-time migration from v1 legacy keys
    const legacyDock = window.localStorage.getItem(LEGACY_DOCK_KEY);
    if (isValidZone(legacyDock)) {
      base['editor-main'].zone = legacyDock;
    }
    const legacyFloat = window.localStorage.getItem(LEGACY_FLOAT_KEY);
    if (legacyFloat) {
      const p = JSON.parse(legacyFloat) as { x?: number; y?: number };
      if (typeof p.x === 'number' && typeof p.y === 'number') {
        base['editor-main'].floatX = p.x;
        base['editor-main'].floatY = p.y;
      }
    }
    const legacyInk = window.localStorage.getItem(LEGACY_INK_POS_KEY);
    if (legacyInk) {
      const p = JSON.parse(legacyInk) as { x?: number; y?: number };
      if (typeof p.x === 'number' && typeof p.y === 'number') {
        base['editor-ink'].zone = 'floating';
        base['editor-ink'].floatX = p.x;
        base['editor-ink'].floatY = p.y;
      }
    }
  } catch {
    // ignore storage errors
  }
  return base;
}

// ---------- Lightweight singleton store ----------
let layoutState: DockLayoutMap = loadInitialLayout();
const activeBars = new Set<DockBarId>();
const barSizes: Record<DockBarId, { w: number; h: number }> = {
  'editor-main': { ...DEFAULT_SIZES['editor-main'] },
  'editor-ink': { ...DEFAULT_SIZES['editor-ink'] },
  'editor-chord': { ...DEFAULT_SIZES['editor-chord'] },
  'editor-lyric': { ...DEFAULT_SIZES['editor-lyric'] },
};
let activeSnapPreview: { barId: DockBarId; target: SnapTarget } | null = null;
let chromeHiddenGlobal = false;
let versionCounter = 0;
const listeners = new Set<() => void>();

function emit(): void {
  versionCounter++;
  listeners.forEach((fn) => fn());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): number {
  return versionCounter;
}

function persistLayout(): void {
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layoutState));
    // Keep legacy key synced for backwards compatibility
    window.localStorage.setItem(LEGACY_DOCK_KEY, layoutState['editor-main'].zone);
  } catch {
    // ignore
  }
}

export function setToolbarChromeHidden(hidden: boolean): void {
  if (chromeHiddenGlobal === hidden) return;
  chromeHiddenGlobal = hidden;
  emit();
}

export function setBarActive(id: DockBarId, active: boolean): void {
  const has = activeBars.has(id);
  if (active && !has) {
    activeBars.add(id);
    emit();
  } else if (!active && has) {
    activeBars.delete(id);
    if (activeSnapPreview?.barId === id) {
      activeSnapPreview = null;
    }
    emit();
  }
}

export function reportBarSize(id: DockBarId, w: number, h: number): void {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 16 || h < 16) return;
  const prev = barSizes[id];
  if (Math.abs(prev.w - w) < 2 && Math.abs(prev.h - h) < 2) return;
  barSizes[id] = { w: Math.round(w), h: Math.round(h) };
  emit();
}

export function getBarDockState(id: DockBarId): BarDockItemState {
  return layoutState[id];
}

export function setBarZone(id: DockBarId, zone: DockZone): void {
  const cur = layoutState[id];
  let order = cur.order;
  if (zone !== 'floating') {
    const others = (Array.from(activeBars) as DockBarId[]).filter(
      (oid) => oid !== id && layoutState[oid].zone === zone && layoutState[oid].lane === 0
    );
    const maxOrder = others.reduce((mx, oid) => Math.max(mx, layoutState[oid].order), -1);
    order = maxOrder + 1;
  }
  const sz = barSizes[id] ?? DEFAULT_SIZES[id];
  const clamped = clampFloat(cur.floatX, cur.floatY, sz.w, sz.h);
  layoutState = {
    ...layoutState,
    [id]: {
      ...cur,
      zone,
      lane: 0,
      order,
      floatX: clamped.x,
      floatY: clamped.y,
    },
  };
  persistLayout();
  emit();
}

export function commitBarSnap(id: DockBarId, target: SnapTarget): void {
  const prev = layoutState[id];
  const sz = barSizes[id] ?? DEFAULT_SIZES[id];
  const clamped = clampFloat(target.floatX, target.floatY, sz.w, sz.h);

  // Normalize sibling orders inside the destination (zone, lane) so inline order sticks predictably
  const nextMap: DockLayoutMap = { ...layoutState };
  if (target.zone !== 'floating') {
    const siblings = (Array.from(activeBars) as DockBarId[])
      .filter(
        (oid) =>
          oid !== id &&
          layoutState[oid].zone === target.zone &&
          layoutState[oid].lane === target.lane
      )
      .sort((a, b) => layoutState[a].order - layoutState[b].order);
    const insertAt = Math.max(0, Math.min(siblings.length, target.order));
    siblings.splice(insertAt, 0, id);
    siblings.forEach((sid, idx) => {
      nextMap[sid] = {
        ...nextMap[sid],
        zone: target.zone,
        lane: target.lane,
        order: idx,
      };
    });
  } else {
    nextMap[id] = {
      ...prev,
      zone: 'floating',
      lane: 0,
      floatX: clamped.x,
      floatY: clamped.y,
    };
  }
  layoutState = nextMap;
  activeSnapPreview = null;
  persistLayout();
  emit();
}

export function setBarFloatingPos(id: DockBarId, x: number, y: number): void {
  const sz = barSizes[id] ?? DEFAULT_SIZES[id];
  const clamped = clampFloat(x, y, sz.w, sz.h);
  layoutState = {
    ...layoutState,
    [id]: {
      ...layoutState[id],
      zone: 'floating',
      lane: 0,
      floatX: clamped.x,
      floatY: clamped.y,
    },
  };
  emit();
}

export function setActiveSnapPreview(barId: DockBarId, target: SnapTarget | null): void {
  if (!target || target.zone === 'floating') {
    if (activeSnapPreview !== null) {
      activeSnapPreview = null;
      emit();
    }
    return;
  }
  activeSnapPreview = { barId, target };
  emit();
}

function getSafeOffsets(): { top: number; bottom: number; edge: number } {
  const { vw } = getViewport();
  const isNarrow = vw < 560;
  const top = isNarrow ? 58 : 64;
  const bottom = chromeHiddenGlobal ? 14 : isNarrow ? 88 : 94;
  const edge = 8;
  return { top, bottom, edge };
}

function getEffectiveSizeForZone(id: DockBarId, zone: DockZone): { w: number; h: number } {
  const raw = barSizes[id] ?? DEFAULT_SIZES[id];
  if (isWidePanel(id)) return raw;
  const wantVert = zone === 'left' || zone === 'right';
  const currentlyVert = raw.h > raw.w * 1.15;
  if (wantVert !== currentlyVert && raw.w > 24 && raw.h > 24) {
    // Estimate rotated footprint for crisp snap preview before DOM flips orientation
    return { w: Math.max(42, Math.min(54, raw.h)), h: Math.max(120, Math.min(440, raw.w)) };
  }
  return raw;
}

function getBarsInZone(zone: DockZone, lane: 0 | 1, excludeId?: DockBarId): DockBarId[] {
  return (Array.from(activeBars) as DockBarId[])
    .filter(
      (id) =>
        id !== excludeId &&
        layoutState[id].zone === zone &&
        layoutState[id].lane === lane
    )
    .sort((a, b) => layoutState[a].order - layoutState[b].order);
}

/** Computes exact pixel position for every active bar inside a docked edge (supports inline & 2-lane stacking). */
function layoutZoneRects(
  zone: Exclude<DockZone, 'floating'>
): Map<DockBarId, { left: number; top: number; width: number; height: number }> {
  const { vw, vh } = getViewport();
  const { top: topMargin, bottom: bottomMargin, edge } = getSafeOffsets();
  const out = new Map<DockBarId, { left: number; top: number; width: number; height: number }>();

  const lanes: Array<0 | 1> = [0, 1];

  if (zone === 'top' || zone === 'bottom') {
    let laneOffset = zone === 'top' ? topMargin : vh - bottomMargin;
    for (const lane of lanes) {
      const ids = getBarsInZone(zone, lane);
      if (ids.length === 0) continue;

      // Wrap into horizontal sub-rows if total width exceeds viewport
      const rows: DockBarId[][] = [];
      let curRow: DockBarId[] = [];
      let curRowW = 0;
      const maxRowW = Math.max(160, vw - 16);
      for (const id of ids) {
        const sz = barSizes[id] ?? DEFAULT_SIZES[id];
        const w = Math.min(sz.w, maxRowW);
        if (curRow.length > 0 && curRowW + STACK_GAP + w > maxRowW) {
          rows.push(curRow);
          curRow = [id];
          curRowW = w;
        } else {
          curRowW += (curRow.length > 0 ? STACK_GAP : 0) + w;
          curRow.push(id);
        }
      }
      if (curRow.length > 0) rows.push(curRow);

      for (const row of rows) {
        const rowSizes = row.map((id) => {
          const sz = barSizes[id] ?? DEFAULT_SIZES[id];
          return { id, w: Math.min(sz.w, maxRowW), h: sz.h };
        });
        const totalW =
          rowSizes.reduce((acc, s) => acc + s.w, 0) + Math.max(0, rowSizes.length - 1) * STACK_GAP;
        const maxH = rowSizes.reduce((acc, s) => Math.max(acc, s.h), 0);
        let x = Math.max(8, Math.min(vw - totalW - 8, (vw - totalW) / 2));
        const y = zone === 'top' ? laneOffset : laneOffset - maxH;

        for (const s of rowSizes) {
          const itemY = zone === 'top' ? y : y + (maxH - s.h);
          out.set(s.id, {
            left: Math.round(x),
            top: Math.round(Math.max(48, itemY)),
            width: s.w,
            height: s.h,
          });
          x += s.w + STACK_GAP;
        }
        laneOffset = zone === 'top' ? laneOffset + maxH + STACK_GAP : laneOffset - maxH - STACK_GAP;
      }
    }
    return out;
  }

  // Vertical edges: 'left' | 'right'
  let laneOffset = zone === 'left' ? edge : vw - edge;
  const availH = Math.max(120, vh - topMargin - bottomMargin);
  for (const lane of lanes) {
    const ids = getBarsInZone(zone, lane);
    if (ids.length === 0) continue;

    const colSizes = ids.map((id) => {
      const sz = barSizes[id] ?? DEFAULT_SIZES[id];
      return { id, w: sz.w, h: Math.min(sz.h, availH) };
    });
    const totalH =
      colSizes.reduce((acc, s) => acc + s.h, 0) + Math.max(0, colSizes.length - 1) * STACK_GAP;
    const maxW = colSizes.reduce((acc, s) => Math.max(acc, s.w), 0);
    let y = Math.max(topMargin, Math.min(vh - bottomMargin - totalH, topMargin + (availH - totalH) / 2));
    const x = zone === 'left' ? laneOffset : laneOffset - maxW;

    for (const s of colSizes) {
      const itemX = zone === 'left' ? x : x + (maxW - s.w);
      out.set(s.id, {
        left: Math.round(Math.max(6, Math.min(vw - s.w - 6, itemX))),
        top: Math.round(y),
        width: s.w,
        height: s.h,
      });
      y += s.h + STACK_GAP;
    }
    laneOffset = zone === 'left' ? laneOffset + maxW + STACK_GAP : laneOffset - maxW - STACK_GAP;
  }
  return out;
}

/**
 * Returns the outer edge clearance in pixels for left/right docked flyouts so they never cover
 * an adjacent `lane: 1` stacked sibling toolbar.
 */
export function getZoneOuterOffset(zone: DockZone): number {
  if (zone !== 'left' && zone !== 'right') return 0;
  const rects = layoutZoneRects(zone);
  if (rects.size === 0) return 0;
  const { vw } = getViewport();
  if (zone === 'left') {
    let maxRight = 0;
    for (const r of rects.values()) maxRight = Math.max(maxRight, r.left + r.width);
    return maxRight;
  }
  let minLeft = vw;
  for (const r of rects.values()) minLeft = Math.min(minLeft, r.left);
  return vw - minLeft;
}

export function computeDockedBarStyle(id: DockBarId): React.CSSProperties {
  const st = layoutState[id];
  if (st.zone === 'floating') {
    const sz = barSizes[id] ?? DEFAULT_SIZES[id];
    const clamped = clampFloat(st.floatX, st.floatY, sz.w, sz.h);
    return {
      left: `${clamped.x}px`,
      top: `${clamped.y}px`,
      right: 'auto',
      bottom: 'auto',
      transform: 'none',
    };
  }
  const rect = layoutZoneRects(st.zone).get(id);
  if (!rect) {
    return {
      left: `${st.floatX}px`,
      top: `${st.floatY}px`,
      right: 'auto',
      bottom: 'auto',
      transform: 'none',
    };
  }
  return {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    right: 'auto',
    bottom: 'auto',
    transform: 'none',
  };
}

/**
 * Magnetic Drag & Snap resolver:
 * - Outer screen bands snap inline (`lane: 0`), computing `order` from pointer position relative
 *   to existing sibling bars on that edge (`[Main Editor] [Handwriting]`).
 * - Inner bands (when another active bar is already on that edge) snap to `lane: 1` (parallel row/column).
 * - Everywhere else stays freely floating.
 */
export function resolveDragSnap(
  barId: DockBarId,
  clientX: number,
  clientY: number,
  barW: number,
  barH: number
): SnapTarget {
  const { vw, vh } = getViewport();
  const { top: topMargin, bottom: bottomMargin, edge } = getSafeOffsets();
  const clamped = clampFloat(clientX - barW / 2, clientY - barH / 2, barW, barH);

  const distLeft = clientX;
  const distRight = vw - clientX;
  const distTop = clientY;
  const distBottom = vh - clientY;

  const hasOtherOn = (z: Exclude<DockZone, 'floating'>): boolean =>
    getBarsInZone(z, 0, barId).length > 0;

  let zone: DockZone = 'floating';
  let lane: 0 | 1 = 0;

  if (distLeft <= 46) {
    zone = 'left';
    lane = 0;
  } else if (distRight <= 46) {
    zone = 'right';
    lane = 0;
  } else if (distTop <= 82) {
    zone = 'top';
    lane = 0;
  } else if (distBottom <= 104) {
    zone = 'bottom';
    lane = 0;
  } else if (distLeft <= 98 && hasOtherOn('left')) {
    zone = 'left';
    lane = 1;
  } else if (distRight <= 98 && hasOtherOn('right')) {
    zone = 'right';
    lane = 1;
  } else if (distTop <= 138 && hasOtherOn('top')) {
    zone = 'top';
    lane = 1;
  } else if (distBottom <= 158 && hasOtherOn('bottom')) {
    zone = 'bottom';
    lane = 1;
  }

  if (zone === 'floating') {
    return {
      zone: 'floating',
      lane: 0,
      order: 0,
      floatX: clamped.x,
      floatY: clamped.y,
    };
  }

  const existingRects = layoutZoneRects(zone);
  const siblings = getBarsInZone(zone, lane, barId);
  let order = siblings.length;
  for (let i = 0; i < siblings.length; i++) {
    const r = existingRects.get(siblings[i]);
    if (!r) continue;
    const mid = zone === 'top' || zone === 'bottom' ? r.left + r.width / 2 : r.top + r.height / 2;
    const cursor = zone === 'top' || zone === 'bottom' ? clientX : clientY;
    if (cursor < mid) {
      order = i;
      break;
    }
  }

  // Build crisp preview rectangle matching the target zone + lane
  const est = getEffectiveSizeForZone(barId, zone);
  const prevW = est.w;
  const prevH = est.h;
  let previewRect = { left: clamped.x, top: clamped.y, width: prevW, height: prevH };
  const lane0Siblings = getBarsInZone(zone, 0, barId);
  const lane0Thickness = lane0Siblings.reduce((mx, sid) => {
    const r = existingRects.get(sid);
    if (!r) return mx;
    return Math.max(mx, zone === 'top' || zone === 'bottom' ? r.height : r.width);
  }, 44);

  if (zone === 'left') {
    const px = lane === 0 ? edge : edge + lane0Thickness + STACK_GAP;
    let py = Math.round(Math.max(topMargin, Math.min(vh - bottomMargin - prevH, clientY - prevH / 2)));
    if (lane === 0 && siblings.length > 0) {
      const refR = existingRects.get(siblings[Math.min(order, siblings.length - 1)]);
      if (refR) py = order < siblings.length ? Math.max(topMargin, refR.top - prevH - STACK_GAP) : Math.min(vh - bottomMargin - prevH, refR.top + refR.height + STACK_GAP);
    }
    previewRect = { left: px, top: py, width: prevW, height: prevH };
  } else if (zone === 'right') {
    const px = lane === 0 ? vw - edge - prevW : vw - edge - lane0Thickness - STACK_GAP - prevW;
    let py = Math.round(Math.max(topMargin, Math.min(vh - bottomMargin - prevH, clientY - prevH / 2)));
    if (lane === 0 && siblings.length > 0) {
      const refR = existingRects.get(siblings[Math.min(order, siblings.length - 1)]);
      if (refR) py = order < siblings.length ? Math.max(topMargin, refR.top - prevH - STACK_GAP) : Math.min(vh - bottomMargin - prevH, refR.top + refR.height + STACK_GAP);
    }
    previewRect = { left: px, top: py, width: prevW, height: prevH };
  } else if (zone === 'top') {
    const py = lane === 0 ? topMargin : topMargin + lane0Thickness + STACK_GAP;
    let px = Math.round(Math.max(8, Math.min(vw - prevW - 8, (vw - prevW) / 2)));
    if (lane === 0 && siblings.length > 0) {
      const refR = existingRects.get(siblings[Math.min(order, siblings.length - 1)]);
      if (refR) px = order < siblings.length ? Math.max(8, refR.left - prevW - STACK_GAP) : Math.min(vw - prevW - 8, refR.left + refR.width + STACK_GAP);
    }
    previewRect = { left: px, top: py, width: prevW, height: prevH };
  } else if (zone === 'bottom') {
    const py =
      lane === 0
        ? vh - bottomMargin - prevH
        : vh - bottomMargin - lane0Thickness - STACK_GAP - prevH;
    let px = Math.round(Math.max(8, Math.min(vw - prevW - 8, (vw - prevW) / 2)));
    if (lane === 0 && siblings.length > 0) {
      const refR = existingRects.get(siblings[Math.min(order, siblings.length - 1)]);
      if (refR) px = order < siblings.length ? Math.max(8, refR.left - prevW - STACK_GAP) : Math.min(vw - prevW - 8, refR.left + refR.width + STACK_GAP);
    }
    previewRect = { left: px, top: py, width: prevW, height: prevH };
  }

  return {
    zone,
    lane,
    order,
    floatX: clamped.x,
    floatY: clamped.y,
    previewRect,
  };
}

export function useToolbarDock(id: DockBarId, active = true) {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const [vwTick, setVwTick] = useState(0);

  useEffect(() => {
    setBarActive(id, active);
    return () => {
      if (active) setBarActive(id, false);
    };
  }, [id, active]);

  useEffect(() => {
    const onResize = () => setVwTick((v) => v + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  void vwTick;
  const dockState = layoutState[id];
  const style = computeDockedBarStyle(id);

  const observeElement = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      reportBarSize(id, r.width, r.height);
    },
    [id]
  );

  return {
    dockState,
    style,
    isVertical: !isWidePanel(id) && (dockState.zone === 'left' || dockState.zone === 'right'),
    observeElement,
    setZone: (zone: DockZone) => setBarZone(id, zone),
    setFloatingPos: (x: number, y: number) => setBarFloatingPos(id, x, y),
    commitSnap: (target: SnapTarget) => commitBarSnap(id, target),
    setSnapPreview: (target: SnapTarget | null) => setActiveSnapPreview(id, target),
  };
}

export const ToolbarSnapPreview: React.FC = () => {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  if (!activeSnapPreview?.target.previewRect || typeof document === 'undefined') return null;
  const { left, top, width, height } = activeSnapPreview.target.previewRect;
  const isStack = activeSnapPreview.target.lane === 1;
  return createPortal(
    React.createElement('div', {
      className: `toolbar-snap-preview${isStack ? ' is-stack' : ''}`,
      style: { left, top, width, height },
      'aria-hidden': 'true',
    }),
    document.body
  );
};
