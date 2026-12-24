import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, Check, Copy, Trash2, Undo2, X } from 'lucide-react';
import {
  addSlurBetweenNotes,
  applyMixedBeamsToTargets,
  batchDeleteNotes,
  batchModifyNotes,
  duplicateNotes,
  getMeasureNoteSlots,
  groupNotesIntoSubdivision,
  insertMultiMeasureHairpin,
  insertNoteSmart,
  type ChordPlacementMode,
  type EditorAccidental,
  type EditorDots,
  type EditorDuration,
  type NotationInputMode,
  type NoteTarget,
} from '../utils/musicXmlEditor';
import {
  extractScoreGeometry,
  findNearestNoteHit,
  findNotesInMarquee,
  resolvePointerPlacement,
  type GhostPlacement,
  type MeasureStaffGeometry,
  type RenderedNoteHit,
  type ScoreGeometryMap,
} from '../utils/scoreGeometry';
import {
  detectScribbleDeleteStroke,
  recognizeDirectInk,
  type DirectInkAction,
  type InkStroke,
} from '../utils/directInkRecognizer';
import { t } from '../utils/i18n';
import type { UiLanguage } from '../utils/uiTheme';

export type InkCommitMode = 'measure-change' | 'manual' | 'auto-slow';

export interface EditorCursorTarget {
  measureNumber: number;
  beatOffset?: number;
}

export interface ScoreEditorCanvasOverlayProps {
  lang: UiLanguage;
  containerRef: React.RefObject<HTMLDivElement | null>;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
  osmdRef: React.RefObject<unknown>;
  xml: string;
  renderVersion: number;
  zoom: number;
  liveScale?: number;
  mode: NotationInputMode;
  duration: EditorDuration;
  dots: EditorDots;
  isRest: boolean;
  tripletMode: boolean;
  accidental: EditorAccidental;
  chordMode: ChordPlacementMode;
  selectedTargets: NoteTarget[];
  onSelectedTargetsChange: (targets: NoteTarget[]) => void;
  onActiveMeasureChange?: (measureNumber: number) => void;
  onApplyXml: (nextXml: string, cursorTarget?: EditorCursorTarget) => void;
  onApplyXmlBatch?: (stepXmls: string[], cursorTarget?: EditorCursorTarget) => void;
  onUndo: () => void;
  onRedo?: () => void;
  onAccidentalConsumed?: () => void;
  onSelectNoteSeek?: (measureNumber: number, noteIndex: number) => void;
  onBatchGroupSubdivision?: (
    targets: NoteTarget[],
    dur: 'eighth' | '16th' | '32nd',
    asTriplet?: boolean
  ) => void;
  onApplyHairpin?: (
    hairpinType: 'crescendo' | 'diminuendo',
    startMeasure: number,
    endMeasure: number
  ) => void;
  onPreviewMidi: (midi: number) => void;
}

const STEP_TO_SEMITONE: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const DURATION_LABEL_KEY: Record<
  'whole' | 'half' | 'quarter' | 'eighth' | '16th' | '32nd',
  'editor.whole' | 'editor.half' | 'editor.quarter' | 'editor.eighth' | 'editor.16th' | 'editor.32nd'
> = {
  whole: 'editor.whole',
  half: 'editor.half',
  quarter: 'editor.quarter',
  eighth: 'editor.eighth',
  '16th': 'editor.16th',
  '32nd': 'editor.32nd',
};

const DURATION_GLYPH: Record<EditorDuration, string> = {
  whole: '𝅝',
  half: '𝅗𝅥',
  quarter: '𝅘𝅥',
  eighth: '𝅘𝅥𝅮',
  '16th': '𝅘𝅥𝅯',
  '32nd': '𝅘𝅥𝅰',
  '64th': '𝅘𝅥𝅱',
};

const REST_GLYPH: Record<EditorDuration, string> = {
  whole: '𝄻',
  half: '𝄼',
  quarter: '𝄽',
  eighth: '𝄾',
  '16th': '𝄿',
  '32nd': '𝅀',
  '64th': '𝅁',
};

function pitchToMidi(step: string, octave: number, alter: number | null | undefined): number {
  const semi = STEP_TO_SEMITONE[step.toUpperCase()] ?? 0;
  return (octave + 1) * 12 + semi + (alter ?? 0);
}

function accSymbol(alter: EditorAccidental): string {
  if (alter === 1) return '♯';
  if (alter === -1) return '♭';
  if (alter === 0) return '♮';
  if (alter === 2) return '𝄪';
  if (alter === -2) return '𝄫';
  return '';
}

function formatPitchLabel(step: string, octave: number, alter: EditorAccidental): string {
  return `${step}${accSymbol(alter)}${octave}`;
}

function targetKey(tItem: NoteTarget): string {
  return `${tItem.measureNumber}:${tItem.noteIndex}`;
}

function sameTarget(a: NoteTarget, b: NoteTarget): boolean {
  return a.measureNumber === b.measureNumber && a.noteIndex === b.noteIndex;
}

const AUTO_SLOW_DELAY_MS = 2400;
const MULTI_TOUCH_INK_ABORT_MS = 280;
const MULTI_TOUCH_TAP_MAX_MS = 320;
const MULTI_TOUCH_TAP_MAX_PX = 18;
const INK_COMMIT_MODE_ORDER: InkCommitMode[] = ['measure-change', 'manual', 'auto-slow'];

interface TrackedPointer {
  startX: number;
  startY: number;
  x: number;
  y: number;
  t: number;
}

export const ScoreEditorCanvasOverlay: React.FC<ScoreEditorCanvasOverlayProps> = ({
  lang,
  containerRef,
  scrollContainerRef,
  osmdRef,
  xml,
  renderVersion,
  zoom,
  liveScale = 1,
  mode,
  duration,
  dots,
  isRest,
  tripletMode,
  accidental,
  chordMode,
  selectedTargets,
  onSelectedTargetsChange,
  onActiveMeasureChange,
  onApplyXml,
  onApplyXmlBatch,
  onUndo,
  onRedo,
  onAccidentalConsumed,
  onSelectNoteSeek,
  onBatchGroupSubdivision,
  onApplyHairpin,
  onPreviewMidi,
}) => {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const inkCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [geom, setGeom] = useState<ScoreGeometryMap | null>(null);
  const [overlaySize, setOverlaySize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [ghost, setGhost] = useState<GhostPlacement | null>(null);
  const [dragActive, setDragActive] = useState(false);

  // Select / drag / marquee states
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [pitchDragGhost, setPitchDragGhost] = useState<{
    ghost: GhostPlacement;
    originHit: RenderedNoteHit;
    stepDelta: number;
  } | null>(null);
  const [durPopoverOpen, setDurPopoverOpen] = useState(false);

  // Direct handwriting ink states
  const inkStrokesRef = useRef<InkStroke[]>([]);
  const inkMeasureRef = useRef<number | null>(null);
  const inkStaffRef = useRef<number | null>(null);
  const pendingOutsideStrokeRef = useRef<{
    points: InkStroke;
    hitStaff: MeasureStaffGeometry | undefined;
    startX: number;
    startY: number;
    t: number;
  } | null>(null);
  const inkDrawingRef = useRef(false);
  const inkTimerRef = useRef<number | null>(null);
  const [inkStrokeCount, setInkStrokeCount] = useState(0);
  const [inkCommitMode, setInkCommitMode] = useState<InkCommitMode>('measure-change');
  const inkCommitModeRef = useRef<InkCommitMode>(inkCommitMode);
  inkCommitModeRef.current = inkCommitMode;
  const [activeInkStaff, setActiveInkStaff] = useState<MeasureStaffGeometry | null>(null);
  const [inkToast, setInkToast] = useState<{ label: string; applied: boolean } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Multi-touch guard refs (shared across manual, select, and handwriting)
  const activePointersRef = useRef<Map<number, TrackedPointer>>(new Map());
  const multiTouchLockRef = useRef(false);
  const multiTouchStateRef = useRef<{
    maxTouches: number;
    startTime: number;
    lastMidX: number | null;
    lastMidY: number | null;
    maxMovePx: number;
  }>({
    maxTouches: 0,
    startTime: 0,
    lastMidX: null,
    lastMidY: null,
    maxMovePx: 0,
  });

  // Single-pointer interaction refs
  const activePointerIdRef = useRef<number | null>(null);
  const lastPreviewMidiRef = useRef<number | null>(null);
  const manualDownRef = useRef(false);
  const selectDragRef = useRef<
    | null
    | {
        kind: 'marquee';
        startX: number;
        startY: number;
      }
    | {
        kind: 'pitch';
        originHit: RenderedNoteHit;
        startX: number;
        startY: number;
        lastStepDelta: number;
        moved: boolean;
      }
  >(null);

  // Extract fresh ScoreGeometryMap whenever OSMD renders, XML changes, or zoom changes
  const refreshGeometry = useCallback(() => {
    const container = containerRef.current;
    if (!container || !xml) {
      setGeom(null);
      return;
    }
    const w = container.scrollWidth || container.clientWidth || 0;
    const h = container.scrollHeight || container.clientHeight || 0;
    setOverlaySize({ w, h });
    try {
      const next = extractScoreGeometry(container, xml, osmdRef.current);
      setGeom(next);
    } catch {
      setGeom(null);
    }
  }, [containerRef, osmdRef, xml]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(refreshGeometry);
    return () => window.cancelAnimationFrame(raf);
  }, [refreshGeometry, renderVersion, zoom, mode]);

  useEffect(() => {
    const onResize = () => refreshGeometry();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [refreshGeometry]);

  // Clear stale ghosts/marquee/popovers when switching modes
  useEffect(() => {
    setGhost(null);
    setDragActive(false);
    setMarquee(null);
    setPitchDragGhost(null);
    setDurPopoverOpen(false);
    manualDownRef.current = false;
    selectDragRef.current = null;
    activePointerIdRef.current = null;
    activePointersRef.current.clear();
    multiTouchLockRef.current = false;
    multiTouchStateRef.current = {
      maxTouches: 0,
      startTime: 0,
      lastMidX: null,
      lastMidY: null,
      maxMovePx: 0,
    };
    if (mode !== 'handwriting') {
      if (inkTimerRef.current !== null) {
        window.clearTimeout(inkTimerRef.current);
        inkTimerRef.current = null;
      }
      inkDrawingRef.current = false;
      inkStrokesRef.current = [];
      inkMeasureRef.current = null;
      inkStaffRef.current = null;
      pendingOutsideStrokeRef.current = null;
      setInkStrokeCount(0);
      setActiveInkStaff(null);
    }
  }, [mode]);

  useEffect(() => {
    if (selectedTargets.length === 0) {
      setDurPopoverOpen(false);
    }
  }, [selectedTargets.length]);

  useEffect(() => {
    return () => {
      if (inkTimerRef.current !== null) window.clearTimeout(inkTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const toLocalCoords = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const el = overlayRef.current;
      if (!el) return { x: 0, y: 0 };
      const rect = el.getBoundingClientRect();
      const s = liveScale && Math.abs(liveScale) > 0.01 ? liveScale : 1;
      return {
        x: (clientX - rect.left) / s,
        y: (clientY - rect.top) / s,
      };
    },
    [liveScale]
  );

  const triggerPreviewOnce = useCallback(
    (midi: number) => {
      if (lastPreviewMidiRef.current === midi) return;
      lastPreviewMidiRef.current = midi;
      onPreviewMidi(midi);
    },
    [onPreviewMidi]
  );

  const showToast = useCallback((label: string, applied: boolean) => {
    setInkToast({ label, applied });
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setInkToast(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  // ---------- DIRECT HANDWRITING INK CANVAS ----------
  const redrawInk = useCallback(() => {
    const canvas = inkCanvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(overlaySize.w));
    const h = Math.max(1, Math.round(overlaySize.h));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Subtle highlight over active staff/measure while writing
    if (activeInkStaff) {
      ctx.save();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.08)';
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.42)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      const padY = Math.max(10, activeInkStaff.lineSpacing * 1.4);
      const rx = activeInkStaff.x;
      const ry = activeInkStaff.staffTopY - padY;
      const rw = Math.max(12, activeInkStaff.width);
      const rh = Math.max(24, activeInkStaff.staffBottomY - activeInkStaff.staffTopY + padY * 2);
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
    }

    // Crisp smooth ink strokes
    ctx.save();
    ctx.strokeStyle = '#0284c7';
    ctx.lineWidth = 2.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const stroke of inkStrokesRef.current) {
      if (stroke.length === 0) continue;
      if (stroke.length === 1) {
        ctx.fillStyle = '#0284c7';
        ctx.beginPath();
        ctx.arc(stroke[0].x, stroke[0].y, 2.2, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      ctx.beginPath();
      ctx.moveTo(stroke[0].x, stroke[0].y);
      for (let i = 1; i < stroke.length; i++) {
        const prev = stroke[i - 1];
        const curr = stroke[i];
        const mx = (prev.x + curr.x) / 2;
        const my = (prev.y + curr.y) / 2;
        ctx.quadraticCurveTo(prev.x, prev.y, mx, my);
      }
      const last = stroke[stroke.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    }
    ctx.restore();
  }, [activeInkStaff, overlaySize.h, overlaySize.w]);

  useEffect(() => {
    if (mode === 'handwriting') {
      redrawInk();
    }
  }, [mode, redrawInk]);

  const clearInk = useCallback(() => {
    if (inkTimerRef.current !== null) {
      window.clearTimeout(inkTimerRef.current);
      inkTimerRef.current = null;
    }
    inkStrokesRef.current = [];
    inkMeasureRef.current = null;
    inkStaffRef.current = null;
    pendingOutsideStrokeRef.current = null;
    inkDrawingRef.current = false;
    setInkStrokeCount(0);
    setActiveInkStaff(null);
    const canvas = inkCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

  // ---------- MULTI-TOUCH GUARD (2-finger pan/undo, 3-finger redo, abort single-finger) ----------
  const getFirstTwoMidpoint = useCallback((): { x: number; y: number } | null => {
    const iter = activePointersRef.current.values();
    const a = iter.next().value;
    const b = iter.next().value;
    if (!a || !b) return null;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }, []);

  const abortActiveSingleTouch = useCallback(() => {
    manualDownRef.current = false;
    activePointerIdRef.current = null;
    lastPreviewMidiRef.current = null;
    setDragActive(false);
    setGhost(null);

    selectDragRef.current = null;
    setMarquee(null);
    setPitchDragGhost(null);

    // Pop any handwriting stroke started within the last 280ms so pinch/scroll never commits stray ink
    if (inkDrawingRef.current || inkStrokesRef.current.length > 0) {
      const now = Date.now();
      let popped = false;
      while (inkStrokesRef.current.length > 0) {
        const lastStroke = inkStrokesRef.current[inkStrokesRef.current.length - 1];
        const startedAt = lastStroke[0]?.t ?? 0;
        if (now - startedAt <= MULTI_TOUCH_INK_ABORT_MS) {
          inkStrokesRef.current.pop();
          popped = true;
        } else {
          break;
        }
      }
      inkDrawingRef.current = false;
      if (inkTimerRef.current !== null) {
        window.clearTimeout(inkTimerRef.current);
        inkTimerRef.current = null;
      }
      if (popped) {
        const nextCount = inkStrokesRef.current.length;
        setInkStrokeCount(nextCount);
        if (nextCount === 0) {
          inkMeasureRef.current = null;
          setActiveInkStaff(null);
        }
        redrawInk();
      }
    }
  }, [redrawInk]);

  const resetMultiTouchState = useCallback(() => {
    activePointersRef.current.clear();
    multiTouchLockRef.current = false;
    pendingOutsideStrokeRef.current = null;
    multiTouchStateRef.current = {
      maxTouches: 0,
      startTime: 0,
      lastMidX: null,
      lastMidY: null,
      maxMovePx: 0,
    };
    abortActiveSingleTouch();
  }, [abortActiveSingleTouch]);

  useEffect(() => {
    const handleReset = () => resetMultiTouchState();
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') resetMultiTouchState();
    };
    window.addEventListener('blur', handleReset);
    window.addEventListener('resize', handleReset);
    window.addEventListener('orientationchange', handleReset);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('blur', handleReset);
      window.removeEventListener('resize', handleReset);
      window.removeEventListener('orientationchange', handleReset);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [resetMultiTouchState]);

  const trackPointerDown = useCallback(
    (e: React.PointerEvent): boolean => {
      const now = Date.now();
      const map = activePointersRef.current;
      // Prune stale ghost pointers (e.g. dropped pointerup after mobile app switch / rotation)
      for (const [pid, ptr] of map.entries()) {
        if (now - ptr.t > 3500) {
          map.delete(pid);
        }
      }
      if (map.size < 2 && multiTouchLockRef.current) {
        multiTouchLockRef.current = false;
      }

      map.set(e.pointerId, {
        startX: e.clientX,
        startY: e.clientY,
        x: e.clientX,
        y: e.clientY,
        t: now,
      });

      const mt = multiTouchStateRef.current;
      if (map.size === 1 && !multiTouchLockRef.current) {
        mt.maxTouches = 1;
        mt.startTime = now;
        mt.lastMidX = null;
        mt.lastMidY = null;
        mt.maxMovePx = 0;
        return false;
      }

      if (map.size >= 2) {
        mt.maxTouches = Math.max(mt.maxTouches, map.size);
        if (!multiTouchLockRef.current) {
          let earliest = now;
          for (const p of map.values()) {
            if (p.t < earliest) earliest = p.t;
          }
          mt.startTime = earliest;
          multiTouchLockRef.current = true;
          abortActiveSingleTouch();
        }
        const mid = getFirstTwoMidpoint();
        mt.lastMidX = mid?.x ?? null;
        mt.lastMidY = mid?.y ?? null;
        return true;
      }

      return multiTouchLockRef.current;
    },
    [abortActiveSingleTouch, getFirstTwoMidpoint]
  );

  const trackPointerMove = useCallback(
    (e: React.PointerEvent): boolean => {
      const map = activePointersRef.current;
      const entry = map.get(e.pointerId);
      if (entry) {
        entry.x = e.clientX;
        entry.y = e.clientY;
        entry.t = Date.now();
        const moved = Math.hypot(entry.x - entry.startX, entry.y - entry.startY);
        if (moved > multiTouchStateRef.current.maxMovePx) {
          multiTouchStateRef.current.maxMovePx = moved;
        }
      }

      if (multiTouchLockRef.current) {
        const mt = multiTouchStateRef.current;
        if (map.size === 2) {
          const mid = getFirstTwoMidpoint();
          if (mid && mt.lastMidX !== null && mt.lastMidY !== null) {
            const dx = mid.x - mt.lastMidX;
            const dy = mid.y - mt.lastMidY;
            const scrollEl = scrollContainerRef?.current;
            if (scrollEl && (dx !== 0 || dy !== 0)) {
              scrollEl.scrollLeft -= dx;
              scrollEl.scrollTop -= dy;
            }
          }
          mt.lastMidX = mid?.x ?? null;
          mt.lastMidY = mid?.y ?? null;
        } else {
          mt.lastMidX = null;
          mt.lastMidY = null;
        }
        return true;
      }
      return false;
    },
    [getFirstTwoMidpoint, scrollContainerRef]
  );

  const trackPointerEnd = useCallback(
    (e: React.PointerEvent, allowTapGesture: boolean): boolean => {
      const map = activePointersRef.current;
      const entry = map.get(e.pointerId);
      if (entry) {
        const moved = Math.hypot(e.clientX - entry.startX, e.clientY - entry.startY);
        if (moved > multiTouchStateRef.current.maxMovePx) {
          multiTouchStateRef.current.maxMovePx = moved;
        }
        map.delete(e.pointerId);
      }

      const mt = multiTouchStateRef.current;
      if (map.size === 2) {
        const mid = getFirstTwoMidpoint();
        mt.lastMidX = mid?.x ?? null;
        mt.lastMidY = mid?.y ?? null;
      } else {
        mt.lastMidX = null;
        mt.lastMidY = null;
      }

      const wasLocked = multiTouchLockRef.current;
      if (map.size === 0) {
        const elapsed = Date.now() - mt.startTime;
        const maxTouches = mt.maxTouches;
        const maxMovePx = mt.maxMovePx;
        multiTouchLockRef.current = false;
        mt.maxTouches = 0;
        mt.startTime = 0;
        mt.lastMidX = null;
        mt.lastMidY = null;
        mt.maxMovePx = 0;

        if (wasLocked && allowTapGesture && elapsed < MULTI_TOUCH_TAP_MAX_MS && maxMovePx < MULTI_TOUCH_TAP_MAX_PX) {
          if (maxTouches === 2) {
            onUndo();
            showToast(t(lang, 'editor.undoToast'), false);
          } else if (maxTouches === 3 && onRedo) {
            onRedo();
            showToast(t(lang, 'editor.redoToast'), false);
          }
        }
      }
      return wasLocked;
    },
    [getFirstTwoMidpoint, lang, onRedo, onUndo, showToast]
  );

  // ---------- MANUAL MODE POINTER HANDLERS ----------
  const handleManualMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (trackPointerMove(e)) return;
    if (!geom) return;
    const pt = toLocalCoords(e.clientX, e.clientY);
    const placement = resolvePointerPlacement(geom, pt.x, pt.y, chordMode, isRest);
    setGhost(placement);
    if (placement) {
      onActiveMeasureChange?.(placement.measureNumber);
      if (manualDownRef.current && !isRest) {
        triggerPreviewOnce(pitchToMidi(placement.step, placement.octave, accidental));
      }
    }
  };

  const handleManualDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (!geom) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (trackPointerDown(e)) return;
    activePointerIdRef.current = e.pointerId;
    manualDownRef.current = true;
    lastPreviewMidiRef.current = null;
    setDragActive(true);
    const pt = toLocalCoords(e.clientX, e.clientY);
    const placement = resolvePointerPlacement(geom, pt.x, pt.y, chordMode, isRest);
    setGhost(placement);
    if (placement) {
      onActiveMeasureChange?.(placement.measureNumber);
      if (!isRest) {
        triggerPreviewOnce(pitchToMidi(placement.step, placement.octave, accidental));
      }
    }
  };

  const handleManualUp = (e: React.PointerEvent<HTMLDivElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (trackPointerEnd(e, true)) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    const wasDown = manualDownRef.current;
    manualDownRef.current = false;
    activePointerIdRef.current = null;
    setDragActive(false);
    lastPreviewMidiRef.current = null;
    if (!wasDown || !geom) return;

    const pt = toLocalCoords(e.clientX, e.clientY);
    const placement = resolvePointerPlacement(geom, pt.x, pt.y, chordMode, isRest);
    if (!placement) {
      setGhost(null);
      return;
    }

    const beforeSlots = getMeasureNoteSlots(xml, placement.measureNumber);
    const nextXml = insertNoteSmart(xml, placement.measureNumber, {
      staff: placement.staff,
      step: placement.step,
      octave: placement.octave,
      alter: accidental,
      durationType: duration,
      dots,
      isRest,
      isTriplet: tripletMode,
      placementKind: placement.placementKind,
      chordTargetNoteIndex:
        placement.placementKind === 'chord' ? placement.chordTargetNoteIndex : undefined,
      atNoteIndex:
        placement.placementKind === 'single' ? placement.insertAtNoteIndex : undefined,
      targetBeatOffset:
        placement.placementKind === 'single' ? placement.targetBeatOffset : undefined,
    });
    const afterSlots = getMeasureNoteSlots(nextXml, placement.measureNumber);
    const insertedSlot =
      (placement.placementKind === 'chord' && placement.chordTargetNoteIndex !== undefined
        ? afterSlots.find((s) => s.noteIndex === placement.chordTargetNoteIndex)
        : undefined) ??
      afterSlots.find(
        (s) =>
          s.staff === placement.staff &&
          s.isRest === isRest &&
          (isRest || (s.step === placement.step && s.octave === placement.octave)) &&
          (s.noteIndex >= beforeSlots.length ||
            beforeSlots[s.noteIndex]?.isRest !== isRest ||
            beforeSlots[s.noteIndex]?.step !== s.step ||
            beforeSlots[s.noteIndex]?.octave !== s.octave)
      );
    const cursorTarget: EditorCursorTarget = {
      measureNumber: placement.measureNumber,
      beatOffset: insertedSlot?.beatOffset ?? placement.targetBeatOffset,
    };
    if (!isRest) {
      onPreviewMidi(pitchToMidi(placement.step, placement.octave, accidental));
      onAccidentalConsumed?.();
    }
    onActiveMeasureChange?.(placement.measureNumber);
    onApplyXml(nextXml, cursorTarget);
    if (e.pointerType === 'touch') {
      setGhost(null);
    }
  };

  const handleManualCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    trackPointerEnd(e, false);
    manualDownRef.current = false;
    activePointerIdRef.current = null;
    setDragActive(false);
    lastPreviewMidiRef.current = null;
    setGhost(null);
  };

  // ---------- SELECT & MARQUEE MODE HANDLERS ----------
  const handleSelectDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (!geom) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (trackPointerDown(e)) return;
    setPitchDragGhost(null);
    setMarquee(null);
    activePointerIdRef.current = e.pointerId;
    lastPreviewMidiRef.current = null;
    const pt = toLocalCoords(e.clientX, e.clientY);
    const hit = findNearestNoteHit(geom, pt.x, pt.y, 18);

    if (hit) {
      const target: NoteTarget = { measureNumber: hit.measureNumber, noteIndex: hit.noteIndex };
      const alreadySelected = selectedTargets.some((st) => sameTarget(st, target));
      if (!alreadySelected) {
        if (e.shiftKey) {
          onSelectedTargetsChange([...selectedTargets, target]);
        } else {
          onSelectedTargetsChange([target]);
        }
      }
      onActiveMeasureChange?.(hit.measureNumber);
      onSelectNoteSeek?.(hit.measureNumber, hit.noteIndex);
      if (!hit.isRest && hit.step && hit.octave !== undefined) {
        onPreviewMidi(pitchToMidi(hit.step, hit.octave, hit.alter ?? 0));
      }
      selectDragRef.current = {
        kind: 'pitch',
        originHit: hit,
        startX: pt.x,
        startY: pt.y,
        lastStepDelta: 0,
        moved: false,
      };
    } else {
      setPitchDragGhost(null);
      selectDragRef.current = {
        kind: 'marquee',
        startX: pt.x,
        startY: pt.y,
      };
      setMarquee({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
    }
  };

  const handleSelectMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (trackPointerMove(e)) return;
    const st = selectDragRef.current;
    if (!st || !geom) return;
    const pt = toLocalCoords(e.clientX, e.clientY);

    if (st.kind === 'marquee') {
      setMarquee({ x1: st.startX, y1: st.startY, x2: pt.x, y2: pt.y });
      return;
    }

    if (st.originHit.isRest) return;
    const dy = st.startY - pt.y;
    if (!st.moved && Math.abs(dy) < 5) return;
    st.moved = true;

    const placement = resolvePointerPlacement(geom, st.originHit.x, pt.y, 'single', false);
    if (!placement) return;

    const diatonicIndex = (s: string, o: number) => {
      const idx = ['C', 'D', 'E', 'F', 'G', 'A', 'B'].indexOf(s.toUpperCase());
      return o * 7 + (idx >= 0 ? idx : 0);
    };
    const origIdx = diatonicIndex(st.originHit.step ?? 'C', st.originHit.octave ?? 4);
    const nextIdx = diatonicIndex(placement.step, placement.octave);
    const stepDelta = nextIdx - origIdx;
    st.lastStepDelta = stepDelta;

    setPitchDragGhost({
      ghost: {
        ...placement,
        snapX: st.originHit.x,
      },
      originHit: st.originHit,
      stepDelta,
    });
    triggerPreviewOnce(pitchToMidi(placement.step, placement.octave, st.originHit.alter ?? 0));
  };

  const handleSelectUp = (e: React.PointerEvent<HTMLDivElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (trackPointerEnd(e, true)) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    const st = selectDragRef.current;
    selectDragRef.current = null;
    activePointerIdRef.current = null;
    lastPreviewMidiRef.current = null;
    setPitchDragGhost(null);
    setMarquee(null);
    if (!st || !geom) return;

    if (st.kind === 'marquee') {
      const pt = toLocalCoords(e.clientX, e.clientY);
      const dist = Math.hypot(pt.x - st.startX, pt.y - st.startY);
      if (dist < 6) {
        onSelectedTargetsChange([]);
      } else {
        const hits = findNotesInMarquee(geom, {
          x1: st.startX,
          y1: st.startY,
          x2: pt.x,
          y2: pt.y,
        });
        onSelectedTargetsChange(
          hits.map((h) => ({ measureNumber: h.measureNumber, noteIndex: h.noteIndex }))
        );
        if (hits.length > 0) {
          onActiveMeasureChange?.(hits[0].measureNumber);
        }
      }
      return;
    }

    if (st.moved && st.lastStepDelta !== 0) {
      const originTarget: NoteTarget = {
        measureNumber: st.originHit.measureNumber,
        noteIndex: st.originHit.noteIndex,
      };
      const targets = selectedTargets.some((tItem) => sameTarget(tItem, originTarget))
        ? selectedTargets
        : [originTarget];
      const nextXml = batchModifyNotes(xml, targets, { stepDelta: st.lastStepDelta });
      onApplyXml(nextXml);
    }
  };

  const handleSelectCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    trackPointerEnd(e, false);
    selectDragRef.current = null;
    activePointerIdRef.current = null;
    setMarquee(null);
    setPitchDragGhost(null);
  };

  const commitInkActions = useCallback(
    (actions: DirectInkAction[]) => {
      if (actions.length === 0) {
        showToast(t(lang, 'editor.inkNone'), false);
        clearInk();
        return;
      }

      let nextXml = xml;
      let changed = false;
      let appliedViaCallback = false;
      const stepXmls: string[] = [];
      const insertedCountByMeasure = new Map<number, number>();
      const seqInsertCursorByKey = new Map<
        string,
        { origAtIdx: number | undefined; nextAtIdx: number }
      >();
      const beamGroupTargets = new Map<number, { targets: NoteTarget[]; isTriplet: boolean }>();
      let lastCursorTarget: EditorCursorTarget | undefined;
      const labels: string[] = [];
      let previewMidi: number | null = null;

      const resolveSequentialAtIdx = (
        measureNumber: number,
        staff: number,
        origAtIdx: number | undefined
      ): number | undefined => {
        const key = `${measureNumber}:${staff}`;
        const prevSeq = seqInsertCursorByKey.get(key);
        if (prevSeq && prevSeq.origAtIdx === origAtIdx) {
          return prevSeq.nextAtIdx;
        }
        if (origAtIdx === undefined) return undefined;
        return origAtIdx + (insertedCountByMeasure.get(measureNumber) ?? 0);
      };

      for (const act of actions) {
        if (act.label) labels.push(act.label);
        const xmlBefore = nextXml;
        if (act.kind === 'delete') {
          if (act.targets.length > 0) {
            nextXml = batchDeleteNotes(nextXml, act.targets);
            if (nextXml !== xmlBefore) {
              changed = true;
              stepXmls.push(nextXml);
              lastCursorTarget = { measureNumber: act.targets[0].measureNumber };
            }
          }
        } else if (act.kind === 'slur') {
          nextXml = addSlurBetweenNotes(nextXml, act.from, act.to);
          if (nextXml !== xmlBefore) {
            changed = true;
            stepXmls.push(nextXml);
          }
        } else if (act.kind === 'accidental') {
          nextXml = batchModifyNotes(nextXml, [act.target], { alter: act.alter });
          if (nextXml !== xmlBefore) {
            changed = true;
            stepXmls.push(nextXml);
            lastCursorTarget = { measureNumber: act.target.measureNumber };
          }
          onActiveMeasureChange?.(act.target.measureNumber);
        } else if (act.kind === 'dot') {
          const slots = getMeasureNoteSlots(nextXml, act.target.measureNumber);
          const targetSlot = slots.find((s) => s.noteIndex === act.target.noteIndex);
          const nextDots: EditorDots = targetSlot && targetSlot.dots > 0 ? 0 : 1;
          nextXml = batchModifyNotes(nextXml, [act.target], { dots: nextDots });
          if (nextXml !== xmlBefore) {
            changed = true;
            stepXmls.push(nextXml);
            lastCursorTarget = {
              measureNumber: act.target.measureNumber,
              beatOffset: targetSlot?.beatOffset,
            };
          }
          onActiveMeasureChange?.(act.target.measureNumber);
        } else if (act.kind === 'beam') {
          if (act.targets.length > 0) {
            nextXml = groupNotesIntoSubdivision(
              nextXml,
              act.targets,
              act.durationType,
              act.isTriplet
            );
            if (nextXml !== xmlBefore) {
              changed = true;
              stepXmls.push(nextXml);
              lastCursorTarget = { measureNumber: act.targets[0].measureNumber };
            }
            onActiveMeasureChange?.(act.targets[0].measureNumber);
          }
        } else if (act.kind === 'hairpin') {
          if (!changed && actions.length === 1 && onApplyHairpin) {
            onApplyHairpin(act.hairpinType, act.startMeasure, act.endMeasure);
            appliedViaCallback = true;
          } else {
            nextXml = insertMultiMeasureHairpin(
              nextXml,
              act.startMeasure,
              Math.max(1, act.endMeasure - act.startMeasure + 1),
              act.hairpinType
            );
            if (nextXml !== xmlBefore) {
              changed = true;
              stepXmls.push(nextXml);
            }
          }
          onActiveMeasureChange?.(act.startMeasure);
        } else if (act.kind === 'insert') {
          const effAlter = act.alter ?? (act.isRest ? null : accidental);
          const beforeSlots = getMeasureNoteSlots(nextXml, act.measureNumber);
          const effAtIdx =
            act.placementKind === 'single'
              ? resolveSequentialAtIdx(act.measureNumber, act.staff, act.atNoteIndex)
              : undefined;
          nextXml = insertNoteSmart(nextXml, act.measureNumber, {
            staff: act.staff,
            step: act.step,
            octave: act.octave,
            alter: effAlter,
            durationType: act.durationType,
            dots: act.dotted ? 1 : 0,
            isRest: act.isRest,
            isTriplet: act.isTriplet,
            placementKind: act.placementKind,
            chordTargetNoteIndex: act.chordTargetNoteIndex,
            atNoteIndex: effAtIdx,
            targetBeatOffset: act.placementKind === 'single' ? act.targetBeatOffset : undefined,
          });
          if (nextXml !== xmlBefore) {
            const afterSlots = getMeasureNoteSlots(nextXml, act.measureNumber);
            const delta = Math.max(0, afterSlots.length - beforeSlots.length);
            insertedCountByMeasure.set(
              act.measureNumber,
              (insertedCountByMeasure.get(act.measureNumber) ?? 0) + delta
            );
            const newSlot =
              (effAtIdx !== undefined
                ? afterSlots.find(
                    (s) =>
                      s.noteIndex === effAtIdx &&
                      s.staff === act.staff &&
                      s.isRest === act.isRest
                  )
                : undefined) ??
              afterSlots.find(
                (s) =>
                  s.staff === act.staff &&
                  s.isRest === act.isRest &&
                  (act.isRest || (s.step === act.step && s.octave === act.octave)) &&
                  (s.noteIndex >= beforeSlots.length ||
                    beforeSlots[s.noteIndex]?.isRest !== act.isRest ||
                    beforeSlots[s.noteIndex]?.step !== s.step ||
                    beforeSlots[s.noteIndex]?.octave !== s.octave)
              );
            if (newSlot && act.placementKind === 'single') {
              seqInsertCursorByKey.set(`${act.measureNumber}:${act.staff}`, {
                origAtIdx: act.atNoteIndex,
                nextAtIdx: newSlot.noteIndex + 1,
              });
            }
            if (newSlot && !act.isRest && act.beamGroupId !== undefined) {
              const grp = beamGroupTargets.get(act.beamGroupId) ?? {
                targets: [],
                isTriplet: false,
              };
              grp.targets.push({ measureNumber: act.measureNumber, noteIndex: newSlot.noteIndex });
              if (act.isTriplet) grp.isTriplet = true;
              beamGroupTargets.set(act.beamGroupId, grp);
            }
            lastCursorTarget = {
              measureNumber: act.measureNumber,
              beatOffset: newSlot?.beatOffset ?? act.targetBeatOffset,
            };
            changed = true;
            stepXmls.push(nextXml);
          }
          if (!act.isRest && previewMidi === null) {
            previewMidi = pitchToMidi(act.step, act.octave, effAlter);
          }
          onActiveMeasureChange?.(act.measureNumber);
        } else if (act.kind === 'chord') {
          const chordXmlBefore = nextXml;
          const chordBeforeSlots = getMeasureNoteSlots(nextXml, act.measureNumber);
          const effAtIdx =
            act.chordTargetNoteIndex === undefined
              ? resolveSequentialAtIdx(act.measureNumber, act.staff, act.atNoteIndex)
              : undefined;
          let chordAnchorIdx: number | undefined = act.chordTargetNoteIndex;
          let rootBeatOffset: number | undefined = act.targetBeatOffset;

          act.notes.forEach((n, idx) => {
            const effAlter = n.alter ?? accidental;
            const useChord = idx > 0 || chordAnchorIdx !== undefined;
            const beforeSlots = !useChord ? getMeasureNoteSlots(nextXml, act.measureNumber) : null;
            nextXml = insertNoteSmart(nextXml, act.measureNumber, {
              staff: act.staff,
              step: n.step,
              octave: n.octave,
              alter: effAlter,
              durationType: act.durationType,
              dots: act.dotted ? 1 : 0,
              isRest: false,
              isTriplet: act.isTriplet,
              placementKind: useChord ? 'chord' : 'single',
              chordTargetNoteIndex: useChord ? chordAnchorIdx : undefined,
              atNoteIndex: !useChord ? effAtIdx : undefined,
              targetBeatOffset: !useChord ? act.targetBeatOffset : undefined,
            });
            if (idx === 0 && chordAnchorIdx === undefined && beforeSlots) {
              const afterSlots = getMeasureNoteSlots(nextXml, act.measureNumber);
              const target =
                (effAtIdx !== undefined
                  ? afterSlots.find(
                      (s) =>
                        s.noteIndex === effAtIdx &&
                        !s.isRest &&
                        s.staff === act.staff
                    )
                  : undefined) ??
                afterSlots.find(
                  (s) =>
                    !s.isRest &&
                    s.staff === act.staff &&
                    s.step === n.step &&
                    s.octave === n.octave &&
                    (s.noteIndex >= beforeSlots.length ||
                      beforeSlots[s.noteIndex]?.isRest ||
                      beforeSlots[s.noteIndex]?.step !== n.step ||
                      beforeSlots[s.noteIndex]?.octave !== n.octave)
                );
              if (target) {
                chordAnchorIdx = target.noteIndex;
                rootBeatOffset = target.beatOffset;
              }
            }
            if (previewMidi === null) {
              previewMidi = pitchToMidi(n.step, n.octave, effAlter);
            }
          });

          if (nextXml !== chordXmlBefore) {
            const chordAfterSlots = getMeasureNoteSlots(nextXml, act.measureNumber);
            const delta = Math.max(0, chordAfterSlots.length - chordBeforeSlots.length);
            insertedCountByMeasure.set(
              act.measureNumber,
              (insertedCountByMeasure.get(act.measureNumber) ?? 0) + delta
            );
            if (chordAnchorIdx !== undefined && act.chordTargetNoteIndex === undefined) {
              const rootSlot = chordAfterSlots.find((s) => s.noteIndex === chordAnchorIdx);
              if (rootSlot) {
                rootBeatOffset = rootSlot.beatOffset;
                const lastInGroup = chordAfterSlots
                  .filter((s) => s.chordRootNoteIndex === rootSlot.chordRootNoteIndex)
                  .reduce((mx, s) => Math.max(mx, s.noteIndex), chordAnchorIdx);
                seqInsertCursorByKey.set(`${act.measureNumber}:${act.staff}`, {
                  origAtIdx: act.atNoteIndex,
                  nextAtIdx: lastInGroup + 1,
                });
              }
              if (act.beamGroupId !== undefined) {
                const grp = beamGroupTargets.get(act.beamGroupId) ?? {
                  targets: [],
                  isTriplet: false,
                };
                grp.targets.push({ measureNumber: act.measureNumber, noteIndex: chordAnchorIdx });
                if (act.isTriplet) grp.isTriplet = true;
                beamGroupTargets.set(act.beamGroupId, grp);
              }
            }
            lastCursorTarget = {
              measureNumber: act.measureNumber,
              beatOffset: rootBeatOffset,
            };
            changed = true;
            // Push ONE undo snapshot for the entire chord
            stepXmls.push(nextXml);
          }
          onActiveMeasureChange?.(act.measureNumber);
        }
      }

      // Apply mixed MusicXML <beam> + hook + optional tuplet brackets across each beamed run
      if (beamGroupTargets.size > 0) {
        let beamedAny = false;
        for (const grp of beamGroupTargets.values()) {
          if (grp.targets.length < 2) continue;
          const beforeBeam = nextXml;
          nextXml = applyMixedBeamsToTargets(nextXml, grp.targets, grp.isTriplet);
          if (nextXml !== beforeBeam) beamedAny = true;
        }
        if (beamedAny) {
          changed = true;
          if (stepXmls.length > 0) {
            stepXmls[stepXmls.length - 1] = nextXml;
          } else {
            stepXmls.push(nextXml);
          }
        }
      }

      if (appliedViaCallback) {
        showToast(labels.join(' · ') || t(lang, 'editor.inkRecognized'), true);
      } else if (changed && nextXml !== xml) {
        if (previewMidi !== null) onPreviewMidi(previewMidi);
        if (stepXmls.length > 1 && onApplyXmlBatch) {
          onApplyXmlBatch(stepXmls, lastCursorTarget);
        } else {
          onApplyXml(nextXml, lastCursorTarget);
        }
        showToast(labels.join(' · ') || t(lang, 'editor.inkRecognized'), true);
      } else {
        showToast(t(lang, 'editor.inkNone'), false);
      }
      clearInk();
    },
    [
      accidental,
      clearInk,
      lang,
      onActiveMeasureChange,
      onApplyHairpin,
      onApplyXml,
      onApplyXmlBatch,
      onPreviewMidi,
      showToast,
      xml,
    ]
  );

  const runInkRecognition = useCallback(() => {
    if (!geom || inkStrokesRef.current.length === 0) return;
    if (inkTimerRef.current !== null) {
      window.clearTimeout(inkTimerRef.current);
      inkTimerRef.current = null;
    }
    const actions = recognizeDirectInk(inkStrokesRef.current, geom);
    commitInkActions(actions);
  }, [commitInkActions, geom]);

  const undoLastInkStroke = useCallback(() => {
    if (inkTimerRef.current !== null) {
      window.clearTimeout(inkTimerRef.current);
      inkTimerRef.current = null;
    }
    if (inkStrokesRef.current.length === 0) return;
    inkStrokesRef.current.pop();
    const count = inkStrokesRef.current.length;
    setInkStrokeCount(count);
    if (count === 0) {
      inkMeasureRef.current = null;
      inkStaffRef.current = null;
      pendingOutsideStrokeRef.current = null;
      setActiveInkStaff(null);
    }
    redrawInk();
    if (count > 0 && inkCommitMode === 'auto-slow') {
      inkTimerRef.current = window.setTimeout(() => {
        inkTimerRef.current = null;
        if (inkCommitModeRef.current === 'auto-slow') {
          runInkRecognition();
        }
      }, AUTO_SLOW_DELAY_MS);
    }
  }, [inkCommitMode, redrawInk, runInkRecognition]);

  const cycleInkCommitMode = useCallback(() => {
    if (inkTimerRef.current !== null) {
      window.clearTimeout(inkTimerRef.current);
      inkTimerRef.current = null;
    }
    const idx = INK_COMMIT_MODE_ORDER.indexOf(inkCommitMode);
    const next = INK_COMMIT_MODE_ORDER[(idx + 1) % INK_COMMIT_MODE_ORDER.length];
    inkCommitModeRef.current = next;
    setInkCommitMode(next);
    if (next === 'auto-slow' && inkStrokesRef.current.length > 0) {
      inkTimerRef.current = window.setTimeout(() => {
        inkTimerRef.current = null;
        if (inkCommitModeRef.current === 'auto-slow') {
          runInkRecognition();
        }
      }, AUTO_SLOW_DELAY_MS);
    }
  }, [inkCommitMode, runInkRecognition]);

  const handleInkDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (trackPointerDown(e)) return;

    if (inkTimerRef.current !== null) {
      window.clearTimeout(inkTimerRef.current);
      inkTimerRef.current = null;
    }

    const pt = toLocalCoords(e.clientX, e.clientY);
    const hitStaff = geom
      ? geom.measures.find(
          (m) =>
            pt.x >= m.x - 12 &&
            pt.x <= m.x + m.width + 12 &&
            pt.y >= m.staffTopY - m.lineSpacing * 3.5 &&
            pt.y <= m.staffBottomY + m.lineSpacing * 3.5
        )
      : undefined;

    // If strokes are pending in an active measure/staff and the user taps outside it
    // (empty space, adjacent measure, or another staff), buffer first so a quick tap acts as "Set".
    if (
      inkStrokesRef.current.length > 0 &&
      inkMeasureRef.current !== null &&
      (!hitStaff ||
        hitStaff.measureNumber !== inkMeasureRef.current ||
        (inkStaffRef.current !== null && hitStaff.staff !== inkStaffRef.current))
    ) {
      pendingOutsideStrokeRef.current = {
        points: [{ x: pt.x, y: pt.y, t: Date.now() }],
        hitStaff,
        startX: pt.x,
        startY: pt.y,
        t: Date.now(),
      };
      inkDrawingRef.current = true;
      return;
    }

    inkDrawingRef.current = true;
    inkStrokesRef.current.push([{ x: pt.x, y: pt.y, t: Date.now() }]);
    setInkStrokeCount(inkStrokesRef.current.length);

    if (hitStaff) {
      inkMeasureRef.current = hitStaff.measureNumber;
      inkStaffRef.current = hitStaff.staff;
      setActiveInkStaff(hitStaff);
      onActiveMeasureChange?.(hitStaff.measureNumber);
    }
    redrawInk();
  };

  const handleInkMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (trackPointerMove(e)) return;
    if (!inkDrawingRef.current) return;
    e.preventDefault();
    const pt = toLocalCoords(e.clientX, e.clientY);
    const pending = pendingOutsideStrokeRef.current;
    if (pending) {
      pending.points.push({ x: pt.x, y: pt.y, t: Date.now() });
      if (Math.hypot(pt.x - pending.startX, pt.y - pending.startY) > 12) {
        pendingOutsideStrokeRef.current = null;
        if (
          inkCommitMode === 'measure-change' &&
          pending.hitStaff &&
          (pending.hitStaff.measureNumber !== inkMeasureRef.current ||
            pending.hitStaff.staff !== inkStaffRef.current)
        ) {
          runInkRecognition();
        }
        inkStrokesRef.current.push(pending.points);
        setInkStrokeCount(inkStrokesRef.current.length);
        if (pending.hitStaff) {
          inkMeasureRef.current = pending.hitStaff.measureNumber;
          inkStaffRef.current = pending.hitStaff.staff;
          setActiveInkStaff(pending.hitStaff);
          onActiveMeasureChange?.(pending.hitStaff.measureNumber);
        }
        redrawInk();
      }
      return;
    }
    const cur = inkStrokesRef.current[inkStrokesRef.current.length - 1];
    if (cur) {
      cur.push({ x: pt.x, y: pt.y, t: Date.now() });
    }
    redrawInk();
  };

  const handleInkUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (trackPointerEnd(e, true)) return;
    if (!inkDrawingRef.current) return;
    inkDrawingRef.current = false;

    // A short tap outside the active measure/staff (empty space, adjacent measure, other clef/staff)
    // immediately commits ("Set") the pending ink strokes!
    if (pendingOutsideStrokeRef.current) {
      pendingOutsideStrokeRef.current = null;
      runInkRecognition();
      return;
    }

    const finishedStroke = inkStrokesRef.current[inkStrokesRef.current.length - 1];
    if (geom && finishedStroke) {
      // Instant scribble-delete over existing rendered notes without waiting for "Set"
      const delAct = detectScribbleDeleteStroke(finishedStroke, geom);
      if (delAct && delAct.targets.length > 0) {
        inkStrokesRef.current.pop();
        const remaining = inkStrokesRef.current.length;
        setInkStrokeCount(remaining);
        if (remaining === 0) {
          inkMeasureRef.current = null;
          inkStaffRef.current = null;
          setActiveInkStaff(null);
        }
        redrawInk();
        const nextXml = batchDeleteNotes(xml, delAct.targets);
        if (nextXml !== xml) {
          onActiveMeasureChange?.(delAct.targets[0].measureNumber);
          onApplyXml(nextXml, { measureNumber: delAct.targets[0].measureNumber });
          showToast(delAct.label, true);
        }
        return;
      }

      // Discard accidental tiny tap in empty space when nothing is pending
      if (inkStrokesRef.current.length === 1 && !activeInkStaff) {
        let pathLen = 0;
        for (let i = 1; i < finishedStroke.length; i++) {
          pathLen += Math.hypot(
            finishedStroke[i].x - finishedStroke[i - 1].x,
            finishedStroke[i].y - finishedStroke[i - 1].y
          );
        }
        if (pathLen < 8) {
          inkStrokesRef.current.pop();
          setInkStrokeCount(0);
          redrawInk();
          return;
        }
      }
    }

    if (inkCommitMode === 'auto-slow') {
      if (inkTimerRef.current !== null) window.clearTimeout(inkTimerRef.current);
      inkTimerRef.current = window.setTimeout(() => {
        inkTimerRef.current = null;
        if (inkCommitModeRef.current === 'auto-slow') {
          runInkRecognition();
        }
      }, AUTO_SLOW_DELAY_MS);
    }
  };

  const handleInkCancel = (e: React.PointerEvent<HTMLDivElement | HTMLCanvasElement>) => {
    trackPointerEnd(e, false);
    pendingOutsideStrokeRef.current = null;
    inkDrawingRef.current = false;
  };

  // ---------- SELECTION HIGHLIGHTING & CONTEXTUAL PILL ----------
  const selectedHits = useMemo<RenderedNoteHit[]>(() => {
    if (!geom || selectedTargets.length === 0) return [];
    const set = new Set(selectedTargets.map(targetKey));
    return geom.notes.filter((n) => set.has(`${n.measureNumber}:${n.noteIndex}`));
  }, [geom, selectedTargets]);

  const primarySelectedInfo = useMemo<{ dur: EditorDuration; dots: EditorDots }>(() => {
    if (selectedTargets.length === 0 || !xml) return { dur: duration, dots: 0 };
    const first = selectedTargets[0];
    try {
      const slots = getMeasureNoteSlots(xml, first.measureNumber);
      const slot = slots.find((s) => s.noteIndex === first.noteIndex);
      if (slot) {
        return {
          dur: slot.durationType ?? duration,
          dots: (slot.dots ?? 0) as EditorDots,
        };
      }
    } catch {
      // ignore
    }
    return { dur: selectedHits[0]?.durationType ?? duration, dots: 0 };
  }, [duration, selectedHits, selectedTargets, xml]);

  const selectionPillAnchor = useMemo<{ x: number; y: number } | null>(() => {
    if (mode !== 'select' || selectedTargets.length === 0 || !overlayRef.current) return null;
    if (selectedHits.length === 0) return null;
    const overlayRect = overlayRef.current.getBoundingClientRect();
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    for (const h of selectedHits) {
      if (h.x < minX) minX = h.x;
      if (h.x > maxX) maxX = h.x;
      if (h.y < minY) minY = h.y;
    }
    const midClientX = overlayRect.left + ((minX + maxX) / 2) * liveScale;
    const topClientY = overlayRect.top + minY * liveScale - 52;
    const vw = window.innerWidth;
    const clampedX = Math.max(150, Math.min(vw - 150, midClientX));
    const clampedY = Math.max(66, Math.min(window.innerHeight - 118, topClientY));
    return { x: Math.round(clampedX), y: Math.round(clampedY) };
  }, [liveScale, mode, selectedHits, selectedTargets.length]);

  const selectionPillStyle = useMemo<React.CSSProperties | null>(() => {
    if (mode !== 'select' || selectedTargets.length === 0 || !overlayRef.current) return null;
    if (!selectionPillAnchor) {
      return { left: '50%', bottom: 'calc(5.2rem + var(--safe-bottom))', transform: 'translateX(-50%)' };
    }
    return {
      left: `${selectionPillAnchor.x}px`,
      top: `${selectionPillAnchor.y}px`,
      transform: 'translateX(-50%)',
    };
  }, [mode, selectedTargets.length, selectionPillAnchor]);

  const durPopoverStyle = useMemo<React.CSSProperties | null>(() => {
    if (!durPopoverOpen || mode !== 'select' || selectedTargets.length === 0) return null;
    if (!selectionPillAnchor) {
      return { left: '50%', bottom: 'calc(8.4rem + var(--safe-bottom))', transform: 'translateX(-50%)' };
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(128, Math.min(vw - 128, selectionPillAnchor.x));
    const openAbove = selectionPillAnchor.y > vh - 210;
    return openAbove
      ? {
          left: `${Math.round(left)}px`,
          top: `${Math.max(58, selectionPillAnchor.y - 8)}px`,
          transform: 'translate(-50%, -100%)',
        }
      : {
          left: `${Math.round(left)}px`,
          top: `${Math.min(vh - 140, selectionPillAnchor.y + 42)}px`,
          transform: 'translateX(-50%)',
        };
  }, [durPopoverOpen, mode, selectedTargets.length, selectionPillAnchor]);

  const handleBatchStepShift = (delta: number) => {
    if (selectedTargets.length === 0) return;
    onApplyXml(batchModifyNotes(xml, selectedTargets, { stepDelta: delta }));
  };

  const handleBatchAccidental = (alter: EditorAccidental) => {
    if (selectedTargets.length === 0) return;
    onApplyXml(batchModifyNotes(xml, selectedTargets, { alter }));
  };

  const handleBatchSetDuration = (nextDur: EditorDuration) => {
    if (selectedTargets.length === 0) return;
    onApplyXml(batchModifyNotes(xml, selectedTargets, { durationType: nextDur }));
    setDurPopoverOpen(false);
  };

  const handleBatchToggleDot = () => {
    if (selectedTargets.length === 0) return;
    const nextDots: EditorDots = primarySelectedInfo.dots > 0 ? 0 : 1;
    onApplyXml(batchModifyNotes(xml, selectedTargets, { dots: nextDots }));
    setDurPopoverOpen(false);
  };

  const handleBatchGroup = (dur: 'eighth' | '16th' | '32nd', asTriplet?: boolean) => {
    if (selectedTargets.length < 2) return;
    if (onBatchGroupSubdivision) {
      onBatchGroupSubdivision(selectedTargets, dur, asTriplet);
    } else {
      onApplyXml(groupNotesIntoSubdivision(xml, selectedTargets, dur, asTriplet));
    }
    setDurPopoverOpen(false);
  };

  const handleDuplicateSelection = () => {
    if (selectedTargets.length === 0) return;
    onApplyXml(duplicateNotes(xml, selectedTargets));
  };

  const handleDeleteSelection = () => {
    if (selectedTargets.length === 0) return;
    onApplyXml(batchDeleteNotes(xml, selectedTargets));
    onSelectedTargetsChange([]);
  };

  // ---------- GHOST NOTE SVG RENDERER ----------
  const renderGhostSvg = (g: GhostPlacement) => {
    const ls = Math.max(6, g.lineSpacing || 9);
    const rx = ls * 0.62;
    const ry = ls * 0.44;
    const isHollow = duration === 'whole' || duration === 'half';
    const hasStem = duration !== 'whole' && !isRest;
    const flagCount =
      duration === 'eighth' ? 1 : duration === '16th' ? 2 : duration === '32nd' ? 3 : duration === '64th' ? 4 : 0;
    const midStaffY = g.staffTopY + ls * 2;
    const stemUp = g.snapY >= midStaffY;
    const stemX = stemUp ? g.snapX + rx * 0.88 : g.snapX - rx * 0.88;
    const stemLen = ls * 3.35;
    const stemY2 = stemUp ? g.snapY - stemLen : g.snapY + stemLen;
    const isChord = g.placementKind === 'chord';
    const color = isChord ? 'var(--accent)' : '#0284c7';
    const ledgerHalfW = ls * 1.02;

    return (
      <g>
        {/* Unambiguous Chord Alignment Guide OR Single-Note Insertion Line */}
        {isChord ? (
          <>
            <line
              x1={g.snapX}
              y1={Math.min(g.chordGuideTopY ?? g.staffTopY - ls, g.snapY - ls)}
              x2={g.snapX}
              y2={Math.max(g.chordGuideBottomY ?? g.staffBottomY + ls, g.snapY + ls)}
              stroke="var(--accent)"
              strokeWidth={2.2}
              strokeOpacity={0.78}
              strokeDasharray="4 3"
            />
            <circle
              cx={g.snapX}
              cy={g.snapY}
              r={ls * 1.15}
              fill="var(--accent)"
              fillOpacity={0.14}
              stroke="var(--accent)"
              strokeWidth={1.3}
              strokeOpacity={0.65}
            />
          </>
        ) : (
          <line
            x1={g.snapX}
            y1={g.staffTopY - ls * 1.2}
            x2={g.snapX}
            y2={g.staffBottomY + ls * 1.2}
            stroke="#0284c7"
            strokeWidth={1.4}
            strokeOpacity={0.48}
            strokeDasharray="3 3"
          />
        )}

        {/* Exact Dynamic Ledger Lines */}
        {!isRest &&
          g.ledgerLineYs.map((ly, idx) => (
            <line
              key={idx}
              x1={g.snapX - ledgerHalfW}
              y1={ly}
              x2={g.snapX + ledgerHalfW}
              y2={ly}
              stroke={color}
              strokeWidth={1.5}
              strokeOpacity={0.85}
            />
          ))}

        {/* Rest OR Notehead + Accidental + Stem + Flags + Dots */}
        {isRest ? (
          <text
            x={g.snapX}
            y={midStaffY + ls * 0.45}
            textAnchor="middle"
            fontSize={ls * 3.4}
            fill={color}
            fillOpacity={0.78}
            style={{ fontFamily: "'Bravura', 'Edwin', Georgia, serif" }}
          >
            {REST_GLYPH[duration]}
          </text>
        ) : (
          <g opacity={dragActive ? 0.92 : 0.72}>
            {accidental !== null && (
              <text
                x={g.snapX - rx * 2.05}
                y={g.snapY + ry * 0.85}
                textAnchor="middle"
                fontSize={ls * 2.1}
                fontWeight={700}
                fill={color}
                style={{ fontFamily: "'Bravura', 'Edwin', Georgia, serif" }}
              >
                {accSymbol(accidental)}
              </text>
            )}
            <ellipse
              cx={g.snapX}
              cy={g.snapY}
              rx={rx}
              ry={ry}
              transform={`rotate(-18 ${g.snapX} ${g.snapY})`}
              fill={isHollow ? 'rgba(255,255,255,0.65)' : color}
              stroke={color}
              strokeWidth={isHollow ? 1.9 : 1}
            />
            {hasStem && (
              <line
                x1={stemX}
                y1={g.snapY}
                x2={stemX}
                y2={stemY2}
                stroke={color}
                strokeWidth={1.5}
              />
            )}
            {Array.from({ length: flagCount }).map((_, fi) => {
              const fy = stemUp ? stemY2 + fi * (ls * 0.65) : stemY2 - fi * (ls * 0.65);
              const dir = stemUp ? 1 : -1;
              return (
                <path
                  key={fi}
                  d={`M ${stemX} ${fy} C ${stemX + ls * 0.85} ${fy + dir * ls * 0.55}, ${stemX + ls * 0.95} ${fy + dir * ls * 1.25}, ${stemX + ls * 0.35} ${fy + dir * ls * 1.75}`}
                  fill="none"
                  stroke={color}
                  strokeWidth={1.7}
                  strokeLinecap="round"
                />
              );
            })}
            {Array.from({ length: dots }).map((_, di) => (
              <circle
                key={di}
                cx={g.snapX + rx * 1.65 + di * (ls * 0.5)}
                cy={g.snapY - ry * 0.2}
                r={Math.max(1.8, ls * 0.2)}
                fill={color}
              />
            ))}
          </g>
        )}

      </g>
    );
  };

  const activeGhost = mode === 'manual' ? ghost : mode === 'select' ? pitchDragGhost?.ghost ?? null : null;
  const activeGhostBadgeLabel = activeGhost
    ? mode === 'select' && pitchDragGhost
      ? `${formatPitchLabel(
          pitchDragGhost.ghost.step,
          pitchDragGhost.ghost.octave,
          (pitchDragGhost.originHit.alter ?? null) as EditorAccidental
        )} (${pitchDragGhost.stepDelta > 0 ? `+${pitchDragGhost.stepDelta}` : pitchDragGhost.stepDelta})`
      : (() => {
          const pitchTxt = isRest
            ? t(lang, 'editor.restBadge')
            : formatPitchLabel(activeGhost.step, activeGhost.octave, accidental);
          return activeGhost.placementKind === 'chord'
            ? `${t(lang, 'editor.chordBadge')} · ${pitchTxt}`
            : `${pitchTxt} ${isRest ? REST_GLYPH[duration] : DURATION_GLYPH[duration]}`;
        })()
    : null;

  return (
    <>
      <div
        ref={overlayRef}
        className={`sec-overlay-root mode-${mode}`}
        onPointerDown={
          mode === 'manual' ? handleManualDown : mode === 'select' ? handleSelectDown : undefined
        }
        onPointerMove={
          mode === 'manual' ? handleManualMove : mode === 'select' ? handleSelectMove : undefined
        }
        onPointerUp={
          mode === 'manual' ? handleManualUp : mode === 'select' ? handleSelectUp : undefined
        }
        onPointerCancel={
          mode === 'manual'
            ? handleManualCancel
            : mode === 'select'
              ? handleSelectCancel
              : undefined
        }
        onPointerLeave={() => {
          if (mode === 'manual' && !manualDownRef.current) setGhost(null);
        }}
      >
        {/* SVG Overlay for Ghost Notes, Chord Guides, Selection Rings & Marquee */}
        <svg className="sec-overlay-svg" aria-hidden="true">
          {mode === 'select' &&
            selectedHits.map((h) => (
              <rect
                key={`${h.measureNumber}:${h.noteIndex}`}
                x={h.x - Math.max(8, h.width * 0.65)}
                y={h.y - Math.max(8, h.height * 0.65)}
                width={Math.max(16, h.width * 1.3)}
                height={Math.max(16, h.height * 1.3)}
                rx={6}
                fill="color-mix(in srgb, var(--accent) 18%, transparent)"
                stroke="var(--accent)"
                strokeWidth={2}
              />
            ))}

          {mode === 'select' && marquee && (
            <rect
              className="sec-marquee-rect"
              x={Math.min(marquee.x1, marquee.x2)}
              y={Math.min(marquee.y1, marquee.y2)}
              width={Math.abs(marquee.x2 - marquee.x1)}
              height={Math.abs(marquee.y2 - marquee.y1)}
              rx={4}
            />
          )}

          {activeGhost && renderGhostSvg(activeGhost)}
        </svg>

        {/* Positioned HTML badge directly centered above ghost notehead (avoids Chromium foreignObject offset quirk) */}
        {activeGhost && activeGhostBadgeLabel && (
          <div
            className={`sec-ghost-badge ${activeGhost.placementKind === 'chord' ? 'is-chord' : 'is-single'}`}
            style={{
              left: `${activeGhost.snapX}px`,
              top: `${Math.max(4, Math.min(activeGhost.snapY, activeGhost.staffTopY) - Math.max(12, activeGhost.lineSpacing * 1.35))}px`,
            }}
          >
            {activeGhostBadgeLabel}
          </div>
        )}

        {/* Full-sheet Transparent Handwriting Ink Canvas */}
        {mode === 'handwriting' && (
          <canvas
            ref={inkCanvasRef}
            className="sec-ink-canvas"
            onPointerDown={handleInkDown}
            onPointerMove={handleInkMove}
            onPointerUp={handleInkUp}
            onPointerCancel={handleInkCancel}
          />
        )}
      </div>

      {/* Floating Contextual Selection Action Pill (Single or Marquee Multi-Select) */}
      {mode === 'select' &&
        selectedTargets.length > 0 &&
        selectionPillStyle &&
        createPortal(
          <div
            className="sec-floating-pill"
            style={selectionPillStyle}
            role="toolbar"
            aria-label={t(lang, 'editor.modeSelect')}
            onClick={(e) => e.stopPropagation()}
          >
            <span className="sec-pill-count">
              {selectedTargets.length} {t(lang, 'editor.selCount')}
            </span>
            <button
              type="button"
              className="sec-pill-btn"
              onClick={() => handleBatchStepShift(1)}
              title={t(lang, 'editor.selPitchUp')}
            >
              <ArrowUp size={14} />
            </button>
            <button
              type="button"
              className="sec-pill-btn"
              onClick={() => handleBatchStepShift(-1)}
              title={t(lang, 'editor.selPitchDown')}
            >
              <ArrowDown size={14} />
            </button>
            <button
              type="button"
              className="sec-pill-btn"
              onClick={() => handleBatchAccidental(1)}
              title={t(lang, 'editor.accSharp')}
            >
              ♯
            </button>
            <button
              type="button"
              className="sec-pill-btn"
              onClick={() => handleBatchAccidental(-1)}
              title={t(lang, 'editor.accFlat')}
            >
              ♭
            </button>
            <button
              type="button"
              className="sec-pill-btn"
              onClick={() => handleBatchAccidental(0)}
              title={t(lang, 'editor.accNatural')}
            >
              ♮
            </button>
            <button
              type="button"
              className={`sec-pill-btn${durPopoverOpen ? ' is-accent' : ''}`}
              onClick={() => setDurPopoverOpen((open) => !open)}
              title={t(lang, 'editor.selDuration')}
              aria-expanded={durPopoverOpen}
            >
              <span className="ned-sym">{DURATION_GLYPH[primarySelectedInfo.dur]}</span>
            </button>
            <button
              type="button"
              className="sec-pill-btn"
              onClick={handleDuplicateSelection}
              title={t(lang, 'editor.selDuplicate')}
            >
              <Copy size={13} />
            </button>
            <button
              type="button"
              className="sec-pill-btn is-danger"
              onClick={handleDeleteSelection}
              title={t(lang, 'editor.selDelete')}
            >
              <Trash2 size={13} />
            </button>
            <button
              type="button"
              className="sec-pill-btn"
              onClick={() => onSelectedTargetsChange([])}
              title={t(lang, 'editor.selClear')}
            >
              <X size={13} />
            </button>
          </div>,
          document.body
        )}

      {/* Inline Duration & Subdivision Grouping Popover (Select Mode) */}
      {mode === 'select' &&
        selectedTargets.length > 0 &&
        durPopoverOpen &&
        durPopoverStyle &&
        createPortal(
          <div
            className="sec-dur-popover"
            style={durPopoverStyle}
            role="dialog"
            aria-label={t(lang, 'editor.selDuration')}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sec-dur-grid">
              {(['whole', 'half', 'quarter', 'eighth', '16th', '32nd'] as const).map((durItem) => (
                <button
                  key={durItem}
                  type="button"
                  className={`sec-pill-btn${primarySelectedInfo.dur === durItem ? ' is-accent' : ''}`}
                  onClick={() => handleBatchSetDuration(durItem)}
                  title={t(lang, DURATION_LABEL_KEY[durItem])}
                >
                  <span className="ned-sym">{DURATION_GLYPH[durItem]}</span>
                </button>
              ))}
              <button
                type="button"
                className={`sec-pill-btn${primarySelectedInfo.dots > 0 ? ' is-accent' : ''}`}
                onClick={handleBatchToggleDot}
                title={t(lang, 'editor.dot')}
              >
                •
              </button>
            </div>
            {selectedTargets.length >= 2 && (
              <div className="sec-group-row" aria-label={t(lang, 'editor.groupSubdivision')}>
                <button
                  type="button"
                  className="sec-pill-btn"
                  onClick={() => handleBatchGroup('eighth', false)}
                  title={t(lang, 'editor.groupEighth')}
                >
                  ♫ {t(lang, 'editor.groupEighth')}
                </button>
                <button
                  type="button"
                  className="sec-pill-btn"
                  onClick={() => handleBatchGroup('16th', false)}
                  title={t(lang, 'editor.group16th')}
                >
                  ♬ {t(lang, 'editor.group16th')}
                </button>
                <button
                  type="button"
                  className="sec-pill-btn"
                  onClick={() => handleBatchGroup('eighth', true)}
                  title={t(lang, 'editor.groupTriplet')}
                >
                  ³ {t(lang, 'editor.groupTriplet')}
                </button>
              </div>
            )}
          </div>,
          document.body
        )}

      {/* Floating Ink HUD (Handwriting Batch Mode) */}
      {mode === 'handwriting' &&
        createPortal(
          <div className="sec-ink-hud" role="toolbar" aria-label={t(lang, 'editor.modeHandwriting')}>
            <button
              type="button"
              className="sec-pill-btn sec-ink-mode-btn"
              onClick={cycleInkCommitMode}
              title={t(lang, 'editor.modeHandwriting')}
            >
              {inkCommitMode === 'measure-change'
                ? t(lang, 'editor.inkModeMeasure')
                : inkCommitMode === 'manual'
                  ? t(lang, 'editor.inkModeManual')
                  : t(lang, 'editor.inkModeSlow')}
            </button>
            {inkStrokeCount > 0 && (
              <>
                <span className="sec-pill-count">{inkStrokeCount}</span>
                <button
                  type="button"
                  className="sec-pill-btn"
                  onClick={undoLastInkStroke}
                  title={t(lang, 'editor.inkUndoStroke')}
                >
                  <Undo2 size={13} />
                </button>
                <button
                  type="button"
                  className="sec-pill-btn"
                  onClick={clearInk}
                  title={t(lang, 'editor.inkClear')}
                >
                  <X size={13} />
                </button>
                <button
                  type="button"
                  className="sec-pill-btn is-accent sec-ink-set-btn"
                  onClick={runInkRecognition}
                  title={t(lang, 'editor.inkRecognize')}
                >
                  <Check size={14} /> {t(lang, 'editor.inkSet')}
                </button>
              </>
            )}
          </div>,
          document.body
        )}

      {/* Recognition & Gesture Result Toast with Optional Instant Undo */}
      {inkToast &&
        createPortal(
          <div className="sec-ink-toast" role="status">
            <span>{inkToast.label}</span>
            {inkToast.applied && (
              <button
                type="button"
                className="sec-pill-btn"
                onClick={() => {
                  onUndo();
                  setInkToast(null);
                }}
              >
                <Undo2 size={13} /> {t(lang, 'editor.inkUndo')}
              </button>
            )}
          </div>,
          document.body
        )}
    </>
  );
};
