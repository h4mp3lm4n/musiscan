import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  GripHorizontal,
  GripVertical,
  Loader2,
  MousePointer2,
  Move,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PanelTop,
  PenTool,
  Pin,
  Plus,
  Redo2,
  Save,
  SlidersHorizontal,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type {
  ChordPlacementMode,
  EditorAccidental,
  EditorDockPlacement,
  EditorDots,
  EditorDuration,
  NotationInputMode,
  ScoreHairpinInfo,
} from '../utils/musicXmlEditor';
import { t } from '../utils/i18n';
import type { UiLanguage } from '../utils/uiTheme';

const DOCK_STORAGE_KEY = 'musiscan_editor_dock_v1';
const FLOAT_POS_STORAGE_KEY = 'musiscan_editor_float_pos_v1';

type FlyoutId = null | 'notes' | 'accidentals' | 'expression' | 'measure' | 'lead' | 'actions';

export type BarlineRepeatKind =
  | 'forward'
  | 'backward'
  | 'double'
  | 'final'
  | 'volta1'
  | 'volta2'
  | 'clear';

export type ArticulationKind = 'staccato' | 'accent' | 'tenuto' | 'fermata';

export interface NotationEditorBarProps {
  lang: UiLanguage;
  mode: NotationInputMode;
  onModeChange: (mode: NotationInputMode) => void;
  duration: EditorDuration;
  onDurationChange: (dur: EditorDuration) => void;
  dots: EditorDots;
  onDotsChange: (dots: EditorDots) => void;
  isRest: boolean;
  onIsRestChange: (rest: boolean) => void;
  tripletMode: boolean;
  onTripletModeChange: (triplet: boolean) => void;
  accidental: EditorAccidental;
  onAccidentalChange: (acc: EditorAccidental) => void;
  accidentalPinned?: boolean;
  onAccidentalPinnedChange?: (pinned: boolean) => void;
  chordMode: ChordPlacementMode;
  onChordModeChange: (chordMode: ChordPlacementMode) => void;
  targetMeasure: number;
  totalMeasures: number;
  onTargetMeasureChange: (measureNum: number) => void;
  targetStaff: number;
  staffCount: number;
  onTargetStaffChange: (staff: number) => void;
  keyFifths: number;
  onKeyFifthsChange: (fifths: number) => void;
  tempoVal: number;
  onTempoValChange: (bpm: number) => void;
  hairpinSpan: number;
  onHairpinSpanChange: (span: number) => void;
  hairpins?: ScoreHairpinInfo[];
  onResizeHairpin?: (startMeasure: number, type: 'crescendo' | 'diminuendo', delta: -1 | 1) => void;
  onDeleteHairpin?: (startMeasure: number, type: 'crescendo' | 'diminuendo') => void;
  chromeHidden?: boolean;
  hasSelection: boolean;
  canUndo: boolean;
  canRedo: boolean;
  dirty: boolean;
  saving: boolean;
  canSave: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
  onClose: () => void;
  onToggleTie: () => void;
  onToggleSlur: () => void;
  onToggleArticulation: (art: ArticulationKind) => void;
  onInsertDynamic: (dyn: string) => void;
  onInsertHairpin: (kind: 'crescendo' | 'diminuendo') => void;
  onStopHairpin: () => void;
  onInsertTempoWords: (text: string) => void;
  onInsertMetronome: (bpm: number) => void;
  onSetClef: (sign: 'G' | 'F' | 'C', line: number) => void;
  onSetTimeSig: (beats: number, beatType: number) => void;
  onSetBarlineRepeat: (kind: BarlineRepeatKind) => void;
  onInsertMarker: (marker: 'segno' | 'coda') => void;
  onAddMeasure: () => void;
  onDeleteMeasure: () => void;
  onDockPlacementChange?: (placement: EditorDockPlacement) => void;
  dimmed?: boolean;
  voiceLayer?: 1 | 2;
  onVoiceLayerChange?: (v: 1 | 2) => void;
  onOpenChordStrip?: () => void;
  onOpenLyricStrip?: () => void;
  onSetRehearsalMark?: (label: string | null) => void;
  onCopyMeasure?: () => void;
  onPasteMeasure?: () => void;
  hasCopiedMeasure?: boolean;
  onDuplicateMeasure?: () => void;
  onFlipStem?: () => void;
  onToggleBeamBreak?: () => void;
  onToggleGraceNote?: () => void;
  onToggleOrnament?: (orn: 'trill-mark' | 'mordent' | 'turn' | 'arpeggiate') => void;
  onInsertOctaveShift?: (mode: '8va' | '8vb' | 'stop') => void;
  onInsertPedal?: (type: 'start' | 'change' | 'stop') => void;
}

const NOTE_GLYPHS: Record<EditorDuration, string> = {
  whole: '𝅝',
  half: '𝅗𝅥',
  quarter: '𝅘𝅥',
  eighth: '𝅘𝅥𝅮',
  '16th': '𝅘𝅥𝅯',
  '32nd': '𝅘𝅥𝅰',
  '64th': '𝅘𝅥𝅱',
};

const REST_GLYPHS: Record<EditorDuration, string> = {
  whole: '𝄻',
  half: '𝄼',
  quarter: '𝄽',
  eighth: '𝄾',
  '16th': '𝄿',
  '32nd': '𝅀',
  '64th': '𝅁',
};

const NOTE_OPTIONS: Array<{ id: EditorDuration; key: 'whole' | 'half' | 'quarter' | 'eighth' | '16th' | '32nd' }> = [
  { id: 'whole', key: 'whole' },
  { id: 'half', key: 'half' },
  { id: 'quarter', key: 'quarter' },
  { id: 'eighth', key: 'eighth' },
  { id: '16th', key: '16th' },
  { id: '32nd', key: '32nd' },
];

const ACCIDENTAL_OPTIONS: Array<{ id: EditorAccidental; sym: string; titleKey: 'accAuto' | 'accSharp' | 'accFlat' | 'accNatural' | 'accDoubleSharp' | 'accDoubleFlat' }> = [
  { id: null, sym: '∅', titleKey: 'accAuto' },
  { id: 1, sym: '♯', titleKey: 'accSharp' },
  { id: -1, sym: '♭', titleKey: 'accFlat' },
  { id: 0, sym: '♮', titleKey: 'accNatural' },
  { id: 2, sym: '𝄪', titleKey: 'accDoubleSharp' },
  { id: -2, sym: '𝄫', titleKey: 'accDoubleFlat' },
];

const DYNAMICS_LIST = ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'sfz', 'fp'];
const TEMPO_WORDS = ['Andante', 'Moderato', 'Allegro', 'rit.', 'a tempo'];
const TIME_SIGS: Array<[number, number]> = [
  [2, 4],
  [3, 4],
  [4, 4],
  [2, 2],
  [3, 8],
  [6, 8],
  [9, 8],
  [12, 8],
  [5, 4],
];

const DOCK_OPTIONS: Array<{ id: EditorDockPlacement; labelKey: 'dockLeft' | 'dockRight' | 'dockTop' | 'dockBottom' | 'dockFloating' }> = [
  { id: 'left', labelKey: 'dockLeft' },
  { id: 'right', labelKey: 'dockRight' },
  { id: 'top', labelKey: 'dockTop' },
  { id: 'bottom', labelKey: 'dockBottom' },
  { id: 'floating', labelKey: 'dockFloating' },
];

function loadDockPlacement(): EditorDockPlacement {
  try {
    const raw = window.localStorage.getItem(DOCK_STORAGE_KEY);
    if (raw === 'left' || raw === 'right' || raw === 'top' || raw === 'bottom' || raw === 'floating') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'right';
}

function loadFloatPos(): { x: number; y: number } {
  try {
    const raw = window.localStorage.getItem(FLOAT_POS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { x?: number; y?: number };
      if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
        return clampFloatPos(parsed.x, parsed.y);
      }
    }
  } catch {
    // ignore storage errors
  }
  return clampFloatPos(
    Math.max(12, window.innerWidth - 360),
    Math.max(88, Math.round(window.innerHeight * 0.22))
  );
}

function clampFloatPos(x: number, y: number, railW = 420, railH = 52): { x: number; y: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
  const effW = Math.min(railW, Math.max(48, vw - 16));
  const effH = Math.min(railH, Math.max(44, vh - 72));
  const maxX = Math.max(8, vw - effW - 8);
  const maxY = Math.max(56, vh - effH - 12);
  return {
    x: Math.max(8, Math.min(maxX, Math.round(x))),
    y: Math.max(56, Math.min(maxY, Math.round(y))),
  };
}

function renderDockIcon(id: EditorDockPlacement, size = 15): React.ReactNode {
  switch (id) {
    case 'left':
      return <PanelLeft size={size} />;
    case 'right':
      return <PanelRight size={size} />;
    case 'top':
      return <PanelTop size={size} />;
    case 'bottom':
      return <PanelBottom size={size} />;
    case 'floating':
      return <Move size={size} />;
  }
}

export const NotationEditorBar: React.FC<NotationEditorBarProps> = ({
  lang,
  mode,
  onModeChange,
  duration,
  onDurationChange,
  dots,
  onDotsChange,
  isRest,
  onIsRestChange,
  tripletMode,
  onTripletModeChange,
  accidental,
  onAccidentalChange,
  accidentalPinned = false,
  onAccidentalPinnedChange,
  chordMode,
  onChordModeChange,
  targetMeasure,
  totalMeasures,
  onTargetMeasureChange,
  targetStaff,
  staffCount,
  onTargetStaffChange,
  keyFifths,
  onKeyFifthsChange,
  tempoVal,
  onTempoValChange,
  hairpinSpan,
  onHairpinSpanChange,
  hairpins = [],
  onResizeHairpin,
  onDeleteHairpin,
  chromeHidden = false,
  hasSelection,
  canUndo,
  canRedo,
  dirty,
  saving,
  canSave,
  onUndo,
  onRedo,
  onSave,
  onClose,
  onToggleTie,
  onToggleSlur,
  onToggleArticulation,
  onInsertDynamic,
  onInsertHairpin,
  onStopHairpin,
  onInsertTempoWords,
  onInsertMetronome,
  onSetClef,
  onSetTimeSig,
  onSetBarlineRepeat,
  onInsertMarker,
  onAddMeasure,
  onDeleteMeasure,
  onDockPlacementChange,
  dimmed = false,
  voiceLayer = 1,
  onVoiceLayerChange,
  onOpenChordStrip,
  onOpenLyricStrip,
  onSetRehearsalMark,
  onCopyMeasure,
  onPasteMeasure,
  hasCopiedMeasure = false,
  onDuplicateMeasure,
  onFlipStem,
  onToggleBeamBreak,
  onToggleGraceNote,
  onToggleOrnament,
  onInsertOctaveShift,
  onInsertPedal,
}) => {
  const [dock, setDock] = useState<EditorDockPlacement>(loadDockPlacement);
  const [floatPos, setFloatPos] = useState<{ x: number; y: number }>(loadFloatPos);
  const [collapsed, setCollapsed] = useState(false);
  const [openFlyout, setOpenFlyout] = useState<FlyoutId>(null);
  const [flyoutStyle, setFlyoutStyle] = useState<React.CSSProperties>({});

  const railRef = useRef<HTMLDivElement | null>(null);
  const flyoutRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const isVertical = dock === 'left' || dock === 'right';

  const clampWithActualRail = useCallback((pos: { x: number; y: number }): { x: number; y: number } => {
    const rect = railRef.current?.getBoundingClientRect();
    if (rect && rect.width > 10 && rect.height > 10) {
      return clampFloatPos(pos.x, pos.y, rect.width, rect.height);
    }
    return clampFloatPos(pos.x, pos.y);
  }, []);

  const setAndPersistDock = useCallback(
    (next: EditorDockPlacement) => {
      setDock(next);
      setOpenFlyout(null);
      if (next === 'floating') {
        setFloatPos((prev) => clampWithActualRail(prev));
      }
      try {
        window.localStorage.setItem(DOCK_STORAGE_KEY, next);
      } catch {
        // ignore
      }
      onDockPlacementChange?.(next);
    },
    [clampWithActualRail, onDockPlacementChange]
  );

  // Keep floating rail clamped using its ACTUAL rendered width/height on mount, dock switch, collapse, and resize
  useLayoutEffect(() => {
    if (dock !== 'floating') return;
    const raf = window.requestAnimationFrame(() => {
      setFloatPos((prev) => {
        const next = clampWithActualRail(prev);
        if (next.x === prev.x && next.y === prev.y) return prev;
        try {
          window.localStorage.setItem(FLOAT_POS_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [dock, collapsed, clampWithActualRail]);

  useEffect(() => {
    const onResize = () => {
      setFloatPos((prev) => clampWithActualRail(prev));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [clampWithActualRail]);

  // Position compact flyout popover strictly adjacent to its trigger button & clamped using ACTUAL measured height/width
  const updateFlyoutPosition = useCallback(() => {
    if (!openFlyout) return;
    const trigger = btnRefs.current[openFlyout];
    const rail = railRef.current;
    if (!trigger || !rail) return;

    const btnRect = trigger.getBoundingClientRect();
    const railRect = rail.getBoundingClientRect();
    const flyRect = flyoutRef.current?.getBoundingClientRect();
    const gap = 8;
    const estW = flyRect && flyRect.width > 40 ? flyRect.width : 272;
    const estH = flyRect && flyRect.height > 40 ? flyRect.height : 300;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 12;

    let left = pad;
    let top = 58;

    if (dock === 'left') {
      left = Math.max(pad, Math.min(vw - estW - pad, railRect.right + gap));
      top = Math.max(pad, Math.min(vh - estH - pad, btnRect.top + btnRect.height / 2 - estH / 2));
    } else if (dock === 'right') {
      left = Math.max(pad, Math.min(vw - estW - pad, railRect.left - estW - gap));
      top = Math.max(pad, Math.min(vh - estH - pad, btnRect.top + btnRect.height / 2 - estH / 2));
    } else if (dock === 'top') {
      left = Math.max(pad, Math.min(vw - estW - pad, btnRect.left + btnRect.width / 2 - estW / 2));
      top = Math.max(pad, Math.min(vh - estH - pad, railRect.bottom + gap));
    } else if (dock === 'bottom') {
      left = Math.max(pad, Math.min(vw - estW - pad, btnRect.left + btnRect.width / 2 - estW / 2));
      const maxBottom = Math.max(pad, vh - (railRect.top - gap));
      setFlyoutStyle({
        left: `${Math.round(left)}px`,
        bottom: `${Math.round(maxBottom)}px`,
        maxWidth: `${Math.min(308, vw - 16)}px`,
        maxHeight: `${Math.max(160, Math.round(railRect.top - gap - pad))}px`,
      });
      return;
    } else {
      left = Math.max(pad, Math.min(vw - estW - pad, btnRect.left + btnRect.width / 2 - estW / 2));
      const spaceBelow = vh - (railRect.bottom + gap) - pad;
      const spaceAbove = railRect.top - gap - pad;
      if (spaceBelow >= estH || spaceBelow >= spaceAbove) {
        top = Math.max(pad, Math.min(vh - estH - pad, railRect.bottom + gap));
      } else {
        setFlyoutStyle({
          left: `${Math.round(left)}px`,
          bottom: `${Math.round(Math.max(pad, vh - (railRect.top - gap)))}px`,
          maxWidth: `${Math.min(308, vw - 16)}px`,
          maxHeight: `${Math.max(160, Math.round(spaceAbove))}px`,
        });
        return;
      }
    }

    setFlyoutStyle({
      left: `${Math.round(left)}px`,
      top: `${Math.round(top)}px`,
      maxWidth: `${Math.min(308, vw - 16)}px`,
      maxHeight: `${Math.max(160, Math.round(vh - pad * 2))}px`,
    });
  }, [dock, openFlyout]);

  useLayoutEffect(() => {
    updateFlyoutPosition();
    if (!openFlyout) return;
    // Second pass after portal DOM paints so measured flyout height clamps bottom overflow exactly
    const raf = window.requestAnimationFrame(() => updateFlyoutPosition());
    return () => window.cancelAnimationFrame(raf);
  }, [updateFlyoutPosition, floatPos, collapsed, openFlyout]);

  useEffect(() => {
    if (!openFlyout) return;
    const onResize = () => updateFlyoutPosition();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenFlyout(null);
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey);
    };
  }, [openFlyout, updateFlyoutPosition]);

  const toggleFlyout = (id: Exclude<FlyoutId, null>) => {
    setOpenFlyout((cur) => (cur === id ? null : id));
  };

  const handleDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const railRect = railRef.current?.getBoundingClientRect();
    let startOrigX = floatPos.x;
    let startOrigY = floatPos.y;
    if (dock !== 'floating' && railRect) {
      startOrigX = railRect.left;
      startOrigY = railRect.top;
      setFloatPos(clampFloatPos(startOrigX, startOrigY));
      setAndPersistDock('floating');
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: startOrigX,
      origY: startOrigY,
    };
  };

  const handleDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    const next = clampWithActualRail({
      x: st.origX + (e.clientX - st.startX),
      y: st.origY + (e.clientY - st.startY),
    });
    setFloatPos(next);
  };

  const handleDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const clamped = clampWithActualRail(floatPos);
    setFloatPos(clamped);
    try {
      window.localStorage.setItem(FLOAT_POS_STORAGE_KEY, JSON.stringify(clamped));
    } catch {
      // ignore
    }
  };

  const activeNoteSymbol = isRest ? REST_GLYPHS[duration] : NOTE_GLYPHS[duration];
  const activeAccSymbol =
    accidental === 1
      ? '♯'
      : accidental === -1
        ? '♭'
        : accidental === 0
          ? '♮'
          : accidental === 2
            ? '𝄪'
            : accidental === -2
              ? '𝄫'
              : '♯♭';

  const anchorStyle: React.CSSProperties =
    dock === 'floating' ? { left: `${floatPos.x}px`, top: `${floatPos.y}px` } : {};

  const closeAfter = (fn: () => void) => {
    fn();
    setOpenFlyout(null);
  };

  return (
    <>
      <div
        className={`ned-rail-anchor dock-${dock}${chromeHidden ? ' chrome-hidden' : ''}${dimmed ? ' is-dimmed' : ''}`}
        style={anchorStyle}
        role="toolbar"
        aria-label={t(lang, 'editor.title')}
      >
        <div
          ref={railRef}
          className={`ned-rail ${isVertical ? 'is-vertical' : 'is-horizontal'} ${collapsed ? 'is-collapsed' : ''}`}
        >
          {/* Drag Handle (drags floating rail, or detaches docked rail into floating!) */}
          <div
            className="ned-drag-handle"
            title={t(lang, 'editor.dragHandle')}
            onPointerDown={handleDragStart}
            onPointerMove={handleDragMove}
            onPointerUp={handleDragEnd}
            onPointerCancel={handleDragEnd}
          >
            {isVertical ? <GripHorizontal size={14} /> : <GripVertical size={14} />}
          </div>

          {collapsed ? (
            <button
              type="button"
              className="ned-btn is-active"
              onClick={() => setCollapsed(false)}
              title={t(lang, 'editor.expand')}
              aria-label={t(lang, 'editor.expand')}
            >
              <span className="ned-sym">{activeNoteSymbol}</span>
              {dirty && <span className="ned-dirty-dot" />}
            </button>
          ) : (
            <>
              {/* 3 Core Modes Always Visible */}
              <button
                type="button"
                className={`ned-btn ${mode === 'manual' ? 'is-active' : ''}`}
                onClick={() => {
                  onModeChange('manual');
                  setOpenFlyout(null);
                }}
                title={t(lang, 'editor.modeManual')}
                aria-label={t(lang, 'editor.modeManual')}
              >
                <Plus size={17} />
              </button>
              <button
                type="button"
                className={`ned-btn ${mode === 'handwriting' ? 'is-active' : ''}`}
                onClick={() => {
                  onModeChange('handwriting');
                  setOpenFlyout(null);
                }}
                title={t(lang, 'editor.modeHandwriting')}
                aria-label={t(lang, 'editor.modeHandwriting')}
              >
                <PenTool size={16} />
              </button>
              <button
                type="button"
                className={`ned-btn ${mode === 'select' ? 'is-active' : ''}`}
                onClick={() => {
                  onModeChange('select');
                  setOpenFlyout(null);
                }}
                title={t(lang, 'editor.modeSelect')}
                aria-label={t(lang, 'editor.modeSelect')}
              >
                <MousePointer2 size={16} />
              </button>

              <span className="ned-divider" aria-hidden="true" />

              {/* Compact Category Buttons (active symbol shown right on icon) */}
              <button
                ref={(el) => {
                  btnRefs.current.notes = el;
                }}
                type="button"
                className={`ned-btn ${openFlyout === 'notes' ? 'is-open' : ''}`}
                onClick={() => toggleFlyout('notes')}
                title={t(lang, 'editor.catNotes')}
                aria-label={t(lang, 'editor.catNotes')}
              >
                <span className="ned-sym-lg">{activeNoteSymbol}</span>
                {(dots > 0 || tripletMode) && (
                  <span className="ned-btn-badge">
                    {dots === 2 ? '..' : dots === 1 ? '.' : ''}
                    {tripletMode ? '3' : ''}
                  </span>
                )}
              </button>

              <button
                ref={(el) => {
                  btnRefs.current.accidentals = el;
                }}
                type="button"
                className={`ned-btn ${openFlyout === 'accidentals' ? 'is-open' : ''}`}
                onClick={() => toggleFlyout('accidentals')}
                title={t(lang, 'editor.catAccidentals')}
                aria-label={t(lang, 'editor.catAccidentals')}
              >
                <span className="ned-sym">{activeAccSymbol}</span>
                {chordMode !== 'auto' && (
                  <span className="ned-btn-badge">{chordMode === 'chord' ? '+' : '1'}</span>
                )}
              </button>

              <button
                ref={(el) => {
                  btnRefs.current.expression = el;
                }}
                type="button"
                className={`ned-btn ${openFlyout === 'expression' ? 'is-open' : ''}`}
                onClick={() => toggleFlyout('expression')}
                title={t(lang, 'editor.catExpression')}
                aria-label={t(lang, 'editor.catExpression')}
              >
                <span className="ned-sym" style={{ fontStyle: 'italic' }}>
                  f
                </span>
              </button>

              <button
                ref={(el) => {
                  btnRefs.current.measure = el;
                }}
                type="button"
                className={`ned-btn ${openFlyout === 'measure' ? 'is-open' : ''}`}
                onClick={() => toggleFlyout('measure')}
                title={t(lang, 'editor.catMeasure')}
                aria-label={t(lang, 'editor.catMeasure')}
              >
                <span className="ned-sym-lg">𝄞</span>
              </button>

              <button
                ref={(el) => {
                  btnRefs.current.lead = el;
                }}
                type="button"
                className={`ned-btn ${openFlyout === 'lead' ? 'is-open' : ''}`}
                onClick={() => toggleFlyout('lead')}
                title="Akkorde, Liedtext & Form-Marker"
                aria-label="Akkorde, Liedtext & Form-Marker"
              >
                <span className="ned-sym" style={{ fontSize: 10.5, fontWeight: 800 }}>
                  Cm
                </span>
              </button>

              {onVoiceLayerChange && (
                <button
                  type="button"
                  className={`ned-btn ${voiceLayer === 2 ? 'is-active' : ''}`}
                  onClick={() => onVoiceLayerChange(voiceLayer === 1 ? 2 : 1)}
                  title="Stimme umschalten (V1 / V2)"
                  aria-label="Stimme umschalten"
                  style={
                    voiceLayer === 2
                      ? { background: '#10b981', color: '#fff', borderColor: '#059669' }
                      : undefined
                  }
                >
                  <span className="ned-sym" style={{ fontSize: 10.5, fontWeight: 800 }}>
                    V{voiceLayer}
                  </span>
                </button>
              )}

              <span className="ned-divider" aria-hidden="true" />

              {/* Quick Undo & Save + Actions/Dock Flyout */}
              <button
                type="button"
                className="ned-btn"
                disabled={!canUndo}
                onClick={onUndo}
                title={t(lang, 'editor.undo')}
                aria-label={t(lang, 'editor.undo')}
              >
                <Undo2 size={16} />
              </button>

              {canSave && (
                <button
                  type="button"
                  className="ned-btn"
                  disabled={!dirty || saving}
                  onClick={onSave}
                  title={saving ? t(lang, 'editor.saving') : t(lang, 'editor.save')}
                  aria-label={t(lang, 'editor.save')}
                >
                  {saving ? <Loader2 size={16} className="spin" /> : <Save size={16} />}
                  {dirty && !saving && <span className="ned-dirty-dot" />}
                </button>
              )}

              <button
                ref={(el) => {
                  btnRefs.current.actions = el;
                }}
                type="button"
                className={`ned-btn ${openFlyout === 'actions' ? 'is-open' : ''}`}
                onClick={() => toggleFlyout('actions')}
                title={t(lang, 'editor.catActions')}
                aria-label={t(lang, 'editor.catActions')}
              >
                <SlidersHorizontal size={15} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Category Flyout Popover (renders outside rail via portal so never clipped!) */}
      {openFlyout &&
        !collapsed &&
        createPortal(
          <>
            <div
              className="ned-flyout-backdrop"
              onClick={() => setOpenFlyout(null)}
              aria-hidden="true"
            />
            <div
              ref={flyoutRef}
              className="ned-flyout"
              style={flyoutStyle}
              role="dialog"
              aria-label={t(lang, 'editor.title')}
            >
              {openFlyout === 'notes' && (
                <>
                  <div className="ned-flyout-head">
                    <span>{t(lang, 'editor.catNotes')}</span>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => setOpenFlyout(null)}
                      aria-label={t(lang, 'editor.close')}
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="ned-chip-row">
                    {NOTE_OPTIONS.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className={`ned-chip ${duration === item.id ? 'is-active' : ''}`}
                        onClick={() => closeAfter(() => onDurationChange(item.id))}
                        title={t(lang, `editor.${item.key}`)}
                      >
                        <span className="ned-sym-lg">
                          {isRest ? REST_GLYPHS[item.id] : NOTE_GLYPHS[item.id]}
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="ned-chip-row">
                    <button
                      type="button"
                      className={`ned-chip ${isRest ? 'is-active' : ''}`}
                      onClick={() => onIsRestChange(!isRest)}
                      title={t(lang, 'editor.rest')}
                    >
                      <span className="ned-sym">{isRest ? REST_GLYPHS.quarter : NOTE_GLYPHS.quarter}</span>{' '}
                      {t(lang, 'editor.rest')}
                    </button>
                    {([0, 1, 2] as const).map((dt) => (
                      <button
                        key={dt}
                        type="button"
                        className={`ned-chip ${dots === dt ? 'is-active' : ''}`}
                        onClick={() => closeAfter(() => onDotsChange(dt))}
                        title={t(lang, 'editor.dot')}
                      >
                        {dt === 0 ? '○' : dt === 1 ? '•' : '••'}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`ned-chip ${tripletMode ? 'is-active' : ''}`}
                      onClick={() => closeAfter(() => onTripletModeChange(!tripletMode))}
                      title={t(lang, 'editor.triplet')}
                    >
                      ³ {t(lang, 'editor.triplet')}
                    </button>
                  </div>
                </>
              )}

              {openFlyout === 'accidentals' && (
                <>
                  <div className="ned-flyout-head">
                    <span>{t(lang, 'editor.catAccidentals')}</span>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => setOpenFlyout(null)}
                      aria-label={t(lang, 'editor.close')}
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="ned-chip-row">
                    {ACCIDENTAL_OPTIONS.map((acc) => (
                      <button
                        key={String(acc.id)}
                        type="button"
                        className={`ned-chip ${accidental === acc.id ? 'is-active' : ''}`}
                        onClick={() => closeAfter(() => onAccidentalChange(acc.id))}
                        title={t(lang, `editor.${acc.titleKey}`)}
                      >
                        <span className="ned-sym">{acc.sym}</span>
                      </button>
                    ))}
                  </div>
                  {onAccidentalPinnedChange && (
                    <div className="ned-chip-row">
                      <button
                        type="button"
                        className={`ned-chip ${accidentalPinned ? 'is-active' : ''}`}
                        onClick={() => onAccidentalPinnedChange(!accidentalPinned)}
                        title={accidentalPinned ? t(lang, 'editor.accPin') : t(lang, 'editor.accOneShot')}
                      >
                        <Pin size={12} />{' '}
                        {accidentalPinned ? t(lang, 'editor.accPin') : t(lang, 'editor.accOneShot')}
                      </button>
                    </div>
                  )}
                  <div className="ned-flyout-section">
                    <span className="ned-flyout-label">{t(lang, 'editor.chordForce')}</span>
                    <div className="ned-chip-row">
                      {(
                        [
                          { id: 'auto', key: 'chordAuto' },
                          { id: 'chord', key: 'chordForce' },
                          { id: 'single', key: 'chordSingle' },
                        ] as const
                      ).map((cm) => (
                        <button
                          key={cm.id}
                          type="button"
                          className={`ned-chip ${chordMode === cm.id ? 'is-active' : ''}`}
                          onClick={() => closeAfter(() => onChordModeChange(cm.id))}
                        >
                          {t(lang, `editor.${cm.key}`)}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {openFlyout === 'expression' && (
                <>
                  <div className="ned-flyout-head">
                    <span>{t(lang, 'editor.catExpression')}</span>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => setOpenFlyout(null)}
                      aria-label={t(lang, 'editor.close')}
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="ned-flyout-section">
                    <div className="ned-chip-row">
                      <button
                        type="button"
                        className="ned-chip"
                        disabled={!hasSelection}
                        onClick={() => closeAfter(onToggleTie)}
                        title={t(lang, 'editor.tie')}
                      >
                        ⌒ {t(lang, 'editor.tie')}
                      </button>
                      <button
                        type="button"
                        className="ned-chip"
                        disabled={!hasSelection}
                        onClick={() => closeAfter(onToggleSlur)}
                        title={t(lang, 'editor.slur')}
                      >
                        ⌢ {t(lang, 'editor.slur')}
                      </button>
                      {(
                        [
                          { id: 'staccato', sym: '•', label: 'staccato' },
                          { id: 'accent', sym: '>', label: 'accent' },
                          { id: 'tenuto', sym: '−', label: 'tenuto' },
                          { id: 'fermata', sym: '𝄐', label: 'fermata' },
                        ] as const
                      ).map((art) => (
                        <button
                          key={art.id}
                          type="button"
                          className="ned-chip"
                          disabled={!hasSelection}
                          onClick={() => closeAfter(() => onToggleArticulation(art.id))}
                          title={t(lang, `editor.${art.label}`)}
                        >
                          <span className="ned-sym">{art.sym}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="ned-flyout-section">
                    <span className="ned-flyout-label">
                      {t(lang, 'editor.dynamics')} · T.{targetMeasure}
                    </span>
                    <div className="ned-chip-row">
                      {DYNAMICS_LIST.map((dyn) => (
                        <button
                          key={dyn}
                          type="button"
                          className="ned-chip"
                          style={{ fontStyle: 'italic', fontFamily: 'Georgia, serif' }}
                          onClick={() => closeAfter(() => onInsertDynamic(dyn))}
                        >
                          {dyn}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="ned-flyout-section">
                    <div className="ned-chip-row">
                      {([1, 2, 3, 4] as const).map((sp) => (
                        <button
                          key={sp}
                          type="button"
                          className={`ned-chip ${hairpinSpan === sp ? 'is-active' : ''}`}
                          onClick={() => onHairpinSpanChange(sp)}
                        >
                          {sp}T
                        </button>
                      ))}
                      <button
                        type="button"
                        className="ned-chip"
                        onClick={() => closeAfter(() => onInsertHairpin('crescendo'))}
                        title={t(lang, 'editor.cresc')}
                      >
                        &lt; cresc.
                      </button>
                      <button
                        type="button"
                        className="ned-chip"
                        onClick={() => closeAfter(() => onInsertHairpin('diminuendo'))}
                        title={t(lang, 'editor.dim')}
                      >
                        &gt; dim.
                      </button>
                      <button
                        type="button"
                        className="ned-chip"
                        onClick={() => closeAfter(onStopHairpin)}
                      >
                        {t(lang, 'editor.wedgeStop')}
                      </button>
                    </div>
                    {hairpins.length > 0 && (
                      <div className="ned-hairpin-list">
                        <span className="ned-flyout-label">{t(lang, 'editor.hairpinsActive')}</span>
                        {hairpins.map((hp) => {
                          const label =
                            hp.startMeasure === hp.endMeasure
                              ? `T.${hp.startMeasure}`
                              : `T.${hp.startMeasure}–${hp.endMeasure}`;
                          return (
                            <div key={`${hp.id}-${hp.startMeasure}-${hp.type}`} className="ned-hairpin-row">
                              <span className="ned-hairpin-row-label">
                                <span>{hp.type === 'crescendo' ? '<' : '>'}</span>
                                <span>{label}</span>
                              </span>
                              <span className="ned-hairpin-row-actions">
                                {onResizeHairpin && (
                                  <>
                                    <button
                                      type="button"
                                      className="ned-chip"
                                      disabled={hp.endMeasure <= hp.startMeasure}
                                      onClick={() => onResizeHairpin(hp.startMeasure, hp.type, -1)}
                                      title="−1 Takt"
                                    >
                                      −
                                    </button>
                                    <button
                                      type="button"
                                      className="ned-chip"
                                      onClick={() => onResizeHairpin(hp.startMeasure, hp.type, 1)}
                                      title="+1 Takt"
                                    >
                                      +
                                    </button>
                                  </>
                                )}
                                {onDeleteHairpin && (
                                  <button
                                    type="button"
                                    className="ned-chip is-danger"
                                    onClick={() => onDeleteHairpin(hp.startMeasure, hp.type)}
                                    title={t(lang, 'editor.selDelete')}
                                  >
                                    ×
                                  </button>
                                )}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <div className="ned-flyout-section">
                    <span className="ned-flyout-label">{t(lang, 'editor.tempoWords')}</span>
                    <div className="ned-chip-row">
                      {TEMPO_WORDS.map((w) => (
                        <button
                          key={w}
                          type="button"
                          className="ned-chip"
                          onClick={() => closeAfter(() => onInsertTempoWords(w))}
                        >
                          {w}
                        </button>
                      ))}
                    </div>
                    <div className="row gap-1">
                      <input
                        type="number"
                        min={30}
                        max={240}
                        value={tempoVal}
                        onChange={(e) => onTempoValChange(parseInt(e.target.value, 10) || 120)}
                        className="compact-tool-select"
                        style={{ width: 64 }}
                      />
                      <button
                        type="button"
                        className="ned-chip is-active"
                        onClick={() => closeAfter(() => onInsertMetronome(tempoVal))}
                      >
                        <Check size={12} /> ♩ = {tempoVal}
                      </button>
                    </div>
                  </div>
                  {(onFlipStem || onToggleBeamBreak || onToggleGraceNote || onToggleOrnament || onInsertOctaveShift || onInsertPedal) && (
                    <div className="ned-flyout-section">
                      <span className="ned-flyout-label">Hälse, Ornamente, 8va &amp; Pedal</span>
                      <div className="ned-chip-row">
                        {onFlipStem && (
                          <button type="button" className="ned-chip" disabled={!hasSelection} onClick={() => closeAfter(onFlipStem)}>
                            ↕ Hals
                          </button>
                        )}
                        {onToggleBeamBreak && (
                          <button type="button" className="ned-chip" disabled={!hasSelection} onClick={() => closeAfter(onToggleBeamBreak)}>
                            ⊓ Balken
                          </button>
                        )}
                        {onToggleGraceNote && (
                          <button type="button" className="ned-chip" disabled={!hasSelection} onClick={() => closeAfter(onToggleGraceNote)}>
                            𝆕 Vorschlag
                          </button>
                        )}
                        {onToggleOrnament && (
                          <>
                            <button type="button" className="ned-chip" disabled={!hasSelection} onClick={() => closeAfter(() => onToggleOrnament('trill-mark'))}>
                              tr
                            </button>
                            <button type="button" className="ned-chip" disabled={!hasSelection} onClick={() => closeAfter(() => onToggleOrnament('mordent'))}>
                              Mord
                            </button>
                            <button type="button" className="ned-chip" disabled={!hasSelection} onClick={() => closeAfter(() => onToggleOrnament('turn'))}>
                              Turn
                            </button>
                            <button type="button" className="ned-chip" disabled={!hasSelection} onClick={() => closeAfter(() => onToggleOrnament('arpeggiate'))}>
                              Arp
                            </button>
                          </>
                        )}
                        {onInsertOctaveShift && (
                          <>
                            <button type="button" className="ned-chip" onClick={() => closeAfter(() => onInsertOctaveShift('8va'))}>
                              8va
                            </button>
                            <button type="button" className="ned-chip" onClick={() => closeAfter(() => onInsertOctaveShift('8vb'))}>
                              8vb
                            </button>
                            <button type="button" className="ned-chip" onClick={() => closeAfter(() => onInsertOctaveShift('stop'))}>
                              8-Ende
                            </button>
                          </>
                        )}
                        {onInsertPedal && (
                          <>
                            <button type="button" className="ned-chip" onClick={() => closeAfter(() => onInsertPedal('start'))}>
                              Ped.
                            </button>
                            <button type="button" className="ned-chip" onClick={() => closeAfter(() => onInsertPedal('stop'))}>
                              *
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}

              {openFlyout === 'lead' && (
                <>
                  <div className="ned-flyout-head">
                    <span>Lead Sheet · T.{targetMeasure}</span>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => setOpenFlyout(null)}
                      aria-label={t(lang, 'editor.close')}
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="ned-flyout-section">
                    <span className="ned-flyout-label">Akkorde &amp; Liedtext</span>
                    <div className="ned-chip-row">
                      {onOpenChordStrip && (
                        <button
                          type="button"
                          className="ned-chip is-active"
                          onClick={() => closeAfter(onOpenChordStrip)}
                        >
                          Cmaj7 Akkord
                        </button>
                      )}
                      {onOpenLyricStrip && (
                        <button
                          type="button"
                          className="ned-chip"
                          onClick={() => closeAfter(onOpenLyricStrip)}
                        >
                          Aa Liedtext
                        </button>
                      )}
                    </div>
                  </div>
                  {onSetRehearsalMark && (
                    <div className="ned-flyout-section">
                      <span className="ned-flyout-label">Form- &amp; Sektions-Marker</span>
                      <div className="ned-chip-row">
                        {['Intro', 'A', 'B', 'C', 'Verse', 'Chorus', 'Bridge', 'Solo', 'Outro', 'Fine', 'D.S. al Coda'].map(
                          (lbl) => (
                            <button
                              key={lbl}
                              type="button"
                              className="ned-chip"
                              onClick={() => closeAfter(() => onSetRehearsalMark(lbl))}
                            >
                              {lbl}
                            </button>
                          )
                        )}
                        <button
                          type="button"
                          className="ned-chip is-danger"
                          onClick={() => closeAfter(() => onSetRehearsalMark(null))}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}

              {openFlyout === 'measure' && (
                <>
                  <div className="ned-flyout-head">
                    <span>
                      {t(lang, 'editor.catMeasure')} · T.{targetMeasure}
                    </span>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => setOpenFlyout(null)}
                      aria-label={t(lang, 'editor.close')}
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="ned-chip-row" style={{ alignItems: 'center' }}>
                    <button
                      type="button"
                      className="ned-chip"
                      onClick={() => onTargetMeasureChange(Math.max(1, targetMeasure - 1))}
                    >
                      <ChevronLeft size={13} />
                    </button>
                    <span className="tiny" style={{ fontWeight: 800, minWidth: 38, textAlign: 'center' }}>
                      T.{targetMeasure}
                    </span>
                    <button
                      type="button"
                      className="ned-chip"
                      onClick={() =>
                        onTargetMeasureChange(Math.min(Math.max(1, totalMeasures), targetMeasure + 1))
                      }
                    >
                      <ChevronRight size={13} />
                    </button>
                    {staffCount >= 2 && (
                      <button
                        type="button"
                        className="ned-chip is-active"
                        onClick={() => onTargetStaffChange(targetStaff === 1 ? 2 : 1)}
                      >
                        {t(lang, 'editor.staff')} {targetStaff}
                      </button>
                    )}
                    <button
                      type="button"
                      className="ned-chip"
                      onClick={() => closeAfter(onAddMeasure)}
                      title={t(lang, 'editor.addMeasure')}
                    >
                      + T.
                    </button>
                    <button
                      type="button"
                      className="ned-chip is-danger"
                      onClick={() => closeAfter(onDeleteMeasure)}
                      title={t(lang, 'editor.deleteMeasure')}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                  {(onCopyMeasure || onPasteMeasure || onDuplicateMeasure) && (
                    <div className="ned-flyout-section">
                      <span className="ned-flyout-label">Takt-Aktionen</span>
                      <div className="ned-chip-row">
                        {onCopyMeasure && (
                          <button type="button" className="ned-chip" onClick={() => closeAfter(onCopyMeasure)}>
                            Kopieren
                          </button>
                        )}
                        {onPasteMeasure && (
                          <button
                            type="button"
                            className="ned-chip"
                            disabled={!hasCopiedMeasure}
                            onClick={() => closeAfter(onPasteMeasure)}
                          >
                            Einfügen
                          </button>
                        )}
                        {onDuplicateMeasure && (
                          <button type="button" className="ned-chip" onClick={() => closeAfter(onDuplicateMeasure)}>
                            Duplizieren
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  <div className="ned-flyout-section">
                    <span className="ned-flyout-label">{t(lang, 'editor.clef')}</span>
                    <div className="ned-chip-row">
                      {(
                        [
                          { label: '𝄞 G2', sign: 'G', line: 2 },
                          { label: '𝄢 F4', sign: 'F', line: 4 },
                          { label: '𝄡 C3', sign: 'C', line: 3 },
                          { label: '𝄡 C4', sign: 'C', line: 4 },
                        ] as const
                      ).map((cl) => (
                        <button
                          key={cl.label}
                          type="button"
                          className="ned-chip"
                          onClick={() => closeAfter(() => onSetClef(cl.sign, cl.line))}
                        >
                          <span className="ned-sym">{cl.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="ned-flyout-section">
                    <span className="ned-flyout-label">{t(lang, 'editor.timeSig')}</span>
                    <div className="ned-chip-row">
                      {TIME_SIGS.map(([b, bt]) => (
                        <button
                          key={`${b}/${bt}`}
                          type="button"
                          className="ned-chip"
                          onClick={() => closeAfter(() => onSetTimeSig(b, bt))}
                        >
                          {b}/{bt}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="ned-flyout-section">
                    <span className="ned-flyout-label">{t(lang, 'editor.keySig')}</span>
                    <div className="ned-chip-row" style={{ alignItems: 'center' }}>
                      <button
                        type="button"
                        className="ned-chip"
                        onClick={() => onKeyFifthsChange(Math.max(-7, keyFifths - 1))}
                      >
                        ♭−
                      </button>
                      <span className="tiny" style={{ minWidth: 42, textAlign: 'center', fontWeight: 700 }}>
                        {keyFifths > 0
                          ? `${keyFifths}♯`
                          : keyFifths < 0
                            ? `${Math.abs(keyFifths)}♭`
                            : 'C / a'}
                      </span>
                      <button
                        type="button"
                        className="ned-chip"
                        onClick={() => onKeyFifthsChange(Math.min(7, keyFifths + 1))}
                      >
                        ♯+
                      </button>
                    </div>
                  </div>
                  <div className="ned-flyout-section">
                    <span className="ned-flyout-label">{t(lang, 'editor.barlines')}</span>
                    <div className="ned-chip-row">
                      {(
                        [
                          { k: 'forward', label: '|:' },
                          { k: 'backward', label: ':|' },
                          { k: 'double', label: '||' },
                          { k: 'final', label: '||𝄂' },
                          { k: 'volta1', label: '1.' },
                          { k: 'volta2', label: '2.' },
                          { k: 'clear', label: '∅' },
                        ] as const
                      ).map((rep) => (
                        <button
                          key={rep.k}
                          type="button"
                          className="ned-chip"
                          onClick={() => closeAfter(() => onSetBarlineRepeat(rep.k))}
                        >
                          {rep.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        className="ned-chip"
                        onClick={() => closeAfter(() => onInsertMarker('segno'))}
                      >
                        𝄋
                      </button>
                      <button
                        type="button"
                        className="ned-chip"
                        onClick={() => closeAfter(() => onInsertMarker('coda'))}
                      >
                        𝄌
                      </button>
                      {['D.C.', 'D.S.', 'Fine'].map((w) => (
                        <button
                          key={w}
                          type="button"
                          className="ned-chip"
                          onClick={() => closeAfter(() => onInsertTempoWords(w))}
                        >
                          {w}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {openFlyout === 'actions' && (
                <>
                  <div className="ned-flyout-head">
                    <span>{t(lang, 'editor.catActions')}</span>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => setOpenFlyout(null)}
                      aria-label={t(lang, 'editor.close')}
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="ned-flyout-section">
                    <div className="ned-chip-row">
                      <button
                        type="button"
                        className="ned-chip"
                        disabled={!canUndo}
                        onClick={() => {
                          onUndo();
                          setOpenFlyout(null);
                        }}
                      >
                        <Undo2 size={13} /> {t(lang, 'editor.undo')}
                      </button>
                      <button
                        type="button"
                        className="ned-chip"
                        disabled={!canRedo}
                        onClick={() => {
                          onRedo();
                          setOpenFlyout(null);
                        }}
                      >
                        <Redo2 size={13} /> {t(lang, 'editor.redo')}
                      </button>
                    </div>
                  </div>
                  <div className="ned-flyout-section">
                    <span className="ned-flyout-label">{t(lang, 'editor.dockPos')}</span>
                    <div className="ned-dock-grid">
                      {DOCK_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`ned-dock-opt ${dock === opt.id ? 'is-active' : ''}`}
                          onClick={() => setAndPersistDock(opt.id)}
                          title={t(lang, `editor.${opt.labelKey}`)}
                        >
                          {renderDockIcon(opt.id, 14)}
                          <span>{t(lang, `editor.${opt.labelKey}`).slice(0, 5)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="ned-chip-row" style={{ justifyContent: 'space-between' }}>
                    <button
                      type="button"
                      className="ned-chip"
                      onClick={() => {
                        setOpenFlyout(null);
                        setCollapsed(true);
                      }}
                    >
                      {t(lang, 'editor.collapse')}
                    </button>
                    <button
                      type="button"
                      className="ned-chip is-danger"
                      onClick={() => {
                        setOpenFlyout(null);
                        onClose();
                      }}
                    >
                      <X size={13} /> {t(lang, 'editor.close')}
                    </button>
                  </div>
                </>
              )}
            </div>
          </>,
          document.body
        )}
    </>
  );
};
