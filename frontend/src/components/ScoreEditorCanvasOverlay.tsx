import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Check,
  ClipboardPaste,
  Copy,
  Eraser,
  GripHorizontal,
  GripVertical,
  Hand,
  Minimize2,
  MoveVertical,
  PenTool,
  Stamp,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  addSlurBetweenNotes,
  applyMixedBeamsToTargets,
  batchApplyArticulation,
  batchDeleteNotes,
  batchModifyNotes,
  deleteHarmonyInMeasure,
  eraseNoteModifier,
  extractNoteClip,
  getMeasureHarmonies,
  getMeasureNoteSlots,
  getMeasureRehearsalMark,
  getScoreMeasureRhythmValidity,
  groupNotesIntoSubdivision,
  insertBlankMeasureAfter,
  insertMultiMeasureHairpin,
  insertNoteSmart,
  measureHasCustomBarline,
  pasteNoteClipIntoMeasure,
  pasteNoteClipWithTargets,
  reduceBeamedNotesOneLevel,
  setMeasureBarlineRepeat,
  setMeasureRehearsalMark,
  type ChordPlacementMode,
  type EditorAccidental,
  type EditorDots,
  type EditorDuration,
  type NotationInputMode,
  type NoteClipItem,
  type NoteTarget,
  type ScoreDynamicInfo,
  type ScoreHairpinInfo,
} from '../utils/musicXmlEditor';
import {
  extractScoreGeometry,
  findNearestNoteHit,
  findNotesInPolygon,
  resolvePointerPlacement,
  type GhostPlacement,
  type MeasureStaffGeometry,
  type RenderedNoteHit,
  type ScoreGeometryMap,
} from '../utils/scoreGeometry';
import {
  detectBarlineStroke,
  detectScribbleDeleteStroke,
  isQuickScribbleStroke,
  recognizeDirectInk,
  type DirectInkAction,
  type InkPoint,
  type InkStroke,
} from '../utils/directInkRecognizer';
import { t } from '../utils/i18n';
import type { UiLanguage } from '../utils/uiTheme';
import {
  resolveDragSnap,
  ToolbarSnapPreview,
  useToolbarDock,
  type SnapTarget,
} from '../utils/toolbarDockRegistry';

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
  onSeekMeasureBeat?: (measureNumber: number, beatOffset?: number) => void;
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
  onDrawingActiveChange?: (drawing: boolean) => void;
  onRequestZoomFocus?: (targetZoom: number | null, centerPoint?: { x: number; y: number }) => void;
  writingFocusActive?: boolean;
  canUndo?: boolean;
  pendingUndoHandlerRef?: React.MutableRefObject<(() => boolean) | null>;
  linearMode?: boolean;
  hairpins?: ScoreHairpinInfo[];
  dynamics?: ScoreDynamicInfo[];
  onUpdateHairpin?: (
    startMeasure: number,
    type: 'crescendo' | 'diminuendo',
    patch: {
      newStartMeasure?: number;
      newEndMeasure?: number;
      newStartBeat?: number;
      newEndBeat?: number;
      newType?: 'crescendo' | 'diminuendo';
      newStaff?: number;
      newPlacement?: 'above' | 'below';
    }
  ) => void;
  onDeleteHairpin?: (startMeasure: number, type: 'crescendo' | 'diminuendo') => void;
  onMoveDynamic?: (
    fromMeasure: number,
    value: string,
    toMeasure: number,
    directionIndex?: number,
    staff?: number,
    placement?: 'above' | 'below'
  ) => void;
  onDeleteDynamic?: (measureNumber: number, value: string, directionIndex?: number) => void;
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
const MULTI_TOUCH_INK_ABORT_MS = 650;
const MULTI_TOUCH_TAP_MAX_MS = 320;
const MULTI_TOUCH_TAP_MAX_PX = 18;
const MULTI_TOUCH_SWIPE_MIN_PX = 52;
const LIVE_PREVIEW_DEBOUNCE_MS = 240;
const PEN_MODE_STORAGE_KEY = 'musiscan_editor_pen_mode_v1';
const INK_COMMIT_MODE_ORDER: InkCommitMode[] = ['measure-change', 'manual', 'auto-slow'];
type PenInputMode = 'auto' | 'pen-only' | 'all';

const DURATION_TO_BEATS: Record<EditorDuration, number> = {
  whole: 4,
  half: 2,
  quarter: 1,
  eighth: 0.5,
  '16th': 0.25,
  '32nd': 0.125,
  '64th': 0.0625,
};

function loadPenInputMode(): PenInputMode {
  try {
    const raw = window.localStorage.getItem(PEN_MODE_STORAGE_KEY);
    if (raw === 'auto' || raw === 'pen-only' || raw === 'all') return raw;
  } catch {
    // ignore
  }
  return 'auto';
}

function formatBeatValue(val: number): string {
  const rounded = Math.round(val * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(/\.0$/, '');
}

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
  onSeekMeasureBeat,
  onBatchGroupSubdivision,
  onApplyHairpin,
  onPreviewMidi,
  onDrawingActiveChange: _onDrawingActiveChange,
  onRequestZoomFocus,
  writingFocusActive = false,
  canUndo = false,
  pendingUndoHandlerRef,
  linearMode = false,
  hairpins = [],
  dynamics = [],
  onUpdateHairpin,
  onDeleteHairpin,
  onMoveDynamic,
  onDeleteDynamic,
}) => {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const inkCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Draggable & Snappable Handwriting HUD (shares registry with main editor rail for inline & stacked docking)
  const {
    dockState: inkDockState,
    style: inkDockStyle,
    isVertical: inkIsVertical,
    observeElement: observeInkHud,
    setFloatingPos: setInkFloatingPos,
    commitSnap: commitInkSnap,
    setSnapPreview: setInkSnapPreview,
  } = useToolbarDock('editor-ink', mode === 'handwriting');
  const inkHudRef = useRef<HTMLDivElement | null>(null);
  const inkHudDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    pendingSnap: SnapTarget | null;
  } | null>(null);

  useEffect(() => {
    const el = inkHudRef.current;
    if (!el || mode !== 'handwriting') return;
    observeInkHud(el);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => observeInkHud(el));
    ro.observe(el);
    return () => ro.disconnect();
  }, [inkDockState.zone, mode, observeInkHud]);

  // Configurable vertical pen notehead drag (toggleable in Handwriting HUD)
  const [penNoteDragEnabled, setPenNoteDragEnabled] = useState<boolean>(() => {
    try {
      const raw = window.localStorage.getItem('musiscan_pen_note_drag_v1');
      return raw === null ? true : raw === '1';
    } catch {
      return true;
    }
  });
  const penDragRef = useRef<{
    hit: RenderedNoteHit;
    startX: number;
    startY: number;
    activeVertical: boolean;
    step: string;
    octave: number;
    snapY: number;
    pointerId: number;
    pressure?: number;
  } | null>(null);

  // Unified double-tap pan/zoom across handwriting, select, and manual modes
  const lastTapGestureRef = useRef<{
    t: number;
    clientX: number;
    clientY: number;
    hadDotStroke: boolean;
  } | null>(null);
  const doubleTapGestureRef = useRef<{
    startClientX: number;
    startClientY: number;
    startScrollLeft: number;
    startScrollTop: number;
    pointerId: number;
    moved: boolean;
    localX: number;
    localY: number;
  } | null>(null);

  // Authentic cloned Measure-1 OSMD SVG header for linear single-line mode
  const [stickyHeaderSvg, setStickyHeaderSvg] = useState<{
    html: string;
    width: number;
    height: number;
  } | null>(null);

  // Interactive Dynamics & Hairpins state
  const [selectedDynId, setSelectedDynId] = useState<string | null>(null);
  const [selectedHairpinKey, setSelectedHairpinKey] = useState<string | null>(null);
  const exprDragRef = useRef<{
    kind: 'dyn-move' | 'hp-start' | 'hp-end' | 'hp-move';
    id: string;
    startClientX: number;
    startClientY: number;
    origStart: number;
    origEnd: number;
    origStartBeat: number;
    origEndBeat: number;
    origStaff: number;
    origPlacement: 'above' | 'below';
    origSpanBeats: number;
    type?: 'crescendo' | 'diminuendo';
    dyn?: ScoreDynamicInfo;
    currentStart: number;
    currentEnd: number;
    currentStartBeat: number;
    currentEndBeat: number;
    currentStaff: number;
    currentPlacement: 'above' | 'below';
    moved: boolean;
  } | null>(null);
  const [exprDragPreview, setExprDragPreview] = useState<{
    id: string;
    startMeasure: number;
    endMeasure: number;
    startBeat?: number;
    endBeat?: number;
    staff: number;
    placement: 'above' | 'below';
    xStart?: number;
    xEnd?: number;
    y?: number;
    type?: 'crescendo' | 'diminuendo';
  } | null>(null);

  const invalidMeasureMap = useMemo(() => {
    const map = new Map<
      string,
      { measureNumber: number; staff: number; usedBeats: number; capacityBeats: number; status: 'over' | 'under' }
    >();
    if (!xml) return map;
    for (const item of getScoreMeasureRhythmValidity(xml)) {
      if (item.status === 'over' || item.status === 'under') {
        map.set(`${item.measureNumber}:${item.staff}`, {
          measureNumber: item.measureNumber,
          staff: item.staff,
          usedBeats: item.usedBeats,
          capacityBeats: item.capacityBeats,
          status: item.status,
        });
      }
    }
    return map;
  }, [xml]);

  const [noteClipboard, setNoteClipboard] = useState<NoteClipItem[] | null>(null);
  const stampPendingRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    localX: number;
    localY: number;
    moved: boolean;
  } | null>(null);

  const [geom, setGeom] = useState<ScoreGeometryMap | null>(null);
  const [overlaySize, setOverlaySize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [ghost, setGhost] = useState<GhostPlacement | null>(null);
  const [dragActive, setDragActive] = useState(false);

  // Select / drag / freeform lasso / clone-stamp states
  const [lassoPoints, setLassoPoints] = useState<Array<{ x: number; y: number }> | null>(null);
  const [stampClip, setStampClip] = useState<NoteClipItem[] | null>(null);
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
  const prevInkStaffRef = useRef<number | null>(null);
  const tapTargetStaffRef = useRef<number | null>(null);
  const startedOutsideAllStavesRef = useRef(false);
  const inkDrawingRef = useRef(false);
  const viewportRef = useRef<{ left: number; top: number; w: number; h: number }>({
    left: 0,
    top: 0,
    w: 1200,
    h: 800,
  });
  const [scrolledPastClef, setScrolledPastClef] = useState(false);
  const [clefHelperVisible, setClefHelperVisible] = useState(false);
  const clefHelperTimerRef = useRef<number | null>(null);
  const lastScrollPosRef = useRef<{ left: number; top: number }>({ left: 0, top: 0 });
  const prevZoomScaleRef = useRef<{ zoom: number; scale: number } | null>(null);

  const flashClefHelper = useCallback(
    (holdMs = 1050) => {
      const scroller = scrollContainerRef?.current;
      const past = Boolean(scroller && scroller.scrollLeft > 14);
      setScrolledPastClef((prev) => (prev === past ? prev : past));
      if (clefHelperTimerRef.current !== null) {
        window.clearTimeout(clefHelperTimerRef.current);
        clefHelperTimerRef.current = null;
      }
      if (!past) {
        setClefHelperVisible(false);
        return;
      }
      setClefHelperVisible(true);
      clefHelperTimerRef.current = window.setTimeout(() => {
        setClefHelperVisible(false);
        clefHelperTimerRef.current = null;
      }, holdMs);
    },
    [scrollContainerRef]
  );

  const setRailDimmed = useCallback((dim: boolean) => {
    document.querySelectorAll('.ned-rail-anchor').forEach((el) => {
      el.classList.toggle('is-dimmed', dim);
    });
  }, []);
  const inkTimerRef = useRef<number | null>(null);
  const livePreviewTimerRef = useRef<number | null>(null);
  const [inkStrokeCount, setInkStrokeCount] = useState(0);
  const [inkCommitMode, setInkCommitMode] = useState<InkCommitMode>('measure-change');
  const inkCommitModeRef = useRef<InkCommitMode>(inkCommitMode);
  inkCommitModeRef.current = inkCommitMode;
  const [livePreviewActions, setLivePreviewActions] = useState<DirectInkAction[]>([]);
  const [inkAudioPreview, setInkAudioPreview] = useState(true);
  const lastAudioPreviewKeyRef = useRef<string | null>(null);
  const [activeInkStaff, setActiveInkStaff] = useState<MeasureStaffGeometry | null>(null);
  const [inkToast, setInkToast] = useState<{ label: string; applied: boolean } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Stylus vs finger separation (universal-stylus-safe: only locks out finger after actual 'pen' event in auto mode)
  const [penMode, setPenMode] = useState<PenInputMode>(loadPenInputMode);
  const [hasHardwarePen, setHasHardwarePen] = useState(false);
  const isPenOnlyActive = penMode === 'pen-only' || (penMode === 'auto' && hasHardwarePen);
  const touchPanRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null);

  // Precision & hardware pen eraser states
  const [eraserActive, setEraserActive] = useState(false);
  const erasingNowRef = useRef(false);
  const eraserTrailRef = useRef<Array<{ x: number; y: number }>>([]);
  const erasedTargetsRef = useRef<Map<string, NoteTarget>>(new Map());
  const eraserStartPtRef = useRef<{ x: number; y: number } | null>(null);
  const eraserMovedRef = useRef(false);

  // Multi-touch guard refs (shared across manual, select, and handwriting)
  const activePointersRef = useRef<Map<number, TrackedPointer>>(new Map());
  const multiTouchLockRef = useRef(false);
  const lastMultiTouchEndRef = useRef(0);
  const multiTouchStateRef = useRef<{
    maxTouches: number;
    startTime: number;
    startMidX: number | null;
    startMidY: number | null;
    lastMidX: number | null;
    lastMidY: number | null;
    scrolledX: number;
    scrolledY: number;
    maxMovePx: number;
  }>({
    maxTouches: 0,
    startTime: 0,
    startMidX: null,
    startMidY: null,
    lastMidX: null,
    lastMidY: null,
    scrolledX: 0,
    scrolledY: 0,
    maxMovePx: 0,
  });

  // Single-pointer interaction refs
  const activePointerIdRef = useRef<number | null>(null);
  const lastPreviewMidiRef = useRef<number | null>(null);
  const manualDownRef = useRef(false);
  const selectDragRef = useRef<
    | null
    | {
        kind: 'lasso';
        points: Array<{ x: number; y: number }>;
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
    const timerIds: number[] = [];
    const onOrient = () => {
      refreshGeometry();
      timerIds.push(window.setTimeout(() => refreshGeometry(), 220));
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onOrient);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => refreshGeometry());
      if (containerRef.current) ro.observe(containerRef.current);
      if (scrollContainerRef?.current) ro.observe(scrollContainerRef.current);
    }
    return () => {
      timerIds.forEach((id) => window.clearTimeout(id));
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onOrient);
      ro?.disconnect();
    };
  }, [containerRef, refreshGeometry, scrollContainerRef]);

  // Capture an authentic 1:1 SVG clone of Measure 1's engraved clefs, brace, key & time signature
  // for the linear single-line editor view (fades to translucent opacity when scrolling past Measure 1).
  useEffect(() => {
    if (!linearMode || !geom || geom.measures.length === 0 || !containerRef.current) {
      setStickyHeaderSvg(null);
      return;
    }
    const svg = containerRef.current.querySelector('svg');
    if (!svg) {
      setStickyHeaderSvg(null);
      return;
    }
    const m1Num = Math.min(...geom.measures.map((m) => m.measureNumber));
    const m1Staves = geom.measures.filter((m) => m.measureNumber === m1Num);
    if (m1Staves.length === 0) {
      setStickyHeaderSvg(null);
      return;
    }
    const rawLeft = Math.max(...m1Staves.map((m) => m.noteAreaLeftX));
    const headerW = Math.max(46, Math.min(240, Math.ceil(rawLeft - 4)));
    const vb = svg.viewBox?.baseVal;
    const svgFullW = vb && vb.width > 0 ? vb.width : svg.getBoundingClientRect().width || overlaySize.w;
    const svgFullH = vb && vb.height > 0 ? vb.height : svg.getBoundingClientRect().height || overlaySize.h;
    const dispScale = overlaySize.w > 0 && svgFullW > 0 ? svgFullW / overlaySize.w : 1;
    const vbW = Math.ceil(headerW * dispScale);
    const vbH = Math.ceil(svgFullH);
    const outH = Math.ceil(overlaySize.h || svg.getBoundingClientRect().height || 180);

    try {
      const clone = svg.cloneNode(true) as SVGSVGElement;
      clone.setAttribute('viewBox', `0 0 ${vbW} ${vbH}`);
      clone.setAttribute('width', String(headerW));
      clone.setAttribute('height', String(outH));
      clone.style.display = 'block';
      clone.style.overflow = 'hidden';
      // Prune noteheads/beams/modifiers so the cloned header holds only clefs, brace, key & time sig
      clone
        .querySelectorAll('.vf-stavenote, .vf-beam, .vf-tuplet, .vf-curve, .vf-ties, .vf-textnote')
        .forEach((el) => el.remove());
      const html = new XMLSerializer().serializeToString(clone);
      setStickyHeaderSvg({ html, width: headerW, height: outH });
    } catch {
      setStickyHeaderSvg(null);
    }
  }, [containerRef, geom, linearMode, overlaySize.h, overlaySize.w, renderVersion]);

  // Clear stale ghosts/lasso/popovers when switching modes
  useEffect(() => {
    setGhost(null);
    setDragActive(false);
    setLassoPoints(null);
    setPitchDragGhost(null);
    setDurPopoverOpen(false);
    setStampClip(null);
    setEraserActive(false);
    erasingNowRef.current = false;
    eraserTrailRef.current = [];
    erasedTargetsRef.current.clear();
    touchPanRef.current = null;
    manualDownRef.current = false;
    selectDragRef.current = null;
    activePointerIdRef.current = null;
    activePointersRef.current.clear();
    multiTouchLockRef.current = false;
    multiTouchStateRef.current = {
      maxTouches: 0,
      startTime: 0,
      startMidX: null,
      startMidY: null,
      lastMidX: null,
      lastMidY: null,
      scrolledX: 0,
      scrolledY: 0,
      maxMovePx: 0,
    };
    setRailDimmed(false);
    if (mode !== 'handwriting') {
      if (inkTimerRef.current !== null) {
        window.clearTimeout(inkTimerRef.current);
        inkTimerRef.current = null;
      }
      if (livePreviewTimerRef.current !== null) {
        window.clearTimeout(livePreviewTimerRef.current);
        livePreviewTimerRef.current = null;
      }
      inkDrawingRef.current = false;
      inkStrokesRef.current = [];
      inkMeasureRef.current = null;
      inkStaffRef.current = null;
      startedOutsideAllStavesRef.current = false;
      setInkStrokeCount(0);
      setLivePreviewActions([]);
      setActiveInkStaff(null);
    }
  }, [mode, setRailDimmed]);

  useEffect(() => {
    if (selectedTargets.length === 0) {
      setDurPopoverOpen(false);
    }
  }, [selectedTargets.length]);

  useEffect(() => {
    return () => {
      if (inkTimerRef.current !== null) window.clearTimeout(inkTimerRef.current);
      if (livePreviewTimerRef.current !== null) window.clearTimeout(livePreviewTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (clefHelperTimerRef.current !== null) window.clearTimeout(clefHelperTimerRef.current);
      setRailDimmed(false);
    };
  }, [setRailDimmed]);

  // Flash transient clef helper briefly on zoom / pinch-scale changes in linear mode
  useEffect(() => {
    const prev = prevZoomScaleRef.current;
    prevZoomScaleRef.current = { zoom, scale: liveScale };
    if (!prev || !linearMode) return;
    if (Math.abs(prev.zoom - zoom) > 0.004 || Math.abs(prev.scale - liveScale) > 0.008) {
      flashClefHelper(1150);
    }
  }, [flashClefHelper, linearMode, liveScale, zoom]);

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

  // ---------- DIRECT HANDWRITING INK CANVAS (viewport-pinned + 120fps incremental) ----------
  const syncCanvasViewport = useCallback((): { left: number; top: number; w: number; h: number; dpr: number } => {
    const scroller = scrollContainerRef?.current;
    const container = containerRef.current;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const liveScrollW = container ? container.scrollWidth || container.clientWidth || 0 : 0;
    const liveScrollH = container ? container.scrollHeight || container.clientHeight || 0 : 0;
    const rawW = scroller ? scroller.clientWidth || liveScrollW || overlaySize.w : liveScrollW || overlaySize.w;
    const rawH = scroller ? scroller.clientHeight || liveScrollH || overlaySize.h : liveScrollH || overlaySize.h;
    const maxW = Math.max(1, Math.round(Math.max(liveScrollW, overlaySize.w, rawW)));
    const maxH = Math.max(1, Math.round(Math.max(liveScrollH, overlaySize.h, rawH)));
    const vpW = Math.max(1, Math.min(2048, rawW || maxW, maxW));
    const vpH = Math.max(1, Math.min(1600, rawH || maxH, maxH));
    const vpLeft = scroller ? Math.max(0, Math.min(Math.max(0, maxW - vpW), scroller.scrollLeft)) : 0;
    const vpTop = scroller ? Math.max(0, Math.min(Math.max(0, maxH - vpH), scroller.scrollTop)) : 0;
    viewportRef.current = { left: vpLeft, top: vpTop, w: vpW, h: vpH };
    const canvas = inkCanvasRef.current;
    if (canvas) {
      const targetCw = Math.round(vpW * dpr);
      const targetCh = Math.round(vpH * dpr);
      if (canvas.width !== targetCw || canvas.height !== targetCh) {
        canvas.width = targetCw;
        canvas.height = targetCh;
      }
      canvas.style.width = `${vpW}px`;
      canvas.style.height = `${vpH}px`;
      canvas.style.transform = `translate3d(${Math.round(vpLeft)}px, ${Math.round(vpTop)}px, 0)`;
    }
    return { left: vpLeft, top: vpTop, w: vpW, h: vpH, dpr };
  }, [containerRef, overlaySize.h, overlaySize.w, scrollContainerRef]);

  const redrawInk = useCallback(() => {
    const canvas = inkCanvasRef.current;
    if (!canvas) return;
    const { left: vpLeft, top: vpTop, w: vpW, h: vpH, dpr } = syncCanvasViewport();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, -vpLeft * dpr, -vpTop * dpr);
    ctx.clearRect(vpLeft, vpTop, vpW, vpH);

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

    // Crisp pressure- & velocity-sensitive calligraphic ink strokes
    ctx.save();
    ctx.strokeStyle = '#0284c7';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const stroke of inkStrokesRef.current) {
      if (stroke.length === 0) continue;
      if (stroke.length === 1) {
        const p0 = stroke[0];
        const r = p0.p && p0.p > 0 && Math.abs(p0.p - 0.5) > 0.02 ? 1.5 + p0.p * 2.2 : 2.2;
        ctx.fillStyle = '#0284c7';
        ctx.beginPath();
        ctx.arc(p0.x, p0.y, r, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      let prevW = 2.6;
      for (let i = 1; i < stroke.length; i++) {
        const a = stroke[i - 1];
        const b = stroke[i];
        let targetW = 2.6;
        if (typeof b.p === 'number' && b.p > 0 && Math.abs(b.p - 0.5) > 0.02) {
          targetW = 1.5 + Math.min(1, b.p) * 2.9;
        } else if (typeof a.t === 'number' && typeof b.t === 'number' && b.t > a.t) {
          const dist = Math.hypot(b.x - a.x, b.y - a.y);
          const speed = dist / Math.max(1, b.t - a.t); // px / ms
          targetW = Math.max(1.9, Math.min(3.6, 3.6 - speed * 1.4));
        }
        prevW = prevW * 0.65 + targetW * 0.35;
        ctx.lineWidth = prevW;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
    ctx.restore();

    // Translucent red trail while erasing
    if (eraserTrailRef.current.length > 1) {
      ctx.save();
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.55)';
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(eraserTrailRef.current[0].x, eraserTrailRef.current[0].y);
      for (let i = 1; i < eraserTrailRef.current.length; i++) {
        ctx.lineTo(eraserTrailRef.current[i].x, eraserTrailRef.current[i].y);
      }
      ctx.stroke();
      ctx.restore();
    }
  }, [activeInkStaff, syncCanvasViewport]);

  /** Draws ONLY the newest ink segment for silky-smooth 120fps stylus tracking. */
  const drawLastInkSegment = useCallback((a: InkPoint, b: InkPoint) => {
    const canvas = inkCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const { left: vpLeft, top: vpTop } = viewportRef.current;
    let targetW = 2.6;
    if (typeof b.p === 'number' && b.p > 0 && Math.abs(b.p - 0.5) > 0.02) {
      targetW = 1.5 + Math.min(1, b.p) * 2.9;
    } else if (typeof a.t === 'number' && typeof b.t === 'number' && b.t > a.t) {
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const speed = dist / Math.max(1, b.t - a.t);
      targetW = Math.max(1.9, Math.min(3.6, 3.6 - speed * 1.4));
    }
    ctx.setTransform(dpr, 0, 0, dpr, -vpLeft * dpr, -vpTop * dpr);
    ctx.strokeStyle = '#0284c7';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = targetW;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }, []);

  // Reposition viewport-pinned canvas passively on scroll & flash transient clef helper
  useEffect(() => {
    const scroller = scrollContainerRef?.current;
    if (!scroller) return;
    lastScrollPosRef.current = { left: scroller.scrollLeft, top: scroller.scrollTop };
    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const dx = Math.abs(scroller.scrollLeft - lastScrollPosRef.current.left);
        const dy = Math.abs(scroller.scrollTop - lastScrollPosRef.current.top);
        lastScrollPosRef.current = { left: scroller.scrollLeft, top: scroller.scrollTop };
        if (dx > 1 || dy > 1) {
          flashClefHelper(1050);
        } else {
          const past = scroller.scrollLeft > 14;
          setScrolledPastClef((prev) => (prev === past ? prev : past));
          if (!past) setClefHelperVisible(false);
        }
        if (mode === 'handwriting') {
          const hadWork =
            inkStrokesRef.current.length > 0 ||
            erasingNowRef.current ||
            inkStaffRef.current !== null;
          if (hadWork) {
            redrawInk();
          } else {
            syncCanvasViewport();
          }
        }
      });
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      scroller.removeEventListener('scroll', onScroll);
    };
  }, [flashClefHelper, mode, redrawInk, scrollContainerRef, syncCanvasViewport]);

  useEffect(() => {
    if (mode === 'handwriting') {
      redrawInk();
    }
  }, [mode, overlaySize.h, overlaySize.w, redrawInk, renderVersion, zoom]);

  const clearInk = useCallback(() => {
    if (inkTimerRef.current !== null) {
      window.clearTimeout(inkTimerRef.current);
      inkTimerRef.current = null;
    }
    if (livePreviewTimerRef.current !== null) {
      window.clearTimeout(livePreviewTimerRef.current);
      livePreviewTimerRef.current = null;
    }
    inkStrokesRef.current = [];
    inkMeasureRef.current = null;
    inkStaffRef.current = null;
    startedOutsideAllStavesRef.current = false;
    inkDrawingRef.current = false;
    erasingNowRef.current = false;
    eraserTrailRef.current = [];
    erasedTargetsRef.current.clear();
    lastAudioPreviewKeyRef.current = null;
    setInkStrokeCount(0);
    setLivePreviewActions([]);
    setActiveInkStaff(null);
    setRailDimmed(false);
    const canvas = inkCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, [setRailDimmed]);

  const scheduleLivePreview = useCallback(() => {
    if (livePreviewTimerRef.current !== null) {
      window.clearTimeout(livePreviewTimerRef.current);
    }
    livePreviewTimerRef.current = window.setTimeout(() => {
      livePreviewTimerRef.current = null;
      if (!geom || inkStrokesRef.current.length === 0) {
        setLivePreviewActions([]);
        return;
      }
      try {
        const preview = recognizeDirectInk(inkStrokesRef.current, geom);
        setLivePreviewActions(preview);
        if (inkAudioPreview && preview.length > 0) {
          const pitched = preview.filter(
            (a) => (a.kind === 'insert' && !a.isRest) || a.kind === 'chord'
          );
          const latest = pitched[pitched.length - 1];
          if (latest) {
            const key = `${pitched.length}:${latest.label}`;
            if (lastAudioPreviewKeyRef.current !== key) {
              lastAudioPreviewKeyRef.current = key;
              if (latest.kind === 'insert') {
                onPreviewMidi(pitchToMidi(latest.step, latest.octave, latest.alter ?? accidental));
              } else if (latest.kind === 'chord' && latest.notes.length > 0) {
                onPreviewMidi(
                  pitchToMidi(
                    latest.notes[0].step,
                    latest.notes[0].octave,
                    latest.notes[0].alter ?? accidental
                  )
                );
              }
            }
          }
        }
      } catch {
        setLivePreviewActions([]);
      }
    }, LIVE_PREVIEW_DEBOUNCE_MS);
  }, [accidental, geom, inkAudioPreview, onPreviewMidi]);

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

    stampPendingRef.current = null;
    penDragRef.current = null;
    selectDragRef.current = null;
    setLassoPoints(null);
    setPitchDragGhost(null);
    erasingNowRef.current = false;
    eraserTrailRef.current = [];
    erasedTargetsRef.current.clear();
    setRailDimmed(false);

    // Unconditionally pop the active in-progress stroke, then any trailing stroke started within MULTI_TOUCH_INK_ABORT_MS
    if (inkDrawingRef.current || inkStrokesRef.current.length > 0) {
      const now = Date.now();
      let popped = false;
      if (inkDrawingRef.current && inkStrokesRef.current.length > 0) {
        inkStrokesRef.current.pop();
        popped = true;
      }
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
          inkStaffRef.current = null;
          setActiveInkStaff(null);
          setLivePreviewActions([]);
        }
        redrawInk();
      }
    }
  }, [redrawInk, setRailDimmed]);

  const resetMultiTouchState = useCallback(() => {
    activePointersRef.current.clear();
    multiTouchLockRef.current = false;
    startedOutsideAllStavesRef.current = false;
    touchPanRef.current = null;
    multiTouchStateRef.current = {
      maxTouches: 0,
      startTime: 0,
      startMidX: null,
      startMidY: null,
      lastMidX: null,
      lastMidY: null,
      scrolledX: 0,
      scrolledY: 0,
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

  // Native capture-phase touch guard: immediately cancels & ignores ink/pen input the instant 2+ fingers touch down
  useEffect(() => {
    const target = scrollContainerRef?.current ?? overlayRef.current;
    if (!target) return;
    const onTouchStartCapture = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        multiTouchLockRef.current = true;
        touchPanRef.current = null;
        abortActiveSingleTouch();
      }
    };
    const onTouchEndCapture = (e: TouchEvent) => {
      if (e.touches.length === 0 && multiTouchLockRef.current) {
        lastMultiTouchEndRef.current = Date.now();
        multiTouchLockRef.current = false;
        activePointersRef.current.clear();
      }
    };
    target.addEventListener('touchstart', onTouchStartCapture, { capture: true, passive: true });
    target.addEventListener('touchend', onTouchEndCapture, { capture: true, passive: true });
    target.addEventListener('touchcancel', onTouchEndCapture, { capture: true, passive: true });
    return () => {
      target.removeEventListener('touchstart', onTouchStartCapture, { capture: true });
      target.removeEventListener('touchend', onTouchEndCapture, { capture: true });
      target.removeEventListener('touchcancel', onTouchEndCapture, { capture: true });
    };
  }, [abortActiveSingleTouch, scrollContainerRef]);

  const registerPointerType = useCallback((e: React.PointerEvent) => {
    if (e.pointerType === 'pen' && !hasHardwarePen) {
      setHasHardwarePen(true);
    }
  }, [hasHardwarePen]);

  const shouldFingerPan = useCallback(
    (e: React.PointerEvent): boolean => isPenOnlyActive && e.pointerType === 'touch',
    [isPenOnlyActive]
  );

  const trackPointerDown = useCallback(
    (e: React.PointerEvent): boolean => {
      registerPointerType(e);
      const now = Date.now();
      const map = activePointersRef.current;
      // Prune stale ghost pointers (e.g. dropped pointerup after mobile app switch / rotation)
      for (const [pid, ptr] of map.entries()) {
        if (now - ptr.t > 3500) {
          map.delete(pid);
        }
      }

      if (multiTouchLockRef.current) {
        map.set(e.pointerId, {
          startX: e.clientX,
          startY: e.clientY,
          x: e.clientX,
          y: e.clientY,
          t: now,
        });
        multiTouchStateRef.current.maxTouches = Math.max(
          multiTouchStateRef.current.maxTouches,
          map.size
        );
        return true;
      }

      if (e.pointerType !== 'pen' && now - lastMultiTouchEndRef.current < 160) {
        return true;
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
        mt.startMidX = null;
        mt.startMidY = null;
        mt.lastMidX = null;
        mt.lastMidY = null;
        mt.scrolledX = 0;
        mt.scrolledY = 0;
        mt.maxMovePx = 0;
        if (shouldFingerPan(e)) {
          touchPanRef.current = { pointerId: e.pointerId, lastX: e.clientX, lastY: e.clientY };
          return true;
        }
        return false;
      }

      if (map.size >= 2) {
        touchPanRef.current = null;
        mt.maxTouches = Math.max(mt.maxTouches, map.size);
        if (!multiTouchLockRef.current) {
          let earliest = now;
          for (const p of map.values()) {
            if (p.t < earliest) earliest = p.t;
          }
          mt.startTime = earliest;
          mt.scrolledX = 0;
          mt.scrolledY = 0;
          multiTouchLockRef.current = true;
          abortActiveSingleTouch();
        }
        const mid = getFirstTwoMidpoint();
        if (mid && mt.startMidX === null) {
          mt.startMidX = mid.x;
          mt.startMidY = mid.y;
        }
        mt.lastMidX = mid?.x ?? null;
        mt.lastMidY = mid?.y ?? null;
        return true;
      }

      return multiTouchLockRef.current;
    },
    [abortActiveSingleTouch, getFirstTwoMidpoint, registerPointerType, shouldFingerPan]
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

      // 1-finger panning when hardware pen mode is active
      if (touchPanRef.current && touchPanRef.current.pointerId === e.pointerId && map.size === 1) {
        const dx = e.clientX - touchPanRef.current.lastX;
        const dy = e.clientY - touchPanRef.current.lastY;
        touchPanRef.current.lastX = e.clientX;
        touchPanRef.current.lastY = e.clientY;
        const scrollEl = scrollContainerRef?.current;
        if (scrollEl && (dx !== 0 || dy !== 0)) {
          scrollEl.scrollLeft -= dx;
          scrollEl.scrollTop -= dy;
        }
        return true;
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
              mt.scrolledX += dx;
              mt.scrolledY += dy;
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
      const wasTouchPan = touchPanRef.current?.pointerId === e.pointerId;
      if (wasTouchPan) touchPanRef.current = null;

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
        const totalDx =
          mt.startMidX !== null && mt.scrolledX !== 0 ? mt.scrolledX : 0;
        const totalDy =
          mt.startMidY !== null && mt.scrolledY !== 0 ? mt.scrolledY : 0;
        const scrolledX = mt.scrolledX;
        const scrolledY = mt.scrolledY;

        if (wasLocked) {
          lastMultiTouchEndRef.current = Date.now();
        }
        multiTouchLockRef.current = false;
        mt.maxTouches = 0;
        mt.startTime = 0;
        mt.startMidX = null;
        mt.startMidY = null;
        mt.lastMidX = null;
        mt.lastMidY = null;
        mt.scrolledX = 0;
        mt.scrolledY = 0;
        mt.maxMovePx = 0;

        if (wasLocked && allowTapGesture) {
          // Pure stationary multi-finger taps only — zero conflict with 2-finger pan/scroll/pinch-zoom!
          if (maxTouches === 2 && elapsed < 240 && maxMovePx < 12) {
            if (pendingUndoHandlerRef?.current?.()) {
              showToast(t(lang, 'editor.inkUndoStroke'), false);
            } else {
              onUndo();
              showToast(t(lang, 'editor.undoToast'), false);
            }
          } else if (maxTouches === 3 && elapsed < 280 && maxMovePx < 14 && onRedo) {
            onRedo();
            showToast(t(lang, 'editor.redoToast'), false);
          }
        }
      }
      return wasLocked || wasTouchPan;
    },
    [getFirstTwoMidpoint, lang, onRedo, onUndo, pendingUndoHandlerRef, showToast]
  );

  const tryStartDoubleTap = useCallback(
    (e: React.PointerEvent, localPt: { x: number; y: number }, popStrayDot = false): boolean => {
      const prev = lastTapGestureRef.current;
      const now = Date.now();
      if (prev && now - prev.t <= 340 && Math.hypot(e.clientX - prev.clientX, e.clientY - prev.clientY) <= 34) {
        lastTapGestureRef.current = null;
        if (popStrayDot && prev.hadDotStroke && inkStrokesRef.current.length > 0) {
          inkStrokesRef.current.pop();
          setInkStrokeCount(inkStrokesRef.current.length);
          redrawInk();
        }
        setLassoPoints(null);
        selectDragRef.current = null;
        setGhost(null);
        const scroller = scrollContainerRef?.current;
        doubleTapGestureRef.current = {
          startClientX: e.clientX,
          startClientY: e.clientY,
          startScrollLeft: scroller?.scrollLeft ?? 0,
          startScrollTop: scroller?.scrollTop ?? 0,
          pointerId: e.pointerId,
          moved: false,
          localX: localPt.x,
          localY: localPt.y,
        };
        return true;
      }
      return false;
    },
    [redrawInk, scrollContainerRef]
  );

  const handleDoubleTapMove = useCallback(
    (e: React.PointerEvent): boolean => {
      const dt = doubleTapGestureRef.current;
      if (!dt) return false;
      e.preventDefault();
      const dx = e.clientX - dt.startClientX;
      const dy = e.clientY - dt.startClientY;
      if (!dt.moved && Math.hypot(dx, dy) > 6) dt.moved = true;
      const scroller = scrollContainerRef?.current;
      if (scroller) {
        scroller.scrollLeft = dt.startScrollLeft - dx;
        scroller.scrollTop = dt.startScrollTop - dy;
      }
      return true;
    },
    [scrollContainerRef]
  );

  const handleDoubleTapUp = useCallback((): boolean => {
    const dt = doubleTapGestureRef.current;
    if (!dt) return false;
    doubleTapGestureRef.current = null;
    if (!dt.moved && onRequestZoomFocus) {
      if (writingFocusActive) {
        onRequestZoomFocus(null);
      } else {
        onRequestZoomFocus(1.75, { x: dt.localX, y: dt.localY });
      }
    }
    return true;
  }, [onRequestZoomFocus, writingFocusActive]);

  // ---------- MANUAL MODE POINTER HANDLERS ----------
  const handleManualMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (handleDoubleTapMove(e)) return;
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
    const pt = toLocalCoords(e.clientX, e.clientY);
    if (tryStartDoubleTap(e, pt, false)) return;
    activePointerIdRef.current = e.pointerId;
    manualDownRef.current = true;
    lastPreviewMidiRef.current = null;
    setDragActive(true);
    const placement = resolvePointerPlacement(geom, pt.x, pt.y, chordMode, isRest);
    setGhost(placement);
    if (placement) {
      onActiveMeasureChange?.(placement.measureNumber);
      onSeekMeasureBeat?.(placement.measureNumber, placement.targetBeatOffset);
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
    if (handleDoubleTapUp()) return;
    if (trackPointerEnd(e, true)) return;
    if (stampPendingRef.current) {
      const sp = stampPendingRef.current;
      stampPendingRef.current = null;
      if (!sp.moved && stampClip && stampClip.length > 0 && geom) {
        const hitStaff = geom.measures.find(
          (m) =>
            sp.localX >= m.x - 10 &&
            sp.localX <= m.x + m.width + 10 &&
            sp.localY >= m.staffTopY - m.lineSpacing * 3.5 &&
            sp.localY <= m.staffBottomY + m.lineSpacing * 3.5
        );
        if (hitStaff) {
          const nextXml = pasteNoteClipIntoMeasure(
            xml,
            hitStaff.measureNumber,
            hitStaff.staff,
            stampClip
          );
          if (nextXml !== xml) {
            const firstPitched = stampClip.find((c) => !c.isRest && c.notes.length > 0);
            if (firstPitched) {
              const n0 = firstPitched.notes[0];
              onPreviewMidi(pitchToMidi(n0.step, n0.octave, n0.alter));
            }
            onActiveMeasureChange?.(hitStaff.measureNumber);
            onApplyXml(nextXml, { measureNumber: hitStaff.measureNumber });
            showToast(`${t(lang, 'editor.stampTool')} → T.${hitStaff.measureNumber}`, true);
          }
        }
      }
      return;
    }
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

  // ---------- SELECT, FREEFORM LASSO & CLONE-STAMP HANDLERS ----------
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

    const pt = toLocalCoords(e.clientX, e.clientY);
    if (tryStartDoubleTap(e, pt, false)) return;

    // Clone-Stamp mode: defer placement until stationary single-pointer UP (never triggers on pan/double-swipe!)
    if (stampClip && stampClip.length > 0) {
      stampPendingRef.current = {
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        localX: pt.x,
        localY: pt.y,
        moved: false,
      };
      return;
    }

    setPitchDragGhost(null);
    setLassoPoints(null);
    activePointerIdRef.current = e.pointerId;
    lastPreviewMidiRef.current = null;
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
      const pts = [{ x: pt.x, y: pt.y }];
      selectDragRef.current = {
        kind: 'lasso',
        points: pts,
      };
      setLassoPoints(pts);
    }
  };

  const handleSelectMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (handleDoubleTapMove(e)) return;
    if (trackPointerMove(e)) return;
    if (stampPendingRef.current) {
      const sp = stampPendingRef.current;
      if (Math.hypot(e.clientX - sp.startClientX, e.clientY - sp.startClientY) > 10) {
        sp.moved = true;
      }
      return;
    }
    const st = selectDragRef.current;
    if (!st || !geom) return;
    const pt = toLocalCoords(e.clientX, e.clientY);

    if (st.kind === 'lasso') {
      const last = st.points[st.points.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 4) {
        st.points.push({ x: pt.x, y: pt.y });
        setLassoPoints([...st.points]);
      }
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
    if (handleDoubleTapUp()) return;
    if (trackPointerEnd(e, true)) return;
    if (stampPendingRef.current) {
      const sp = stampPendingRef.current;
      stampPendingRef.current = null;
      if (!sp.moved && stampClip && stampClip.length > 0 && geom) {
        const hitStaff = geom.measures.find(
          (m) =>
            sp.localX >= m.x - 10 &&
            sp.localX <= m.x + m.width + 10 &&
            sp.localY >= m.staffTopY - m.lineSpacing * 3.5 &&
            sp.localY <= m.staffBottomY + m.lineSpacing * 3.5
        );
        if (hitStaff) {
          const nextXml = pasteNoteClipIntoMeasure(
            xml,
            hitStaff.measureNumber,
            hitStaff.staff,
            stampClip
          );
          if (nextXml !== xml) {
            const firstPitched = stampClip.find((c) => !c.isRest && c.notes.length > 0);
            if (firstPitched) {
              const n0 = firstPitched.notes[0];
              onPreviewMidi(pitchToMidi(n0.step, n0.octave, n0.alter));
            }
            onActiveMeasureChange?.(hitStaff.measureNumber);
            onApplyXml(nextXml, { measureNumber: hitStaff.measureNumber });
            showToast(`${t(lang, 'editor.stampTool')} → T.${hitStaff.measureNumber}`, true);
          }
        }
      }
      return;
    }
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    const st = selectDragRef.current;
    selectDragRef.current = null;
    activePointerIdRef.current = null;
    lastPreviewMidiRef.current = null;
    setPitchDragGhost(null);
    setLassoPoints(null);
    if (!st || !geom) return;

    if (st.kind === 'lasso') {
      const pt = toLocalCoords(e.clientX, e.clientY);
      const pts = st.points;
      let pathLen = 0;
      for (let i = 1; i < pts.length; i++) {
        pathLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      }
      if (pts.length < 3 || pathLen < 16) {
        onSelectedTargetsChange([]);
        lastTapGestureRef.current = {
          t: Date.now(),
          clientX: e.clientX,
          clientY: e.clientY,
          hadDotStroke: false,
        };
      } else {
        const hits = findNotesInPolygon(geom, [...pts, pt]);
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
    stampPendingRef.current = null;
    selectDragRef.current = null;
    activePointerIdRef.current = null;
    setLassoPoints(null);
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
      const batchSeqByKey = new Map<
        string,
        { lastX: number; nextAtIdx: number | undefined; nextBeatOffset: number | undefined }
      >();
      const initialNoteXsByKey = new Map<string, number[]>();
      if (geom) {
        for (const m of geom.measures) {
          const k = `${m.measureNumber}:${m.staff}`;
          const xs = initialNoteXsByKey.get(k) ?? [];
          for (const n of m.notes) {
            if (!n.isRest) xs.push(n.x);
          }
          initialNoteXsByKey.set(k, xs);
        }
      }
      const beamGroupTargets = new Map<number, { targets: NoteTarget[]; isTriplet: boolean }>();
      let lastCursorTarget: EditorCursorTarget | undefined;
      const labels: string[] = [];
      let previewMidi: number | null = null;

      const actionDurationBeats = (
        durType: EditorDuration,
        dotted: boolean,
        isTriplet?: boolean,
        isGrace?: boolean
      ): number => {
        if (isGrace) return 0;
        const base = DURATION_TO_BEATS[durType] ?? 1;
        return base * (dotted ? 1.5 : 1) * (isTriplet ? 2 / 3 : 1);
      };

      const resolveBatchPlacement = (
        measureNumber: number,
        staff: number,
        actX: number,
        origAtIdx: number | undefined,
        origBeatOffset: number | undefined
      ): { atIdx: number | undefined; beatOffset: number | undefined } => {
        const key = `${measureNumber}:${staff}`;
        const prevSeq = batchSeqByKey.get(key);
        if (prevSeq) {
          const existingXs = initialNoteXsByKey.get(key) ?? [];
          const hasExistingBetween = existingXs.some(
            (ex) => ex > prevSeq.lastX + 4 && ex < actX - 4
          );
          if (!hasExistingBetween) {
            return {
              atIdx: prevSeq.nextAtIdx,
              beatOffset: prevSeq.nextBeatOffset,
            };
          }
        }
        return {
          atIdx:
            origAtIdx !== undefined
              ? origAtIdx + (insertedCountByMeasure.get(measureNumber) ?? 0)
              : undefined,
          beatOffset: origBeatOffset,
        };
      };

      for (const act of actions) {
        if (act.label) labels.push(act.label);
        const xmlBefore = nextXml;
        if (act.kind === 'delete') {
          if (act.targets.length > 0) {
            nextXml =
              act.modifier === 'dot' || act.modifier === 'accidental' || act.modifier === 'beam'
                ? act.modifier === 'beam'
                  ? reduceBeamedNotesOneLevel(nextXml, act.targets)
                  : eraseNoteModifier(nextXml, act.targets[0], act.modifier)
                : batchDeleteNotes(nextXml, act.targets);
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
        } else if (act.kind === 'articulation') {
          nextXml = batchApplyArticulation(nextXml, [act.target], act.articulation);
          if (nextXml !== xmlBefore) {
            changed = true;
            stepXmls.push(nextXml);
            lastCursorTarget = { measureNumber: act.target.measureNumber };
          }
          onActiveMeasureChange?.(act.target.measureNumber);
        } else if (act.kind === 'barline') {
          nextXml = insertBlankMeasureAfter(nextXml, act.measureNumber);
          if (nextXml !== xmlBefore) {
            changed = true;
            stepXmls.push(nextXml);
            lastCursorTarget = { measureNumber: act.measureNumber + 1 };
          }
          onActiveMeasureChange?.(act.measureNumber + 1);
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
          const resolvedPlace =
            act.placementKind === 'single'
              ? resolveBatchPlacement(
                  act.measureNumber,
                  act.staff,
                  act.x,
                  act.atNoteIndex,
                  act.targetBeatOffset
                )
              : { atIdx: undefined, beatOffset: undefined };
          const effAtIdx = resolvedPlace.atIdx;
          const effBeatOffset = resolvedPlace.beatOffset;
          nextXml = insertNoteSmart(nextXml, act.measureNumber, {
            staff: act.staff,
            step: act.step,
            octave: act.octave,
            alter: effAlter,
            durationType: act.durationType,
            dots: act.dotted ? 1 : 0,
            isRest: act.isRest,
            isGrace: act.isGrace,
            isTriplet: act.isTriplet,
            placementKind: act.placementKind,
            chordTargetNoteIndex: act.chordTargetNoteIndex,
            atNoteIndex: effAtIdx,
            targetBeatOffset: act.placementKind === 'single' ? effBeatOffset : undefined,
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
            if (act.placementKind === 'single') {
              const durBeats = actionDurationBeats(
                act.durationType,
                act.dotted,
                act.isTriplet,
                act.isGrace
              );
              const baseBeat =
                typeof newSlot?.beatOffset === 'number'
                  ? newSlot.beatOffset
                  : typeof effBeatOffset === 'number'
                    ? effBeatOffset
                    : 0;
              batchSeqByKey.set(`${act.measureNumber}:${act.staff}`, {
                lastX: act.x,
                nextAtIdx: newSlot ? newSlot.noteIndex + 1 : undefined,
                nextBeatOffset: baseBeat + durBeats,
              });
            }
            if (newSlot && !act.isRest && !act.isGrace && act.beamGroupId !== undefined) {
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
              beatOffset: newSlot?.beatOffset ?? effBeatOffset,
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
          const resolvedPlace =
            act.chordTargetNoteIndex === undefined
              ? resolveBatchPlacement(
                  act.measureNumber,
                  act.staff,
                  act.x,
                  act.atNoteIndex,
                  act.targetBeatOffset
                )
              : { atIdx: undefined, beatOffset: undefined };
          const effAtIdx = resolvedPlace.atIdx;
          const effBeatOffset = resolvedPlace.beatOffset;
          let chordAnchorIdx: number | undefined = act.chordTargetNoteIndex;
          let rootBeatOffset: number | undefined = effBeatOffset;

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
              targetBeatOffset: !useChord ? effBeatOffset : undefined,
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
                const durBeats = actionDurationBeats(
                  act.durationType,
                  act.dotted,
                  act.isTriplet,
                  false
                );
                batchSeqByKey.set(`${act.measureNumber}:${act.staff}`, {
                  lastX: act.x,
                  nextAtIdx: lastInGroup + 1,
                  nextBeatOffset: (rootSlot.beatOffset ?? effBeatOffset ?? 0) + durBeats,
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
      startedOutsideAllStavesRef.current = false;
      setActiveInkStaff(null);
      setLivePreviewActions([]);
    } else {
      scheduleLivePreview();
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
  }, [inkCommitMode, redrawInk, runInkRecognition, scheduleLivePreview]);

  useEffect(() => {
    if (!pendingUndoHandlerRef) return;
    pendingUndoHandlerRef.current = () => {
      if (inkStrokesRef.current.length > 0) {
        undoLastInkStroke();
        return true;
      }
      return false;
    };
    return () => {
      if (pendingUndoHandlerRef.current) pendingUndoHandlerRef.current = null;
    };
  }, [pendingUndoHandlerRef, undoLastInkStroke]);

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

  const cyclePenMode = useCallback(() => {
    const order: PenInputMode[] = ['auto', 'pen-only', 'all'];
    const next = order[(order.indexOf(penMode) + 1) % order.length];
    setPenMode(next);
    try {
      window.localStorage.setItem(PEN_MODE_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, [penMode]);

  const isEraserPointer = useCallback(
    (e: React.PointerEvent): boolean =>
      eraserActive ||
      e.button === 5 ||
      (e.buttons & 32) !== 0,
    [eraserActive]
  );

  const findCustomBarlineAtPoint = useCallback(
    (x: number, y: number): number | null => {
      if (!geom || !xml) return null;
      for (const m of geom.measures) {
        const tolX = Math.max(18, m.lineSpacing * 1.9);
        const minY = m.staffTopY - m.lineSpacing;
        const maxY = m.staffBottomY + m.lineSpacing;
        if (y < minY || y > maxY) continue;
        const nearRight = Math.abs(x - (m.x + m.width)) <= tolX;
        const nearLeft = Math.abs(x - m.x) <= tolX;
        if ((nearRight || nearLeft) && measureHasCustomBarline(xml, m.measureNumber)) {
          return m.measureNumber;
        }
      }
      return null;
    },
    [geom, xml]
  );

  const isEraserHitDeletable = useCallback(
    (hit: RenderedNoteHit): boolean => {
      if (!hit.isRest) return true;
      const ms = geom?.measures.find(
        (m) => m.measureNumber === hit.measureNumber && m.staff === hit.staff
      );
      if (ms && ms.notes.length === 1 && ms.notes[0].isRest) return false;
      return true;
    },
    [geom]
  );

  const handleInkDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.button !== 5 && e.pointerType === 'mouse') return;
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

    // Unified double-tap pan/zoom across handwriting mode (pops stray tap #1 dot automatically!)
    if (tryStartDoubleTap(e, pt, true)) {
      return;
    }

    // Hardware pen eraser tip / barrel button / force-erase / toggled Eraser tool
    if (isEraserPointer(e)) {
      erasingNowRef.current = true;
      eraserStartPtRef.current = pt;
      eraserMovedRef.current = false;
      eraserTrailRef.current = [pt];
      erasedTargetsRef.current.clear();
      if (geom) {
        const hit = findNearestNoteHit(geom, pt.x, pt.y, 18);
        if (hit && isEraserHitDeletable(hit)) {
          erasedTargetsRef.current.set(`${hit.measureNumber}:${hit.noteIndex}`, {
            measureNumber: hit.measureNumber,
            noteIndex: hit.noteIndex,
          });
        }
      }
      setRailDimmed(true);
      redrawInk();
      return;
    }

    // Optional vertical pen notehead drag (tap notehead + drag vertically until release;
    // horizontal stroke converts seamlessly into normal ink so scribble-delete still works!)
    if (penNoteDragEnabled && inkStrokesRef.current.length === 0 && geom) {
      const nearHit = findNearestNoteHit(geom, pt.x, pt.y, 13);
      if (nearHit && !nearHit.isRest) {
        const initPlace = resolvePointerPlacement(geom, nearHit.x, nearHit.y, 'single', false);
        penDragRef.current = {
          hit: nearHit,
          startX: pt.x,
          startY: pt.y,
          activeVertical: false,
          step: initPlace?.step ?? nearHit.step ?? 'C',
          octave: initPlace?.octave ?? nearHit.octave ?? 4,
          snapY: nearHit.y,
          pointerId: e.pointerId,
          pressure: e.pointerType === 'pen' ? e.pressure : undefined,
        };
        if (initPlace) {
          setPitchDragGhost({
            ghost: { ...initPlace, snapX: nearHit.x, snapY: nearHit.y },
            originHit: nearHit,
            stepDelta: 0,
          });
        }
        return;
      }
    }

    const hitStaff = geom
      ? geom.measures.find(
          (m) =>
            pt.x >= m.x - m.lineSpacing * 1.2 &&
            pt.x <= m.x + m.width + m.lineSpacing * 1.2 &&
            pt.y >= m.staffTopY - m.lineSpacing * 1.9 &&
            pt.y <= m.staffBottomY + m.lineSpacing * 1.9
        )
      : undefined;

    prevInkStaffRef.current = inkStaffRef.current;
    tapTargetStaffRef.current = hitStaff?.staff ?? null;

    // Measure-change auto-commit: commit previous measure first, then STILL record the new stroke!
    // Switching between treble and bass inside the same measure keeps the batch intact.
    if (
      inkCommitMode === 'measure-change' &&
      inkStrokesRef.current.length > 0 &&
      inkMeasureRef.current !== null &&
      hitStaff &&
      hitStaff.measureNumber !== inkMeasureRef.current
    ) {
      runInkRecognition();
    }

    startedOutsideAllStavesRef.current = !hitStaff;
    inkDrawingRef.current = true;
    setRailDimmed(true);
    inkStrokesRef.current.push([
      { x: pt.x, y: pt.y, t: Date.now(), p: e.pointerType === 'pen' ? e.pressure : undefined },
    ]);
    setInkStrokeCount(inkStrokesRef.current.length);

    if (hitStaff) {
      inkMeasureRef.current = hitStaff.measureNumber;
      inkStaffRef.current = hitStaff.staff;
      setActiveInkStaff(hitStaff);
      onActiveMeasureChange?.(hitStaff.measureNumber);
      const relFrac = Math.max(0, Math.min(1, (pt.x - hitStaff.noteAreaLeftX) / Math.max(1, hitStaff.noteAreaRightX - hitStaff.noteAreaLeftX)));
      const approxBeat = Math.round(relFrac * Math.max(1, hitStaff.beats) * 2) / 2;
      onSeekMeasureBeat?.(hitStaff.measureNumber, approxBeat);
    }
    redrawInk();
  };

  const handleInkMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (handleDoubleTapMove(e)) return;
    if (trackPointerMove(e)) return;
    const pt = toLocalCoords(e.clientX, e.clientY);

    if (penDragRef.current && geom) {
      const pd = penDragRef.current;
      const absDx = Math.abs(pt.x - pd.startX);
      const absDy = Math.abs(pt.y - pd.startY);
      if (!pd.activeVertical) {
        if (absDy >= 5 && absDy >= absDx * 1.1) {
          pd.activeVertical = true;
        } else if (absDx >= 8 && absDx > absDy * 1.35) {
          // Convert seamlessly into a normal ink stroke (preserves scribble-delete & drawing)
          penDragRef.current = null;
          setPitchDragGhost(null);
          inkDrawingRef.current = true;
          setRailDimmed(true);
          inkStrokesRef.current.push([
            { x: pd.startX, y: pd.startY, t: Date.now(), p: pd.pressure },
            { x: pt.x, y: pt.y, t: Date.now(), p: e.pointerType === 'pen' ? e.pressure : undefined },
          ]);
          setInkStrokeCount(inkStrokesRef.current.length);
          redrawInk();
          return;
        } else {
          return;
        }
      }
      e.preventDefault();
      const placed = resolvePointerPlacement(geom, pd.hit.x, pt.y, 'single', false);
      if (placed) {
        pd.step = placed.step;
        pd.octave = placed.octave;
        pd.snapY = placed.snapY;
        const diatonicIdx = (s: string, o: number) => {
          const idx = ['C', 'D', 'E', 'F', 'G', 'A', 'B'].indexOf(s.toUpperCase());
          return o * 7 + (idx >= 0 ? idx : 0);
        };
        const stepDelta =
          diatonicIdx(placed.step, placed.octave) -
          diatonicIdx(pd.hit.step ?? 'C', pd.hit.octave ?? 4);
        setPitchDragGhost({
          ghost: { ...placed, snapX: pd.hit.x },
          originHit: pd.hit,
          stepDelta,
        });
        triggerPreviewOnce(pitchToMidi(placed.step, placed.octave, pd.hit.alter ?? 0));
      }
      return;
    }

    if (erasingNowRef.current) {
      e.preventDefault();
      eraserTrailRef.current.push(pt);
      if (eraserStartPtRef.current && Math.hypot(pt.x - eraserStartPtRef.current.x, pt.y - eraserStartPtRef.current.y) > 8) {
        eraserMovedRef.current = true;
      }
      if (geom) {
        const hit = findNearestNoteHit(geom, pt.x, pt.y, 18);
        if (hit && isEraserHitDeletable(hit)) {
          erasedTargetsRef.current.set(`${hit.measureNumber}:${hit.noteIndex}`, {
            measureNumber: hit.measureNumber,
            noteIndex: hit.noteIndex,
          });
        }
      }
      redrawInk();
      return;
    }

    if (!inkDrawingRef.current) return;
    e.preventDefault();
    const pressure = e.pointerType === 'pen' ? e.pressure : undefined;
    const cur = inkStrokesRef.current[inkStrokesRef.current.length - 1];
    if (cur) {
      const nextPt: InkPoint = { x: pt.x, y: pt.y, t: Date.now(), p: pressure };
      const prevPt = cur[cur.length - 1];
      cur.push(nextPt);
      if (prevPt) {
        drawLastInkSegment(prevPt, nextPt);
      } else {
        redrawInk();
      }
    }
  };

  const handleInkUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (handleDoubleTapUp()) return;
    if (trackPointerEnd(e, true)) {
      setRailDimmed(false);
      return;
    }

    if (penDragRef.current) {
      const pd = penDragRef.current;
      penDragRef.current = null;
      setPitchDragGhost(null);
      if (pd.activeVertical) {
        const nextXml = batchModifyNotes(
          xml,
          [{ measureNumber: pd.hit.measureNumber, noteIndex: pd.hit.noteIndex }],
          { step: pd.step, octave: pd.octave }
        );
        if (nextXml !== xml) {
          onApplyXml(nextXml, { measureNumber: pd.hit.measureNumber });
          showToast(`${pd.step}${pd.octave}`, true);
        }
      } else {
        onSelectedTargetsChange([{ measureNumber: pd.hit.measureNumber, noteIndex: pd.hit.noteIndex }]);
        onSelectNoteSeek?.(pd.hit.measureNumber, pd.hit.noteIndex);
      }
      return;
    }

    if (erasingNowRef.current) {
      erasingNowRef.current = false;
      const startPt = eraserStartPtRef.current;
      const moved = eraserMovedRef.current;
      const trail = eraserTrailRef.current.slice();
      const collected = Array.from(erasedTargetsRef.current.values());
      eraserTrailRef.current = [];
      erasedTargetsRef.current.clear();
      eraserStartPtRef.current = null;
      eraserMovedRef.current = false;
      setRailDimmed(false);
      redrawInk();

      // Granular tap-erase: tapping slightly right removes dot; slightly left removes accidental
      if (!moved && startPt && geom) {
        for (const m of geom.measures) {
          const ls = m.lineSpacing;
          for (const h of m.notes) {
            if (h.isRest) continue;
            const dx = startPt.x - h.x;
            const dy = Math.abs(startPt.y - h.y);
            if (dy > ls * 1.3) continue;
            if (dx >= ls * 0.35 && dx <= ls * 2.1) {
              const slots = getMeasureNoteSlots(xml, h.measureNumber);
              const sl = slots.find((s) => s.noteIndex === h.chordRootNoteIndex);
              if (sl && sl.dots > 0) {
                const nextXml = eraseNoteModifier(xml, { measureNumber: h.measureNumber, noteIndex: h.chordRootNoteIndex }, 'dot');
                if (nextXml !== xml) {
                  onApplyXml(nextXml, { measureNumber: h.measureNumber });
                  showToast('Punktierung entfernt', true);
                  return;
                }
              }
            }
            if (dx <= -ls * 0.35 && dx >= -ls * 2.2) {
              const slots = getMeasureNoteSlots(xml, h.measureNumber);
              const sl = slots.find((s) => s.noteIndex === h.noteIndex);
              if (sl && sl.alter !== undefined && sl.alter !== 0) {
                const nextXml = eraseNoteModifier(xml, { measureNumber: h.measureNumber, noteIndex: h.noteIndex }, 'accidental');
                if (nextXml !== xml) {
                  onApplyXml(nextXml, { measureNumber: h.measureNumber });
                  showToast('Vorzeichen entfernt', true);
                  return;
                }
              }
            }
          }
        }
      }

      if (collected.length > 0) {
        const nextXml = batchDeleteNotes(xml, collected);
        if (nextXml !== xml) {
          onActiveMeasureChange?.(collected[0].measureNumber);
          onApplyXml(nextXml, { measureNumber: collected[0].measureNumber });
          showToast(collected.length > 1 ? `Gelöscht (${collected.length})` : 'Gelöscht', true);
        }
        return;
      }

      // Check double/final/repeat/volta barline erase along the tap or drag trail
      const probePts = startPt ? [startPt, ...trail.filter((_, idx) => idx % 3 === 0)] : trail;
      for (const p of probePts) {
        const barMeasure = findCustomBarlineAtPoint(p.x, p.y);
        if (barMeasure !== null) {
          const nextXml = setMeasureBarlineRepeat(xml, barMeasure, 'clear');
          if (nextXml !== xml) {
            onActiveMeasureChange?.(barMeasure);
            onApplyXml(nextXml, { measureNumber: barMeasure });
            showToast('Taktstrich zurückgesetzt', true);
            return;
          }
        }
      }
      return;
    }

    if (!inkDrawingRef.current) return;
    inkDrawingRef.current = false;
    setRailDimmed(false);

    const finishedStroke = inkStrokesRef.current[inkStrokesRef.current.length - 1];
    const startedOutside = startedOutsideAllStavesRef.current;
    const tappedOtherStaff =
      tapTargetStaffRef.current !== null &&
      prevInkStaffRef.current !== null &&
      tapTargetStaffRef.current !== prevInkStaffRef.current;
    startedOutsideAllStavesRef.current = false;

    // Quick tap in empty space OR in the other staff when strokes are pending -> commit ("Set")!
    if ((startedOutside || tappedOtherStaff) && finishedStroke && inkStrokesRef.current.length >= 2) {
      const p0 = finishedStroke[0];
      let maxDisp = 0;
      let pathLen = 0;
      for (let i = 1; i < finishedStroke.length; i++) {
        maxDisp = Math.max(maxDisp, Math.hypot(finishedStroke[i].x - p0.x, finishedStroke[i].y - p0.y));
        pathLen += Math.hypot(
          finishedStroke[i].x - finishedStroke[i - 1].x,
          finishedStroke[i].y - finishedStroke[i - 1].y
        );
      }
      const dur = Date.now() - (p0.t ?? Date.now());
      if (maxDisp <= 14 && pathLen <= 22 && dur <= 320) {
        inkStrokesRef.current.pop();
        setInkStrokeCount(inkStrokesRef.current.length);
        runInkRecognition();
        return;
      }
    }
    if (geom && finishedStroke) {
      // 1) Instant vertical barline gesture across staff(s) -> insert new blank measure
      const priorStrokes = inkStrokesRef.current.slice(0, -1);
      const barAct = detectBarlineStroke(finishedStroke, geom, priorStrokes);
      if (barAct) {
        inkStrokesRef.current.pop();
        setInkStrokeCount(inkStrokesRef.current.length);
        if (inkStrokesRef.current.length > 0) {
          const pending = recognizeDirectInk(inkStrokesRef.current, geom);
          clearInk();
          if (pending.length > 0) {
            commitInkActions(pending);
          }
        } else {
          redrawInk();
        }
        const curBase = xml;
        const addedXml = insertBlankMeasureAfter(curBase, barAct.measureNumber);
        if (addedXml !== curBase) {
          onActiveMeasureChange?.(barAct.measureNumber + 1);
          onApplyXml(addedXml, { measureNumber: barAct.measureNumber + 1 });
          showToast(barAct.label, true);
        }
        return;
      }

      // 2) Instant scribble-delete over ANY symbol (Dynamics, Hairpins, Chords, Form Marks, Dots, Accidentals, Notes)
      const scrib = isQuickScribbleStroke(finishedStroke, geom);
      if (scrib) {
        const popAndRefresh = () => {
          inkStrokesRef.current.pop();
          const remaining = inkStrokesRef.current.length;
          setInkStrokeCount(remaining);
          if (remaining === 0) {
            inkMeasureRef.current = null;
            inkStaffRef.current = null;
            setActiveInkStaff(null);
            setLivePreviewActions([]);
          } else {
            scheduleLivePreview();
          }
          redrawInk();
        };

        // 2a) Check Dynamics below staff
        for (const dyn of dynamics) {
          const mBox =
            geom.measures.find((m) => m.measureNumber === dyn.measureNumber && m.staff === dyn.staff) ||
            geom.measures.find((m) => m.measureNumber === dyn.measureNumber);
          if (!mBox) continue;
          const dyTop = mBox.staffBottomY + mBox.lineSpacing * 0.4;
          const dyBot = mBox.staffBottomY + mBox.lineSpacing * 3.4;
          if (
            scrib.cx >= mBox.x - 4 &&
            scrib.cx <= mBox.x + 64 &&
            scrib.cy >= dyTop &&
            scrib.cy <= dyBot &&
            onDeleteDynamic
          ) {
            popAndRefresh();
            onDeleteDynamic(dyn.measureNumber, dyn.value, dyn.directionIndex);
            showToast(`Dynamik ${dyn.value} gelöscht`, true);
            return;
          }
        }

        // 2b) Check Hairpins (Crescendo / Diminuendo) below staff
        for (const hp of hairpins) {
          const b0 =
            geom.measures.find((m) => m.measureNumber === hp.startMeasure && m.staff === hp.staff) ||
            geom.measures.find((m) => m.measureNumber === hp.startMeasure);
          const b1 =
            geom.measures.find((m) => m.measureNumber === hp.endMeasure && m.staff === hp.staff) ||
            geom.measures.find((m) => m.measureNumber === hp.endMeasure);
          if (!b0 || !b1) continue;
          const hpTop = b0.staffBottomY + b0.lineSpacing * 1.4;
          const hpBot = b0.staffBottomY + b0.lineSpacing * 4.8;
          const hpRight = b1.x + b1.width;
          if (
            scrib.cx >= b0.x &&
            scrib.cx <= hpRight &&
            scrib.cy >= hpTop &&
            scrib.cy <= hpBot &&
            onDeleteHairpin
          ) {
            popAndRefresh();
            onDeleteHairpin(hp.startMeasure, hp.type);
            showToast(hp.type === 'crescendo' ? 'Crescendo gelöscht' : 'Diminuendo gelöscht', true);
            return;
          }
        }

        // 2c) Check Chords & Rehearsal/Form Marks above staff
        const aboveMeasure = geom.measures.find(
          (m) =>
            scrib.cx >= m.x - m.lineSpacing &&
            scrib.cx <= m.x + m.width + m.lineSpacing &&
            scrib.cy < m.staffTopY - m.lineSpacing * 0.35 &&
            scrib.cy >= m.staffTopY - m.lineSpacing * 5.5
        );
        if (aboveMeasure) {
          const hs = getMeasureHarmonies(xml, aboveMeasure.measureNumber);
          if (hs.length > 0) {
            const relBeat =
              ((scrib.cx - aboveMeasure.x) / Math.max(1, aboveMeasure.width)) *
              Math.max(1, aboveMeasure.beats);
            const closest = hs.reduce((best, cur) =>
              Math.abs(cur.beatOffset - relBeat) < Math.abs(best.beatOffset - relBeat) ? cur : best
            );
            const nextXml = deleteHarmonyInMeasure(xml, aboveMeasure.measureNumber, closest.beatOffset);
            if (nextXml !== xml) {
              popAndRefresh();
              onApplyXml(nextXml, { measureNumber: aboveMeasure.measureNumber });
              showToast(`Akkord ${closest.displayText} gelöscht`, true);
              return;
            }
          }
          const reh = getMeasureRehearsalMark(xml, aboveMeasure.measureNumber);
          if (reh) {
            const nextXml = setMeasureRehearsalMark(xml, aboveMeasure.measureNumber, null);
            if (nextXml !== xml) {
              popAndRefresh();
              onApplyXml(nextXml, { measureNumber: aboveMeasure.measureNumber });
              showToast(`Marker ${reh} gelöscht`, true);
              return;
            }
          }
        }
      }

      // 2c-bis) Check double / final / repeat / volta barline scribble-delete
      if (scrib) {
        const barMeasure =
          findCustomBarlineAtPoint(scrib.cx, scrib.cy) ??
          findCustomBarlineAtPoint(scrib.minX, scrib.cy) ??
          findCustomBarlineAtPoint(scrib.maxX, scrib.cy);
        if (barMeasure !== null) {
          const nextXml = setMeasureBarlineRepeat(xml, barMeasure, 'clear');
          if (nextXml !== xml) {
            inkStrokesRef.current.pop();
            const remaining = inkStrokesRef.current.length;
            setInkStrokeCount(remaining);
            if (remaining === 0) {
              inkMeasureRef.current = null;
              inkStaffRef.current = null;
              setActiveInkStaff(null);
              setLivePreviewActions([]);
            } else {
              scheduleLivePreview();
            }
            redrawInk();
            onActiveMeasureChange?.(barMeasure);
            onApplyXml(nextXml, { measureNumber: barMeasure });
            showToast('Taktstrich zurückgesetzt', true);
            return;
          }
        }
      }

      // 2d) Instant scribble-delete over existing rendered notes / rests / beams / dots / accidentals
      const delAct = detectScribbleDeleteStroke(finishedStroke, geom);
      if (delAct && delAct.targets.length > 0) {
        inkStrokesRef.current.pop();
        const remaining = inkStrokesRef.current.length;
        setInkStrokeCount(remaining);
        if (remaining === 0) {
          inkMeasureRef.current = null;
          inkStaffRef.current = null;
          setActiveInkStaff(null);
          setLivePreviewActions([]);
        } else {
          scheduleLivePreview();
        }
        redrawInk();
        const nextXml =
          delAct.modifier === 'beam'
            ? reduceBeamedNotesOneLevel(xml, delAct.targets)
            : delAct.modifier === 'dot' || delAct.modifier === 'accidental'
              ? eraseNoteModifier(xml, delAct.targets[0], delAct.modifier)
              : batchDeleteNotes(xml, delAct.targets);
        if (nextXml !== xml) {
          onActiveMeasureChange?.(delAct.targets[0].measureNumber);
          onApplyXml(nextXml, { measureNumber: delAct.targets[0].measureNumber });
          showToast(delAct.label, true);
        }
        return;
      }

      // 2e) Reject unambiguous zigzag scribbles that missed a symbol so they never turn into phantom quarter rests
      if (
        scrib &&
        ((scrib.xRevs >= 3 && scrib.yRevs >= 2) || scrib.xRevs >= 4 || scrib.yRevs >= 4)
      ) {
        inkStrokesRef.current.pop();
        const remaining = inkStrokesRef.current.length;
        setInkStrokeCount(remaining);
        if (remaining === 0) {
          inkMeasureRef.current = null;
          inkStaffRef.current = null;
          setActiveInkStaff(null);
          setLivePreviewActions([]);
        } else {
          scheduleLivePreview();
        }
        redrawInk();
        showToast('Kein Symbol zum Löschen', false);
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
          setLivePreviewActions([]);
          redrawInk();
          lastTapGestureRef.current = {
            t: Date.now(),
            clientX: e.clientX,
            clientY: e.clientY,
            hadDotStroke: false,
          };
          return;
        }
      }
    }

    // Track compact dot tap inside handwriting mode so a rapid second tap cleanly enters double-tap pan/zoom
    if (finishedStroke && finishedStroke.length >= 1) {
      const p0 = finishedStroke[0];
      let maxDisp = 0;
      for (let i = 1; i < finishedStroke.length; i++) {
        maxDisp = Math.max(maxDisp, Math.hypot(finishedStroke[i].x - p0.x, finishedStroke[i].y - p0.y));
      }
      if (maxDisp <= 10 && Date.now() - (p0.t ?? Date.now()) <= 240) {
        lastTapGestureRef.current = {
          t: Date.now(),
          clientX: e.clientX,
          clientY: e.clientY,
          hadDotStroke: true,
        };
      }
    }

    scheduleLivePreview();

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
    abortActiveSingleTouch();
    trackPointerEnd(e, false);
    doubleTapGestureRef.current = null;
    penDragRef.current = null;
    setPitchDragGhost(null);
    startedOutsideAllStavesRef.current = false;
    inkDrawingRef.current = false;
    erasingNowRef.current = false;
    eraserTrailRef.current = [];
    erasedTargetsRef.current.clear();
    setRailDimmed(false);
    redrawInk();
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

  const handleCopySelection = () => {
    if (selectedTargets.length === 0) return;
    const clip = extractNoteClip(xml, selectedTargets);
    if (clip.length === 0) return;
    setNoteClipboard(clip);
    setStampClip(null);
    showToast(`Kopiert (${clip.length}) – Einfügen tippen`, false);
  };

  const handlePasteClipboard = (targetMeasure?: number, targetStaff?: number) => {
    if (!noteClipboard || noteClipboard.length === 0) return;
    const mNum =
      targetMeasure ??
      selectedHits[0]?.measureNumber ??
      activeInkStaff?.measureNumber ??
      geom?.measures[0]?.measureNumber ??
      1;
    const staff =
      targetStaff ?? selectedHits[0]?.staff ?? activeInkStaff?.staff ?? 1;
    const res = pasteNoteClipWithTargets(xml, mNum, staff, noteClipboard);
    if (res.xml !== xml) {
      onActiveMeasureChange?.(mNum);
      onApplyXml(res.xml, { measureNumber: mNum });
      if (res.targets.length > 0) {
        onSelectedTargetsChange(res.targets);
      }
      showToast(`Eingefügt (${res.targets.length}) – markiert zum Versetzen`, true);
    }
  };

  const handleDeleteSelection = () => {
    if (selectedTargets.length === 0) return;
    onApplyXml(batchDeleteNotes(xml, selectedTargets));
    onSelectedTargetsChange([]);
  };

  const handleStartCloneStamp = () => {
    if (selectedTargets.length === 0) return;
    const clip = extractNoteClip(xml, selectedTargets);
    if (clip.length === 0) return;
    setStampClip(clip);
    onSelectedTargetsChange([]);
    showToast(`${t(lang, 'editor.stampBanner')} (${clip.length})`, false);
  };

  // Live beat-fill calculation for the active handwriting measure & staff
  const activeBeatFill = useMemo<{
    used: number;
    capacity: number;
    state: 'under' | 'exact' | 'over';
  } | null>(() => {
    if (mode !== 'handwriting' || !activeInkStaff || livePreviewActions.length === 0) {
      return null;
    }
    const capacity = activeInkStaff.beats * (4 / Math.max(1, activeInkStaff.beatType));
    let existing = 0;
    try {
      const slots = getMeasureNoteSlots(xml, activeInkStaff.measureNumber);
      for (const s of slots) {
        if (s.staff !== activeInkStaff.staff || s.isRest || s.isChord) continue;
        existing += s.durationBeats;
      }
    } catch {
      existing = 0;
    }
    let pending = 0;
    for (const act of livePreviewActions) {
      if (act.kind !== 'insert' && act.kind !== 'chord') continue;
      if (
        act.measureNumber !== activeInkStaff.measureNumber ||
        act.staff !== activeInkStaff.staff
      ) {
        continue;
      }
      if (act.kind === 'insert' && act.placementKind === 'chord') continue;
      if (act.kind === 'chord' && act.chordTargetNoteIndex !== undefined) continue;
      let d = DURATION_TO_BEATS[act.durationType] ?? 1;
      if (act.dotted) d *= 1.5;
      if (act.isTriplet) d *= 2 / 3;
      pending += d;
    }
    const used = Math.round((existing + pending) * 100) / 100;
    const eps = 0.05;
    const state =
      used > capacity + eps ? 'over' : Math.abs(used - capacity) <= eps ? 'exact' : 'under';
    return { used, capacity, state };
  }, [activeInkStaff, livePreviewActions, mode, xml]);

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

  const activeGhost = mode === 'manual' ? ghost : pitchDragGhost?.ghost ?? null;
  const activeGhostBadgeLabel = activeGhost
    ? pitchDragGhost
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
        {/* SVG Overlay for Invalid Measure Tints, Ghost Notes, Hairpin Preview, Selection Rings & Marquee */}
        <svg className="sec-overlay-svg" aria-hidden="true">
          {geom &&
            invalidMeasureMap.size > 0 &&
            geom.measures.map((m) => {
              const inv = invalidMeasureMap.get(`${m.measureNumber}:${m.staff}`);
              if (!inv) return null;
              const isOver = inv.status === 'over';
              const padY = Math.max(5, m.lineSpacing * 0.55);
              return (
                <rect
                  key={`inv-${m.measureNumber}-${m.staff}`}
                  x={m.x + 1}
                  y={m.staffTopY - padY}
                  width={Math.max(8, m.width - 2)}
                  height={Math.max(16, m.staffBottomY - m.staffTopY + padY * 2)}
                  rx={4}
                  fill={isOver ? 'rgba(239, 68, 68, 0.13)' : 'rgba(245, 158, 11, 0.13)'}
                  stroke={isOver ? 'rgba(239, 68, 68, 0.65)' : 'rgba(245, 158, 11, 0.65)'}
                  strokeWidth={1.5}
                  strokeDasharray="5 3"
                  pointerEvents="none"
                />
              );
            })}

          {exprDragPreview &&
            exprDragPreview.type &&
            typeof exprDragPreview.xStart === 'number' &&
            typeof exprDragPreview.xEnd === 'number' &&
            typeof exprDragPreview.y === 'number' && (() => {
              const x0 = Math.min(exprDragPreview.xStart, exprDragPreview.xEnd);
              const x1 = Math.max(exprDragPreview.xStart, exprDragPreview.xEnd);
              const yMid = exprDragPreview.y;
              const halfOpen = 9;
              const isCresc = exprDragPreview.type === 'crescendo';
              const pts = isCresc
                ? `${x1},${yMid - halfOpen} ${x0},${yMid} ${x1},${yMid + halfOpen}`
                : `${x0},${yMid - halfOpen} ${x1},${yMid} ${x0},${yMid + halfOpen}`;
              return (
                <g pointerEvents="none">
                  <polyline
                    points={pts}
                    fill="none"
                    stroke="#0284c7"
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <line
                    x1={exprDragPreview.xStart}
                    y1={yMid - 14}
                    x2={exprDragPreview.xStart}
                    y2={yMid + 14}
                    stroke="#0284c7"
                    strokeWidth={1.2}
                    strokeDasharray="2 2"
                  />
                  <line
                    x1={exprDragPreview.xEnd}
                    y1={yMid - 14}
                    x2={exprDragPreview.xEnd}
                    y2={yMid + 14}
                    stroke="#0284c7"
                    strokeWidth={1.2}
                    strokeDasharray="2 2"
                  />
                </g>
              );
            })()}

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

          {mode === 'select' && lassoPoints && lassoPoints.length >= 2 && (
            <polygon
              className="sec-lasso-poly"
              points={lassoPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
            />
          )}

          {pitchDragGhost && (
            <g className="sec-drag-origin-highlight" pointerEvents="none">
              <circle
                cx={pitchDragGhost.originHit.x}
                cy={pitchDragGhost.originHit.y}
                r={Math.max(8, pitchDragGhost.ghost.lineSpacing * 0.92)}
                fill="rgba(2, 132, 199, 0.16)"
                stroke="#0284c7"
                strokeWidth="2"
              />
              {Math.abs(pitchDragGhost.ghost.snapY - pitchDragGhost.originHit.y) > 2 && (
                <line
                  x1={pitchDragGhost.originHit.x}
                  y1={pitchDragGhost.originHit.y}
                  x2={pitchDragGhost.ghost.snapX}
                  y2={pitchDragGhost.ghost.snapY}
                  stroke="#0284c7"
                  strokeWidth="1.6"
                  strokeDasharray="3 3"
                />
              )}
            </g>
          )}
          {activeGhost && renderGhostSvg(activeGhost)}
        </svg>

        {/* Compact Invalid-Measure Beat Pills (non-blocking indicator for overfull/underfull bars) */}
        {geom &&
          invalidMeasureMap.size > 0 &&
          geom.measures.map((m) => {
            const inv = invalidMeasureMap.get(`${m.measureNumber}:${m.staff}`);
            if (!inv) return null;
            const isOver = inv.status === 'over';
            return (
              <div
                key={`inv-pill-${m.measureNumber}-${m.staff}`}
                style={{
                  position: 'absolute',
                  left: `${m.x + m.width - 4}px`,
                  top: `${Math.max(2, m.staffTopY - Math.max(18, m.lineSpacing * 1.9))}px`,
                  transform: 'translateX(-100%)',
                  padding: '0 5px',
                  borderRadius: 999,
                  fontSize: 9.5,
                  fontWeight: 800,
                  lineHeight: '15px',
                  color: '#fff',
                  background: isOver ? '#dc2626' : '#d97706',
                  boxShadow: '0 2px 6px rgba(0,0,0,0.22)',
                  pointerEvents: 'none',
                  whiteSpace: 'nowrap',
                  zIndex: 14,
                }}
                aria-hidden="true"
              >
                {formatBeatValue(inv.usedBeats)} / {formatBeatValue(inv.capacityBeats)}
              </div>
            );
          })}

        {/* Live Handwriting Recognition Preview Badges (shown BEFORE committing with "Set") */}
        {mode === 'handwriting' &&
          livePreviewActions.map((act, idx) => {
            const topY = activeInkStaff
              ? Math.max(4, activeInkStaff.staffTopY - Math.max(18, activeInkStaff.lineSpacing * 2.1))
              : Math.max(4, act.y - 26);
            return (
              <div
                key={`lp-${idx}-${act.kind}`}
                className="sec-ink-preview-chip"
                style={{ left: `${act.x}px`, top: `${topY}px` }}
              >
                {act.label}
              </div>
            );
          })}

        {/* Live Measure Beat-Fill Meter on the active handwriting measure */}
        {mode === 'handwriting' && activeInkStaff && activeBeatFill && (
          <div
            className={`sec-beat-fill-pill is-${activeBeatFill.state}`}
            style={{
              left: `${activeInkStaff.x + activeInkStaff.width}px`,
              top: `${Math.max(4, activeInkStaff.staffTopY - Math.max(22, activeInkStaff.lineSpacing * 2.4))}px`,
            }}
          >
            {formatBeatValue(activeBeatFill.used)} / {formatBeatValue(activeBeatFill.capacity)}
            {activeBeatFill.state === 'exact'
              ? ` · ${t(lang, 'editor.beatFillFull')}`
              : activeBeatFill.state === 'over'
                ? ` · ${t(lang, 'editor.beatFillOver')}`
                : ''}
          </div>
        )}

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

        {/* Interactive Dynamics & Hairpin Overlay (tap to select, drag-and-drop move / resize / flip / delete) */}
        {geom && (dynamics.length > 0 || hairpins.length > 0) && (() => {
          const resolveMeasureBox = (mNum: number, staffNum = 1) => {
            return (
              geom.measures.find((m) => m.measureNumber === mNum && m.staff === staffNum) ||
              geom.measures.find((m) => m.measureNumber === mNum) ||
              null
            );
          };
          const findStaffPlacementAtClientPos = (
            clientX: number,
            clientY: number
          ): { measureNumber: number; staff: number; placement: 'above' | 'below' } | null => {
            const pt = toLocalCoords(clientX, clientY);
            let best: { ms: MeasureStaffGeometry; score: number } | null = null;
            for (const m of geom.measures) {
              const dx =
                pt.x < m.x ? m.x - pt.x : pt.x > m.x + m.width ? pt.x - (m.x + m.width) : 0;
              const midY = (m.staffTopY + m.staffBottomY) / 2;
              const dy = Math.abs(pt.y - midY);
              const score = dx * 1.4 + dy;
              if (!best || score < best.score) best = { ms: m, score };
            }
            if (!best) return null;
            const midY = (best.ms.staffTopY + best.ms.staffBottomY) / 2;
            return {
              measureNumber: best.ms.measureNumber,
              staff: best.ms.staff,
              placement: pt.y < midY ? 'above' : 'below',
            };
          };
          const placementTop = (mBox: MeasureStaffGeometry, placement: 'above' | 'below', offset = 0) =>
            placement === 'above'
              ? Math.max(2, mBox.staffTopY - Math.max(20 + offset, mBox.lineSpacing * 2.2 + offset))
              : mBox.staffBottomY + Math.max(10 + offset, mBox.lineSpacing * 1.15 + offset);
          const measureBeatToX = (mBox: MeasureStaffGeometry, beatVal?: number): number => {
            const span = Math.max(16, mBox.noteAreaRightX - mBox.noteAreaLeftX);
            const frac =
              typeof beatVal === 'number' && Number.isFinite(beatVal)
                ? Math.max(0, Math.min(1, beatVal / Math.max(1, mBox.beats)))
                : 0;
            return Math.max(mBox.x + 6, Math.min(mBox.x + mBox.width - 6, mBox.noteAreaLeftX + frac * span));
          };
          const findMeasureBeatAtClientPos = (
            clientX: number,
            clientY: number
          ): { measureNumber: number; beat: number; staff: number; placement: 'above' | 'below'; x: number; yMid: number; mBox: MeasureStaffGeometry } | null => {
            const pt = toLocalCoords(clientX, clientY);
            let best: { ms: MeasureStaffGeometry; score: number } | null = null;
            for (const m of geom.measures) {
              const dx =
                pt.x < m.x ? m.x - pt.x : pt.x > m.x + m.width ? pt.x - (m.x + m.width) : 0;
              const midY = (m.staffTopY + m.staffBottomY) / 2;
              const dy = Math.abs(pt.y - midY);
              const score = dx * 1.4 + dy;
              if (!best || score < best.score) best = { ms: m, score };
            }
            if (!best) return null;
            const mBox = best.ms;
            const midY = (mBox.staffTopY + mBox.staffBottomY) / 2;
            const placement: 'above' | 'below' = pt.y < midY ? 'above' : 'below';
            const span = Math.max(16, mBox.noteAreaRightX - mBox.noteAreaLeftX);
            const rawFrac = Math.max(0, Math.min(1, (pt.x - mBox.noteAreaLeftX) / span));
            const beat = Math.round(rawFrac * Math.max(1, mBox.beats) * 4) / 4; // smooth 16th-note resolution
            const clampedX = Math.max(mBox.x + 6, Math.min(mBox.x + mBox.width - 6, pt.x));
            return {
              measureNumber: mBox.measureNumber,
              beat,
              staff: mBox.staff,
              placement,
              x: clampedX,
              yMid: placementTop(mBox, placement, 14) + 14,
              mBox,
            };
          };
          return (
            <>
              {dynamics.map((dyn) => {
                const preview = exprDragPreview?.id === dyn.id ? exprDragPreview : null;
                const effM = preview?.startMeasure ?? dyn.measureNumber;
                const effStaff = preview?.staff ?? dyn.staff;
                const effPlacement: 'above' | 'below' = preview?.placement ?? dyn.placement ?? 'below';
                const mBox = resolveMeasureBox(effM, effStaff);
                if (!mBox) return null;
                const isSel = selectedDynId === dyn.id;
                const left = mBox.x + 8;
                const top = placementTop(mBox, effPlacement, 0);
                return (
                  <div
                    key={dyn.id}
                    style={{
                      position: 'absolute',
                      left,
                      top,
                      zIndex: isSel ? 26 : 18,
                      pointerEvents: 'auto',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      padding: '1px 5px',
                      borderRadius: 6,
                      fontSize: 11,
                      fontFamily: 'Georgia, serif',
                      fontStyle: 'italic',
                      fontWeight: 700,
                      background: preview
                        ? 'rgba(14,165,233,0.3)'
                        : isSel
                          ? 'rgba(14,165,233,0.22)'
                          : 'rgba(255,255,255,0.78)',
                      border: preview || isSel ? '1.5px solid #0284c7' : '1px dashed rgba(100,116,139,0.45)',
                      color: '#0f172a',
                      cursor: 'grab',
                      userSelect: 'none',
                      touchAction: 'none',
                    }}
                    title="Tippen zum Auswählen · Ziehen auf Takt / System / über-unter System"
                    onPointerDown={(ev) => {
                      ev.stopPropagation();
                      ev.currentTarget.setPointerCapture(ev.pointerId);
                      setSelectedDynId(dyn.id);
                      setSelectedHairpinKey(null);
                      const dPlace = dyn.placement ?? 'below';
                      exprDragRef.current = {
                        kind: 'dyn-move',
                        id: dyn.id,
                        startClientX: ev.clientX,
                        startClientY: ev.clientY,
                        origStart: dyn.measureNumber,
                        origEnd: dyn.measureNumber,
                        origStartBeat: 0,
                        origEndBeat: 0,
                        origSpanBeats: 0,
                        origStaff: dyn.staff,
                        origPlacement: dPlace,
                        dyn,
                        currentStart: dyn.measureNumber,
                        currentEnd: dyn.measureNumber,
                        currentStartBeat: 0,
                        currentEndBeat: 0,
                        currentStaff: dyn.staff,
                        currentPlacement: dPlace,
                        moved: false,
                      };
                    }}
                    onPointerMove={(ev) => {
                      const st = exprDragRef.current;
                      if (!st || st.id !== dyn.id) return;
                      if (Math.hypot(ev.clientX - st.startClientX, ev.clientY - st.startClientY) > 6) {
                        st.moved = true;
                        const hit = findStaffPlacementAtClientPos(ev.clientX, ev.clientY);
                        if (hit) {
                          st.currentStart = hit.measureNumber;
                          st.currentStaff = hit.staff;
                          st.currentPlacement = hit.placement;
                          setExprDragPreview({
                            id: dyn.id,
                            startMeasure: hit.measureNumber,
                            endMeasure: hit.measureNumber,
                            staff: hit.staff,
                            placement: hit.placement,
                          });
                        }
                      }
                    }}
                    onPointerUp={(ev) => {
                      const st = exprDragRef.current;
                      if (!st || st.id !== dyn.id) return;
                      exprDragRef.current = null;
                      setExprDragPreview(null);
                      try { ev.currentTarget.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
                      if (
                        st.moved &&
                        (st.currentStart !== st.origStart ||
                          st.currentStaff !== st.origStaff ||
                          st.currentPlacement !== st.origPlacement) &&
                        onMoveDynamic &&
                        st.dyn
                      ) {
                        onMoveDynamic(
                          st.dyn.measureNumber,
                          st.dyn.value,
                          st.currentStart,
                          st.dyn.directionIndex,
                          st.currentStaff,
                          st.currentPlacement
                        );
                        setSelectedDynId(null);
                      }
                    }}
                  >
                    <span>{dyn.value}</span>
                    {preview && (
                      <span style={{ fontSize: 9, color: '#0369a1', fontStyle: 'normal' }}>
                        → T.{preview.startMeasure} · Sys {preview.staff} ({preview.placement === 'above' ? 'über' : 'unter'})
                      </span>
                    )}
                    {isSel && !preview && onDeleteDynamic && (
                      <button
                        type="button"
                        onPointerDown={(ev) => ev.stopPropagation()}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          onDeleteDynamic(dyn.measureNumber, dyn.value, dyn.directionIndex);
                          setSelectedDynId(null);
                        }}
                        style={{
                          border: 'none',
                          background: '#ef4444',
                          color: '#fff',
                          borderRadius: 99,
                          width: 15,
                          height: 15,
                          fontSize: 10,
                          lineHeight: '15px',
                          padding: 0,
                          cursor: 'pointer',
                        }}
                        title="Dynamik löschen"
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}

              {hairpins.map((hp) => {
                const key = `${hp.id}-${hp.startMeasure}-${hp.type}`;
                const preview = exprDragPreview?.id === key ? exprDragPreview : null;
                const sM = preview?.startMeasure ?? hp.startMeasure;
                const eM = preview?.endMeasure ?? hp.endMeasure;
                const effStaff = preview?.staff ?? hp.staff;
                const effPlacement: 'above' | 'below' = preview?.placement ?? hp.placement ?? 'below';
                const loM = Math.min(sM, eM);
                const hiM = Math.max(sM, eM);
                const effStartBeat = preview?.startBeat ?? hp.startBeat ?? 0;
                const effEndBeat = preview?.endBeat ?? hp.endBeat;
                const b0 = resolveMeasureBox(loM, effStaff);
                const b1 = resolveMeasureBox(hiM, effStaff);
                if (!b0 || !b1) return null;
                const sameRow = Math.abs(b0.staffBottomY - b1.staffBottomY) < b0.lineSpacing * 3;
                const baseLeft =
                  preview && typeof preview.xStart === 'number'
                    ? Math.min(preview.xStart, preview.xEnd ?? preview.xStart)
                    : measureBeatToX(b0, effStartBeat);
                const baseRight =
                  preview && typeof preview.xEnd === 'number'
                    ? Math.max(preview.xStart ?? preview.xEnd, preview.xEnd)
                    : sameRow
                      ? measureBeatToX(b1, typeof effEndBeat === 'number' ? effEndBeat : b1.beats)
                      : b0.x + b0.width - 10;
                const left = baseLeft;
                const right = Math.max(left + 36, baseRight);
                const top =
                  preview && typeof preview.y === 'number'
                    ? preview.y - 14
                    : placementTop(b0, effPlacement, 14);
                const isSel = selectedHairpinKey === key;
                const width = Math.max(44, right - left);
                const handleStartDrag = (ev: React.PointerEvent<HTMLElement>, kind: 'hp-move' | 'hp-start' | 'hp-end') => {
                  ev.stopPropagation();
                  ev.currentTarget.setPointerCapture(ev.pointerId);
                  setSelectedHairpinKey(key);
                  setSelectedDynId(null);
                  const hPlace = hp.placement ?? 'below';
                  const sBeat = hp.startBeat ?? 0;
                  const eBeat = typeof hp.endBeat === 'number' ? hp.endBeat : b1.beats;
                  const spanBeats = (hp.endMeasure - hp.startMeasure) * b0.beats + (eBeat - sBeat);
                  exprDragRef.current = {
                    kind,
                    id: key,
                    startClientX: ev.clientX,
                    startClientY: ev.clientY,
                    origStart: hp.startMeasure,
                    origEnd: hp.endMeasure,
                    origStartBeat: sBeat,
                    origEndBeat: eBeat,
                    origSpanBeats: Math.max(0.5, spanBeats),
                    origStaff: hp.staff,
                    origPlacement: hPlace,
                    type: hp.type,
                    currentStart: hp.startMeasure,
                    currentEnd: hp.endMeasure,
                    currentStartBeat: sBeat,
                    currentEndBeat: eBeat,
                    currentStaff: hp.staff,
                    currentPlacement: hPlace,
                    moved: kind !== 'hp-move',
                  };
                  setExprDragPreview({
                    id: key,
                    startMeasure: hp.startMeasure,
                    endMeasure: hp.endMeasure,
                    startBeat: sBeat,
                    endBeat: eBeat,
                    staff: hp.staff,
                    placement: hPlace,
                    xStart: left,
                    xEnd: right,
                    y: top + 14,
                    type: hp.type,
                  });
                };

                const handleMoveDrag = (ev: React.PointerEvent<HTMLElement>) => {
                  const st = exprDragRef.current;
                  if (!st || st.id !== key) return;
                  if (st.kind === 'hp-move' && !st.moved && Math.hypot(ev.clientX - st.startClientX, ev.clientY - st.startClientY) <= 5) {
                    return;
                  }
                  st.moved = true;
                  const hit = findMeasureBeatAtClientPos(ev.clientX, ev.clientY);
                  if (!hit) return;
                  const bPerM = Math.max(1, hit.mBox.beats);
                  if (st.kind === 'hp-move') {
                    const totalStart = (hit.measureNumber - 1) * bPerM + hit.beat;
                    const totalEnd = totalStart + st.origSpanBeats;
                    const nextStartM = Math.max(1, Math.floor(totalStart / bPerM) + 1);
                    const nextStartB = Math.round((totalStart % bPerM) * 4) / 4;
                    const nextEndM = Math.max(nextStartM, Math.floor(Math.max(0, totalEnd - 0.01) / bPerM) + 1);
                    const nextEndB = Math.round((totalEnd - (nextEndM - 1) * bPerM) * 4) / 4;
                    st.currentStart = nextStartM;
                    st.currentStartBeat = nextStartB;
                    st.currentEnd = nextEndM;
                    st.currentEndBeat = Math.max(0.25, Math.min(bPerM, nextEndB));
                    st.currentStaff = hit.staff;
                    st.currentPlacement = hit.placement;
                    const curW = Math.max(40, right - left);
                    setExprDragPreview({
                      id: key,
                      startMeasure: st.currentStart,
                      endMeasure: st.currentEnd,
                      startBeat: st.currentStartBeat,
                      endBeat: st.currentEndBeat,
                      staff: hit.staff,
                      placement: hit.placement,
                      xStart: hit.x,
                      xEnd: hit.x + curW,
                      y: hit.yMid,
                      type: hp.type,
                    });
                  } else if (st.kind === 'hp-start') {
                    st.currentStart = hit.measureNumber;
                    st.currentStartBeat = hit.beat;
                    setExprDragPreview({
                      id: key,
                      startMeasure: hit.measureNumber,
                      endMeasure: st.origEnd,
                      startBeat: hit.beat,
                      endBeat: st.origEndBeat,
                      staff: st.origStaff,
                      placement: st.origPlacement,
                      xStart: hit.x,
                      xEnd: right,
                      y: top + 14,
                      type: hp.type,
                    });
                  } else if (st.kind === 'hp-end') {
                    st.currentEnd = hit.measureNumber;
                    st.currentEndBeat = Math.max(0.25, hit.beat);
                    setExprDragPreview({
                      id: key,
                      startMeasure: st.origStart,
                      endMeasure: hit.measureNumber,
                      startBeat: st.origStartBeat,
                      endBeat: st.currentEndBeat,
                      staff: st.origStaff,
                      placement: st.origPlacement,
                      xStart: left,
                      xEnd: hit.x,
                      y: top + 14,
                      type: hp.type,
                    });
                  }
                };

                const handleEndDrag = (ev: React.PointerEvent<HTMLElement>) => {
                  const st = exprDragRef.current;
                  if (!st || st.id !== key) return;
                  exprDragRef.current = null;
                  setExprDragPreview(null);
                  try { ev.currentTarget.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
                  const changed =
                    st.currentStart !== st.origStart ||
                    st.currentEnd !== st.origEnd ||
                    Math.abs(st.currentStartBeat - st.origStartBeat) > 0.05 ||
                    Math.abs(st.currentEndBeat - st.origEndBeat) > 0.05 ||
                    st.currentStaff !== st.origStaff ||
                    st.currentPlacement !== st.origPlacement;
                  if (st.moved && changed && onUpdateHairpin) {
                    onUpdateHairpin(hp.startMeasure, hp.type, {
                      newStartMeasure: st.currentStart,
                      newEndMeasure: st.currentEnd,
                      newStartBeat: st.currentStartBeat,
                      newEndBeat: st.currentEndBeat,
                      newStaff: st.currentStaff,
                      newPlacement: st.currentPlacement,
                    });
                  }
                };

                return (
                  <div
                    key={key}
                    style={{
                      position: 'absolute',
                      left,
                      top,
                      width,
                      height: 28,
                      zIndex: isSel ? 27 : 17,
                      pointerEvents: 'auto',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      borderRadius: 10,
                      background: preview
                        ? 'rgba(14,165,233,0.16)'
                        : isSel
                          ? 'rgba(14,165,233,0.14)'
                          : 'rgba(14,165,233,0.04)',
                      border: preview || isSel ? '1.5px solid #0284c7' : '1px dashed rgba(2,132,199,0.28)',
                      cursor: 'grab',
                      touchAction: 'none',
                      userSelect: 'none',
                    }}
                    title="Crescendo / Diminuendo · Direkt verschieben oder an den Punkten ziehen"
                    onPointerDown={(ev) => handleStartDrag(ev, 'hp-move')}
                    onPointerMove={handleMoveDrag}
                    onPointerUp={handleEndDrag}
                    onPointerCancel={handleEndDrag}
                  >
                    {/* Floating action pill ABOVE hairpin when selected (never blocks drag grab!) */}
                    {isSel && !preview && (
                      <div
                        style={{
                          position: 'absolute',
                          left: '50%',
                          bottom: 'calc(100% + 4px)',
                          transform: 'translateX(-50%)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '2px 6px',
                          borderRadius: 999,
                          background: 'rgba(15,23,42,0.9)',
                          color: '#fff',
                          fontSize: 10,
                          fontWeight: 700,
                          whiteSpace: 'nowrap',
                          boxShadow: '0 4px 12px rgba(0,0,0,0.28)',
                        }}
                        onPointerDown={(ev) => ev.stopPropagation()}
                      >
                        <span>{hp.type === 'crescendo' ? '<' : '>'} T.{loM}–{hiM}</span>
                        {onUpdateHairpin && (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              onUpdateHairpin(hp.startMeasure, hp.type, {
                                newType: hp.type === 'crescendo' ? 'diminuendo' : 'crescendo',
                              });
                            }}
                            style={{
                              border: 'none',
                              background: '#0284c7',
                              color: '#fff',
                              borderRadius: 99,
                              padding: '1px 5px',
                              fontSize: 9,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                            }}
                            title="Richtung umkehren (< ↔ >)"
                          >
                            <ArrowLeftRight size={10} />
                          </button>
                        )}
                        {onDeleteHairpin && (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              onDeleteHairpin(hp.startMeasure, hp.type);
                              setSelectedHairpinKey(null);
                            }}
                            style={{
                              border: 'none',
                              background: '#ef4444',
                              color: '#fff',
                              borderRadius: 99,
                              width: 16,
                              height: 16,
                              fontSize: 11,
                              lineHeight: '16px',
                              padding: 0,
                              cursor: 'pointer',
                            }}
                            title="Crescendo/Diminuendo löschen"
                          >
                            ×
                          </button>
                        )}
                      </div>
                    )}

                    {/* Always-visible generous left touch resize handle */}
                    <span
                      title="Start ziehen"
                      style={{
                        width: 26,
                        height: 26,
                        marginLeft: -13,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'ew-resize',
                        flexShrink: 0,
                        touchAction: 'none',
                      }}
                      onPointerDown={(ev) => handleStartDrag(ev, 'hp-start')}
                      onPointerMove={handleMoveDrag}
                      onPointerUp={handleEndDrag}
                      onPointerCancel={handleEndDrag}
                    >
                      <span
                        style={{
                          width: isSel || preview ? 12 : 9,
                          height: isSel || preview ? 12 : 9,
                          borderRadius: 99,
                          background: isSel || preview ? '#0284c7' : 'rgba(2,132,199,0.55)',
                          border: '2px solid #fff',
                          boxShadow: '0 1px 4px rgba(0,0,0,0.3)',
                        }}
                      />
                    </span>

                    {/* Always-visible generous right touch resize handle */}
                    <span
                      title="Ende ziehen"
                      style={{
                        width: 26,
                        height: 26,
                        marginRight: -13,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'ew-resize',
                        flexShrink: 0,
                        touchAction: 'none',
                      }}
                      onPointerDown={(ev) => handleStartDrag(ev, 'hp-end')}
                      onPointerMove={handleMoveDrag}
                      onPointerUp={handleEndDrag}
                      onPointerCancel={handleEndDrag}
                    >
                      <span
                        style={{
                          width: isSel || preview ? 12 : 9,
                          height: isSel || preview ? 12 : 9,
                          borderRadius: 99,
                          background: isSel || preview ? '#0284c7' : 'rgba(2,132,199,0.55)',
                          border: '2px solid #fff',
                          boxShadow: '0 1px 4px rgba(0,0,0,0.3)',
                        }}
                      />
                    </span>
                  </div>
                );
              })}
            </>
          );
        })()}

        {/* Authentic 1:1 SVG-Cloned Sticky Measure-1 Header (Clefs, Brace, Key & Time Sig) */}
        {linearMode && stickyHeaderSvg && (
          <div
            aria-hidden="true"
            style={{
              position: 'sticky',
              left: 0,
              top: 0,
              width: 0,
              height: 0,
              zIndex: 15,
              pointerEvents: 'none',
              overflow: 'visible',
            }}
          >
            <div
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                width: `${stickyHeaderSvg.width}px`,
                height: `${stickyHeaderSvg.height}px`,
                background: 'linear-gradient(90deg, rgba(255,255,255,0.92) 78%, rgba(255,255,255,0) 100%)',
                opacity: scrolledPastClef && clefHelperVisible ? 0.54 : 0,
                transition: clefHelperVisible ? 'opacity 120ms ease-out' : 'opacity 380ms ease-in',
                overflow: 'hidden',
                pointerEvents: 'none',
              }}
              dangerouslySetInnerHTML={{ __html: stickyHeaderSvg.html }}
            />
          </div>
        )}

        {/* Viewport-Pinned 120FPS Handwriting Ink Canvas */}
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
              onClick={handleCopySelection}
              title="Kopieren (zum Einfügen & Versetzen)"
            >
              <Copy size={13} />
            </button>
            {noteClipboard && noteClipboard.length > 0 && (
              <button
                type="button"
                className="sec-pill-btn is-accent"
                onClick={() => handlePasteClipboard()}
                title="Einfügen (danach markiert zum Versetzen)"
              >
                <ClipboardPaste size={13} />
              </button>
            )}
            <button
              type="button"
              className="sec-pill-btn"
              onClick={handleStartCloneStamp}
              title={t(lang, 'editor.stampTool')}
            >
              <Stamp size={13} />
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

      {/* Floating Paste Pill (when clipboard has notes and nothing is currently selected) */}
      {mode === 'select' &&
        selectedTargets.length === 0 &&
        noteClipboard &&
        noteClipboard.length > 0 &&
        !stampClip &&
        createPortal(
          <div
            className="sec-floating-pill"
            style={{ left: '50%', bottom: 'calc(5.2rem + var(--safe-bottom))', transform: 'translateX(-50%)' }}
            role="toolbar"
            aria-label="Zwischenablage"
          >
            <button
              type="button"
              className="sec-pill-btn is-accent"
              onClick={() => handlePasteClipboard()}
              title="Kopierte Noten hier einfügen"
            >
              <ClipboardPaste size={13} /> Einfügen ({noteClipboard.length})
            </button>
            <button
              type="button"
              className="sec-pill-btn"
              onClick={() => setNoteClipboard(null)}
              title="Zwischenablage leeren"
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

      {/* Clone-Stamp Mode Banner (Select Mode) */}
      {mode === 'select' &&
        stampClip &&
        stampClip.length > 0 &&
        createPortal(
          <div className="sec-stamp-banner" role="status">
            <Stamp size={13} />
            <span>
              {t(lang, 'editor.stampBanner')} ({stampClip.length})
            </span>
            <button
              type="button"
              className="sec-pill-btn is-accent"
              onClick={() => setStampClip(null)}
            >
              <Check size={13} /> {t(lang, 'editor.stampDone')}
            </button>
          </div>,
          document.body
        )}

      {/* Floating Ink HUD (Handwriting Batch Mode — Drag & Snap + Inline/Parallel Stacking) */}
      {mode === 'handwriting' &&
        createPortal(
          <>
            <ToolbarSnapPreview />
            <div
              ref={inkHudRef}
              className={`sec-ink-hud${inkIsVertical ? ' is-vertical' : ''}`}
              role="toolbar"
              aria-label={t(lang, 'editor.modeHandwriting')}
              style={inkDockStyle}
            >
              <button
                type="button"
                className="sec-pill-btn"
                style={{ cursor: 'grab', touchAction: 'none', padding: '0 3px' }}
                title="Ziehen & an Rand / andere Leiste andocken"
                onPointerDown={(ev) => {
                  ev.stopPropagation();
                  ev.currentTarget.setPointerCapture(ev.pointerId);
                  const rect = inkHudRef.current?.getBoundingClientRect();
                  const origX = rect ? rect.left : inkDockState.floatX;
                  const origY = rect ? rect.top : inkDockState.floatY;
                  if (inkDockState.zone !== 'floating') {
                    setInkFloatingPos(origX, origY);
                  }
                  inkHudDragRef.current = {
                    pointerId: ev.pointerId,
                    startX: ev.clientX,
                    startY: ev.clientY,
                    origX,
                    origY,
                    pendingSnap: null,
                  };
                }}
                onPointerMove={(ev) => {
                  const st = inkHudDragRef.current;
                  if (!st || st.pointerId !== ev.pointerId) return;
                  const rect = inkHudRef.current?.getBoundingClientRect();
                  setInkFloatingPos(
                    st.origX + (ev.clientX - st.startX),
                    st.origY + (ev.clientY - st.startY)
                  );
                  const target = resolveDragSnap(
                    'editor-ink',
                    ev.clientX,
                    ev.clientY,
                    rect?.width ?? 280,
                    rect?.height ?? 42
                  );
                  st.pendingSnap = target;
                  setInkSnapPreview(target.zone === 'floating' ? null : target);
                }}
                onPointerUp={(ev) => {
                  const st = inkHudDragRef.current;
                  if (!st || st.pointerId !== ev.pointerId) return;
                  inkHudDragRef.current = null;
                  try {
                    ev.currentTarget.releasePointerCapture(ev.pointerId);
                  } catch {
                    /* ignore */
                  }
                  setInkSnapPreview(null);
                  if (st.pendingSnap) {
                    commitInkSnap(st.pendingSnap);
                  }
                }}
                onPointerCancel={() => {
                  inkHudDragRef.current = null;
                  setInkSnapPreview(null);
                }}
              >
                {inkIsVertical ? <GripVertical size={13} /> : <GripHorizontal size={13} />}
              </button>
            <button
              type="button"
              className={`sec-pill-btn${isPenOnlyActive ? ' is-accent' : ''}`}
              onClick={cyclePenMode}
              title={
                penMode === 'pen-only'
                  ? t(lang, 'editor.stylusModePen')
                  : penMode === 'all'
                    ? t(lang, 'editor.stylusModeAll')
                    : `${t(lang, 'editor.stylusModeAuto')} (${isPenOnlyActive ? t(lang, 'editor.stylusModePen') : t(lang, 'editor.stylusModeAll')})`
              }
            >
              {isPenOnlyActive ? <PenTool size={13} /> : <Hand size={13} />}
            </button>
            <button
              type="button"
              className={`sec-pill-btn${penNoteDragEnabled ? ' is-accent' : ''}`}
              onClick={() => {
                setPenNoteDragEnabled((v) => {
                  const next = !v;
                  try { window.localStorage.setItem('musiscan_pen_note_drag_v1', next ? '1' : '0'); } catch { /* ignore */ }
                  return next;
                });
              }}
              title="Notenkopf per Stift vertikal verschieben"
            >
              <MoveVertical size={13} />
            </button>
            <button
              type="button"
              className={`sec-pill-btn${eraserActive ? ' is-eraser-on' : ''}`}
              onClick={() => setEraserActive((v) => !v)}
              title={t(lang, 'editor.eraserTool')}
            >
              <Eraser size={13} />
            </button>
            <button
              type="button"
              className={`sec-pill-btn${inkAudioPreview ? ' is-accent' : ''}`}
              onClick={() => setInkAudioPreview((v) => !v)}
              title={inkAudioPreview ? t(lang, 'editor.inkAudioOn') : t(lang, 'editor.inkAudioOff')}
            >
              {inkAudioPreview ? <Volume2 size={13} /> : <VolumeX size={13} />}
            </button>
            {onRequestZoomFocus && (
              <button
                type="button"
                className={`sec-pill-btn${writingFocusActive ? ' is-accent' : ''}`}
                onClick={() => {
                  if (writingFocusActive) {
                    onRequestZoomFocus(null);
                  } else {
                    const center = activeInkStaff
                      ? {
                          x: activeInkStaff.x + activeInkStaff.width / 2,
                          y: (activeInkStaff.staffTopY + activeInkStaff.staffBottomY) / 2,
                        }
                      : undefined;
                    onRequestZoomFocus(2.0, center);
                  }
                }}
                title={t(lang, 'editor.focusZoom')}
              >
                {writingFocusActive ? <Minimize2 size={13} /> : <ZoomIn size={13} />}
              </button>
            )}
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
            <button
              type="button"
              className="sec-pill-btn"
              disabled={inkStrokeCount === 0 && !canUndo}
              onClick={() => {
                if (inkStrokesRef.current.length > 0) undoLastInkStroke();
                else onUndo();
              }}
              title={t(lang, 'editor.undo')}
            >
              <Undo2 size={13} />
            </button>
            {inkStrokeCount > 0 && (
              <>
                <span className="sec-pill-count">{inkStrokeCount}</span>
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
            </div>
          </>,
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
