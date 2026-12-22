import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, Check, Copy, Eraser, Trash2, Undo2, X } from 'lucide-react';
import {
  addSlurBetweenNotes,
  batchDeleteNotes,
  batchModifyNotes,
  duplicateNotes,
  getMeasureNoteSlots,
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
  recognizeDirectInk,
  type DirectInkAction,
  type InkStroke,
} from '../utils/directInkRecognizer';
import { t } from '../utils/i18n';
import type { UiLanguage } from '../utils/uiTheme';

export interface ScoreEditorCanvasOverlayProps {
  lang: UiLanguage;
  containerRef: React.RefObject<HTMLDivElement | null>;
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
  onApplyXml: (nextXml: string) => void;
  onUndo: () => void;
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

const DURATION_CYCLE: EditorDuration[] = ['whole', 'half', 'quarter', 'eighth', '16th', '32nd'];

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

const AUTO_RECOGNIZE_DELAY_MS = 650;

export const ScoreEditorCanvasOverlay: React.FC<ScoreEditorCanvasOverlayProps> = ({
  lang,
  containerRef,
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
  onUndo,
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

  // Direct handwriting ink states
  const inkStrokesRef = useRef<InkStroke[]>([]);
  const inkDrawingRef = useRef(false);
  const inkTimerRef = useRef<number | null>(null);
  const [hasInk, setHasInk] = useState(false);
  const [activeInkStaff, setActiveInkStaff] = useState<MeasureStaffGeometry | null>(null);
  const [inkToast, setInkToast] = useState<{ label: string; applied: boolean } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Pointer refs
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

  // Clear stale ghosts/marquee when switching modes
  useEffect(() => {
    setGhost(null);
    setDragActive(false);
    setMarquee(null);
    setPitchDragGhost(null);
    manualDownRef.current = false;
    selectDragRef.current = null;
    if (mode !== 'handwriting') {
      if (inkTimerRef.current !== null) {
        window.clearTimeout(inkTimerRef.current);
        inkTimerRef.current = null;
      }
      inkStrokesRef.current = [];
      setHasInk(false);
      setActiveInkStaff(null);
    }
  }, [mode]);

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

  // ---------- MANUAL MODE POINTER HANDLERS ----------
  const handleManualMove = (e: React.PointerEvent<HTMLDivElement>) => {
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
    activePointerIdRef.current = e.pointerId;
    manualDownRef.current = true;
    lastPreviewMidiRef.current = null;
    setDragActive(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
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
    });
    if (!isRest) {
      onPreviewMidi(pitchToMidi(placement.step, placement.octave, accidental));
    }
    onActiveMeasureChange?.(placement.measureNumber);
    onApplyXml(nextXml);
    if (e.pointerType === 'touch') {
      setGhost(null);
    }
  };

  const handleManualCancel = () => {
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
    setPitchDragGhost(null);
    setMarquee(null);
    activePointerIdRef.current = e.pointerId;
    lastPreviewMidiRef.current = null;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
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
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    const st = selectDragRef.current;
    selectDragRef.current = null;
    activePointerIdRef.current = null;
    lastPreviewMidiRef.current = null;
    setPitchDragGhost(null);
    setMarquee(null);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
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
    setHasInk(false);
    setActiveInkStaff(null);
    const canvas = inkCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

  const commitInkActions = useCallback(
    (actions: DirectInkAction[]) => {
      if (actions.length === 0) {
        showToast(t(lang, 'editor.inkNone'), false);
        clearInk();
        return;
      }

      let nextXml = xml;
      let changed = false;
      const labels: string[] = [];
      let previewMidi: number | null = null;

      for (const act of actions) {
        if (act.label) labels.push(act.label);
        if (act.kind === 'delete') {
          if (act.targets.length > 0) {
            nextXml = batchDeleteNotes(nextXml, act.targets);
            changed = true;
          }
        } else if (act.kind === 'slur') {
          nextXml = addSlurBetweenNotes(nextXml, act.from, act.to);
          changed = true;
        } else if (act.kind === 'insert') {
          const effAlter = act.alter ?? (act.isRest ? null : accidental);
          nextXml = insertNoteSmart(nextXml, act.measureNumber, {
            staff: act.staff,
            step: act.step,
            octave: act.octave,
            alter: effAlter,
            durationType: act.durationType,
            dots: act.dotted ? 1 : 0,
            isRest: act.isRest,
            placementKind: act.placementKind,
            chordTargetNoteIndex: act.chordTargetNoteIndex,
            atNoteIndex: act.atNoteIndex,
          });
          changed = true;
          if (!act.isRest && previewMidi === null) {
            previewMidi = pitchToMidi(act.step, act.octave, effAlter);
          }
          onActiveMeasureChange?.(act.measureNumber);
        } else if (act.kind === 'chord') {
          let chordAnchorIdx: number | undefined = act.chordTargetNoteIndex;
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
              placementKind: useChord ? 'chord' : 'single',
              chordTargetNoteIndex: useChord ? chordAnchorIdx : undefined,
              atNoteIndex: !useChord ? act.atNoteIndex : undefined,
            });
            if (idx === 0 && chordAnchorIdx === undefined && beforeSlots) {
              const afterSlots = getMeasureNoteSlots(nextXml, act.measureNumber);
              const target =
                (act.atNoteIndex !== undefined
                  ? afterSlots.find((s) => s.noteIndex === act.atNoteIndex && !s.isRest && s.staff === act.staff)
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
              if (target) chordAnchorIdx = target.noteIndex;
            }
            changed = true;
            if (previewMidi === null) {
              previewMidi = pitchToMidi(n.step, n.octave, effAlter);
            }
          });
          onActiveMeasureChange?.(act.measureNumber);
        }
      }

      if (changed && nextXml !== xml) {
        if (previewMidi !== null) onPreviewMidi(previewMidi);
        onApplyXml(nextXml);
        showToast(labels.join(' · ') || t(lang, 'editor.inkRecognized'), true);
      } else {
        showToast(t(lang, 'editor.inkNone'), false);
      }
      clearInk();
    },
    [accidental, clearInk, lang, onActiveMeasureChange, onApplyXml, onPreviewMidi, showToast, xml]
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

  const handleInkDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();
    if (inkTimerRef.current !== null) {
      window.clearTimeout(inkTimerRef.current);
      inkTimerRef.current = null;
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const pt = toLocalCoords(e.clientX, e.clientY);
    inkDrawingRef.current = true;
    inkStrokesRef.current.push([{ x: pt.x, y: pt.y, t: Date.now() }]);
    setHasInk(true);

    if (geom) {
      const hitStaff = geom.measures.find(
        (m) =>
          pt.x >= m.x - 12 &&
          pt.x <= m.x + m.width + 12 &&
          pt.y >= m.staffTopY - m.lineSpacing * 3.5 &&
          pt.y <= m.staffBottomY + m.lineSpacing * 3.5
      );
      if (hitStaff) {
        setActiveInkStaff(hitStaff);
        onActiveMeasureChange?.(hitStaff.measureNumber);
      }
    }
    redrawInk();
  };

  const handleInkMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!inkDrawingRef.current) return;
    e.preventDefault();
    const pt = toLocalCoords(e.clientX, e.clientY);
    const cur = inkStrokesRef.current[inkStrokesRef.current.length - 1];
    if (cur) {
      cur.push({ x: pt.x, y: pt.y, t: Date.now() });
    }
    redrawInk();
  };

  const handleInkUp = () => {
    if (!inkDrawingRef.current) return;
    inkDrawingRef.current = false;
    if (inkTimerRef.current !== null) window.clearTimeout(inkTimerRef.current);
    inkTimerRef.current = window.setTimeout(() => {
      runInkRecognition();
    }, AUTO_RECOGNIZE_DELAY_MS);
  };

  // ---------- SELECTION HIGHLIGHTING & CONTEXTUAL PILL ----------
  const selectedHits = useMemo<RenderedNoteHit[]>(() => {
    if (!geom || selectedTargets.length === 0) return [];
    const set = new Set(selectedTargets.map(targetKey));
    return geom.notes.filter((n) => set.has(`${n.measureNumber}:${n.noteIndex}`));
  }, [geom, selectedTargets]);

  const selectionPillStyle = useMemo<React.CSSProperties | null>(() => {
    if (mode !== 'select' || selectedTargets.length === 0 || !overlayRef.current) return null;
    if (selectedHits.length === 0) {
      return { left: '50%', bottom: 'calc(5.2rem + var(--safe-bottom))', transform: 'translateX(-50%)' };
    }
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
    return {
      left: `${Math.round(clampedX)}px`,
      top: `${Math.round(clampedY)}px`,
      transform: 'translateX(-50%)',
    };
  }, [liveScale, mode, selectedHits, selectedTargets.length]);

  const handleBatchStepShift = (delta: number) => {
    if (selectedTargets.length === 0) return;
    onApplyXml(batchModifyNotes(xml, selectedTargets, { stepDelta: delta }));
  };

  const handleBatchAccidental = (alter: EditorAccidental) => {
    if (selectedTargets.length === 0) return;
    onApplyXml(batchModifyNotes(xml, selectedTargets, { alter }));
  };

  const handleBatchCycleDuration = () => {
    if (selectedTargets.length === 0) return;
    const firstTarget = selectedTargets[0];
    const slots = getMeasureNoteSlots(xml, firstTarget.measureNumber);
    const currentSlot = slots.find((s) => s.noteIndex === firstTarget.noteIndex);
    const currentDur = currentSlot?.durationType ?? selectedHits[0]?.durationType ?? duration;
    const curIdx = DURATION_CYCLE.indexOf(currentDur);
    const nextDur = DURATION_CYCLE[(curIdx >= 0 ? curIdx + 1 : 0) % DURATION_CYCLE.length];
    onApplyXml(batchModifyNotes(xml, selectedTargets, { durationType: nextDur }));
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
              ? () => {
                  selectDragRef.current = null;
                  setMarquee(null);
                  setPitchDragGhost(null);
                }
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
            onPointerCancel={handleInkUp}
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
              className="sec-pill-btn"
              onClick={handleBatchCycleDuration}
              title={t(lang, 'editor.selDuration')}
            >
              <span className="ned-sym">{DURATION_GLYPH[duration]}</span>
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

      {/* Floating Ink HUD (Handwriting Mode) */}
      {mode === 'handwriting' &&
        hasInk &&
        createPortal(
          <div className="sec-ink-hud" role="toolbar" aria-label={t(lang, 'editor.modeHandwriting')}>
            <button
              type="button"
              className="sec-pill-btn"
              onClick={clearInk}
              title={t(lang, 'editor.inkClear')}
            >
              <Eraser size={13} /> {t(lang, 'editor.inkClear')}
            </button>
            <button
              type="button"
              className="sec-pill-btn is-accent"
              onClick={runInkRecognition}
              title={t(lang, 'editor.inkRecognize')}
            >
              <Check size={13} /> {t(lang, 'editor.inkRecognize')}
            </button>
          </div>,
          document.body
        )}

      {/* Recognition Result Toast with Instant Undo */}
      {mode === 'handwriting' &&
        inkToast &&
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
