import React, { useCallback, useEffect, useRef, useState } from 'react';
import { OpenSheetMusicDisplay, TransposeCalculator } from 'opensheetmusicdisplay';
import { Soundfont } from 'smplr';
import * as Tone from 'tone';
import {
  Play,
  Pause,
  ZoomIn,
  ZoomOut,
  Download,
  Loader2,
  Gauge,
  RotateCcw,
  Maximize2,
  Minimize2,
  FileText,
  Music,
  Columns2,
  Repeat,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  SlidersHorizontal,
  Layers,
  Eye,
  EyeOff,
  Volume2,
  VolumeX,
  X,
  Star,
  PenTool,
  Highlighter,
  Eraser,
  Wrench,
  Radio,
  Timer,
  TrendingUp,
  FileAudio,
  Undo2,
  Trash2,
} from 'lucide-react';
import { api } from '../api';
import { forscoreStore } from '../browser/forscoreStore';
import {
  editMeasureNoteInXml,
  extractPartFromMusicXml,
  listMeasureNotesFromXml,
  renderPracticeWavBlob,
  type EditableXmlNote,
  type MeasureNoteEditAction,
} from '../browser/scoreTools';
import { usePinchZoom } from '../utils/usePinchZoom';
import type { AnnotationStroke } from '../types';

type InstrumentId =
  | 'acoustic_grand_piano'
  | 'electric_piano_1'
  | 'church_organ'
  | 'accordion'
  | 'choir_aahs'
  | 'voice_oohs'
  | 'acoustic_guitar_nylon'
  | 'electric_guitar_clean'
  | 'acoustic_bass'
  | 'electric_bass_finger'
  | 'violin'
  | 'cello'
  | 'string_ensemble_1'
  | 'flute'
  | 'clarinet'
  | 'alto_sax'
  | 'trumpet';

const INSTRUMENT_GROUPS: { group: string; items: { id: InstrumentId; label: string }[] }[] = [
  {
    group: 'Tasten',
    items: [
      { id: 'acoustic_grand_piano', label: 'Konzertflügel' },
      { id: 'electric_piano_1', label: 'E-Piano' },
      { id: 'church_organ', label: 'Orgel' },
      { id: 'accordion', label: 'Akkordeon' },
    ],
  },
  {
    group: 'Chor & Gesang',
    items: [
      { id: 'choir_aahs', label: 'Chor (Aahs)' },
      { id: 'voice_oohs', label: 'Chor (Oohs)' },
    ],
  },
  {
    group: 'Gitarre & Bass',
    items: [
      { id: 'acoustic_guitar_nylon', label: 'Akustik-Gitarre' },
      { id: 'electric_guitar_clean', label: 'E-Gitarre (Clean)' },
      { id: 'acoustic_bass', label: 'Kontrabass / Akustik-Bass' },
      { id: 'electric_bass_finger', label: 'E-Bass' },
    ],
  },
  {
    group: 'Streicher',
    items: [
      { id: 'violin', label: 'Violine' },
      { id: 'cello', label: 'Cello' },
      { id: 'string_ensemble_1', label: 'Streicher-Ensemble' },
    ],
  },
  {
    group: 'Bläser',
    items: [
      { id: 'flute', label: 'Querflöte' },
      { id: 'clarinet', label: 'Klarinette' },
      { id: 'alto_sax', label: 'Alt-Saxophon' },
      { id: 'trumpet', label: 'Trompete' },
    ],
  },
];

const ZOOM_PRESETS = [0.4, 0.48, 0.56, 0.68, 0.82, 0.95, 1.1, 1.35];

type DisplayMode = 'score' | 'scan' | 'split';

interface StepNote {
  midi: number;
  durationBeats: number;
  velocity: number;
  staffKey: number;
}

interface StaffTrackInfo {
  staffKey: number;
  instrumentIdx: number;
  staffIdx: number;
  label: string;
  visible: boolean;
  muted: boolean;
}

interface PlaybackStep {
  index: number;
  beat: number;
  measureNumber: number; // 1-based measure number
  notes: StepNote[];
}

export interface OriginalPageAsset {
  id: string;
  url: string;
  filename: string;
}

export interface SetlistNavProps {
  name: string;
  index: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  onExit: () => void;
}

interface ScorePreviewProps {
  projectId?: string;
  title: string;
  musicXmlUrl: string | null;
  midiUrl: string | null;
  originalPages: OriginalPageAsset[];
  cacheKey: string;
  canSwitchProject?: boolean;
  onOpenProjectPicker?: () => void;
  onOpenDetails?: () => void;
  onSaveMusicXml?: (xmlText: string) => Promise<void>;
  onEditOriginalPage?: (pageId: string) => void;
  setlistNav?: SetlistNavProps | null;
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, '0')}`;
}

/**
 * Keep valid classical repeats (including opening backward :| without forward |:, like Für Elise!),
 * while removing only genuinely broken/dangling forward repeats and fixed system breaks.
 */
function sanitizeScoreXml(xmlText: string): string {
  try {
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    let modified = false;
    const parts = Array.from(doc.getElementsByTagName('part'));
    for (const part of parts) {
      const repeats = Array.from(part.getElementsByTagName('repeat'));
      const fwd = repeats.filter((r) => r.getAttribute('direction') === 'forward').length;
      const bwd = repeats.filter((r) => r.getAttribute('direction') === 'backward').length;
      // Only strip repeats if there are forward repeats with NO matching backward repeats
      if (fwd > bwd && bwd === 0) {
        repeats.forEach((r) => r.parentNode?.removeChild(r));
        modified = true;
      }
      // Keep valid volta endings; fix any duplicate consecutive "1" endings (e.g. from older scans)
      // and auto-close any unclosed <ending type="start"/> so OSMD handles 1./2. endings cleanly!
      const measures = Array.from(part.getElementsByTagName('measure'));
      let prevVoltaMeasureIdx = -10;
      let prevVoltaNum = 0;
      for (let mIdx = 0; mIdx < measures.length; mIdx++) {
        const m = measures[mIdx];
        const endings = Array.from(m.getElementsByTagName('ending'));
        const startEl = endings.find((e) => e.getAttribute('type') === 'start');
        if (startEl) {
          let num = parseInt(startEl.getAttribute('number') || '1', 10) || 1;
          if (mIdx === prevVoltaMeasureIdx + 1 && num <= prevVoltaNum) {
            num = prevVoltaNum + 1;
            endings.forEach((el) => el.setAttribute('number', String(num)));
            modified = true;
          }
          const hasClose = endings.some((e) => {
            const t = e.getAttribute('type');
            return t === 'stop' || t === 'discontinue';
          });
          if (!hasClose) {
            let rightBar = Array.from(m.getElementsByTagName('barline')).find(
              (b) => b.getAttribute('location') === 'right'
            );
            if (!rightBar) {
              rightBar = doc.createElement('barline');
              rightBar.setAttribute('location', 'right');
              m.appendChild(rightBar);
            }
            const closeEl = doc.createElement('ending');
            closeEl.setAttribute('number', String(num));
            closeEl.setAttribute('type', 'discontinue');
            rightBar.appendChild(closeEl);
            modified = true;
          }
          prevVoltaMeasureIdx = mIdx;
          prevVoltaNum = num;
        }
      }
    }
    // Strip fixed <print new-system="yes"/> so OSMD wraps measures cleanly on narrow mobile screens
    const prints = Array.from(doc.getElementsByTagName('print'));
    for (const pr of prints) {
      if (pr.hasAttribute('new-system') || pr.hasAttribute('new-page')) {
        pr.removeAttribute('new-system');
        pr.removeAttribute('new-page');
        modified = true;
      }
    }
    return modified ? new XMLSerializer().serializeToString(doc) : xmlText;
  } catch {
    return xmlText;
  }
}

function computeSmartZoom(width: number): number {
  if (width < 460) return 0.45;
  if (width < 640) return 0.58;
  if (width < 880) return 0.78;
  if (width < 1120) return 0.92;
  return 1.04;
}

export const ScorePreview: React.FC<ScorePreviewProps> = ({
  projectId,
  title,
  musicXmlUrl,
  midiUrl,
  originalPages,
  cacheKey,
  canSwitchProject = false,
  onOpenProjectPicker,
  onOpenDetails,
  onSaveMusicXml,
  onEditOriginalPage,
  setlistNav = null,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scoreScrollRef = useRef<HTMLDivElement | null>(null);
  const scanScrollRef = useRef<HTMLDivElement | null>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const stepsRef = useRef<PlaybackStep[]>([]);
  const totalBeatsRef = useRef<number>(0);
  const rawXmlRef = useRef<string | null>(null);
  const beatsPerMeasureRef = useRef<number>(4);

  // Audio engines
  const audioCtxRef = useRef<AudioContext | null>(null);
  const soundfontRef = useRef<Soundfont | null>(null);
  const loadedInstRef = useRef<InstrumentId | null>(null);
  const fallbackSynthRef = useRef<Tone.PolySynth | null>(null);
  const tunerOscRef = useRef<OscillatorNode | null>(null);
  const tunerGainRef = useRef<GainNode | null>(null);

  // Playback scheduler refs
  const playingRef = useRef(false);
  const stepIndexRef = useRef(0);
  const cursorStepRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const countInTimerRef = useRef<number | null>(null);
  const nextDueAtRef = useRef<number | null>(null);
  const lastMetronomeBeatRef = useRef<number>(-1);
  const bpmRef = useRef(100);
  const loopStartRef = useRef<number | null>(null);
  const loopEndRef = useRef<number | null>(null);
  const loopEnabledRef = useRef(false);
  const metronomeOnRef = useRef(false);
  const tempoRampOnRef = useRef(false);
  const emphasizedStaffKeyRef = useRef<number | null>(null);

  const hasOriginal = originalPages.length > 0;
  const [displayMode, setDisplayMode] = useState<DisplayMode>(musicXmlUrl ? 'score' : 'scan');
  const [scanPageIdx, setScanPageIdx] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showAudioSettings, setShowAudioSettings] = useState(false);
  const [showVoiceMixer, setShowVoiceMixer] = useState(false);
  const [showNoteFix, setShowNoteFix] = useState(false);
  const [staffTracks, setStaffTracks] = useState<StaffTrackInfo[]>([]);
  const audibleStaffKeysRef = useRef<Set<number>>(new Set());
  const [zoomMode, setZoomMode] = useState<'auto' | 'manual'>('auto');
  const [zoom, setZoom] = useState(() => computeSmartZoom(window.innerWidth));
  const [scanZoom, setScanZoom] = useState(1.0);
  const [liveScoreScale, setLiveScoreScale] = useState(1);

  // Transposition & Rehearsal studio states
  const [transposeSemitones, setTransposeSemitones] = useState(0);
  const [emphasizedStaffKey, setEmphasizedStaffKey] = useState<number | null>(null);
  const [metronomeOn, setMetronomeOn] = useState(false);
  const [countInOn, setCountInOn] = useState(false);
  const [countInBeat, setCountInBeat] = useState<number | null>(null);
  const [tempoRampOn, setTempoRampOn] = useState(false);
  const [tunerActive, setTunerActive] = useState(false);
  const [tunerHz, setTunerHz] = useState<440 | 442 | 443>(442);
  const [exportingWav, setExportingWav] = useState(false);

  // Measure Jump
  const [showMeasureJump, setShowMeasureJump] = useState(false);
  const [measureJumpInput, setMeasureJumpInput] = useState('1');

  // Stift-Annotationen (normalized 0..1000)
  const [drawTool, setDrawTool] = useState<'off' | 'red' | 'blue' | 'highlight' | 'eraser'>('off');

  usePinchZoom({
    ref: scoreScrollRef,
    zoom,
    min: 0.4,
    max: 1.8,
    enabled: displayMode !== 'scan' && drawTool === 'off',
    commitOnEnd: true,
    onLiveScale: setLiveScoreScale,
    onZoomChange: (nextZ) => {
      setZoomMode('manual');
      setZoom(nextZ);
    },
    rebindKey: `${displayMode}-${!!musicXmlUrl}`,
  });

  usePinchZoom({
    ref: scanScrollRef,
    zoom: scanZoom,
    min: 0.6,
    max: 3.0,
    enabled: (displayMode === 'scan' || displayMode === 'split') && drawTool === 'off',
    commitOnEnd: false,
    onZoomChange: setScanZoom,
    rebindKey: `${displayMode}-${hasOriginal}-${scanPageIdx}`,
  });
  const [annotations, setAnnotations] = useState<AnnotationStroke[]>(() =>
    projectId ? forscoreStore.getAnnotations(projectId) : []
  );
  const [activeStroke, setActiveStroke] = useState<AnnotationStroke | null>(null);
  const drawingPointerIdRef = useRef<number | null>(null);

  // 1-Click OMR Measure Note Correction
  const [fixMeasure, setFixMeasure] = useState(1);
  const [fixNotes, setFixNotes] = useState<EditableXmlNote[]>([]);
  const [selectedNoteIdx, setSelectedNoteIdx] = useState<number | null>(null);
  const [savingFix, setSavingFix] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [audioLoading, setAudioLoading] = useState(false);
  const [bpm, setBpm] = useState(100);
  const [instrument, setInstrument] = useState<InstrumentId>('acoustic_grand_piano');
  const [currentStepIdx, setCurrentStepIdx] = useState(0);
  const [currentBeat, setCurrentBeat] = useState(0);
  const [currentMeasure, setCurrentMeasure] = useState(1);
  const [totalMeasures, setTotalMeasures] = useState(0);
  const [totalBeats, setTotalBeats] = useState(0);
  const [stepCount, setStepCount] = useState(0);

  // A-B Practice Loop state (step indices)
  const [loopStartIdx, setLoopStartIdx] = useState<number | null>(null);
  const [loopEndIdx, setLoopEndIdx] = useState<number | null>(null);
  const [loopEnabled, setLoopEnabled] = useState(false);

  useEffect(() => {
    bpmRef.current = bpm;
  }, [bpm]);

  useEffect(() => {
    metronomeOnRef.current = metronomeOn;
  }, [metronomeOn]);

  useEffect(() => {
    tempoRampOnRef.current = tempoRampOn;
  }, [tempoRampOn]);

  useEffect(() => {
    emphasizedStaffKeyRef.current = emphasizedStaffKey;
  }, [emphasizedStaffKey]);

  useEffect(() => {
    setTransposeSemitones(0);
    setEmphasizedStaffKey(null);
    setShowNoteFix(false);
    setSelectedNoteIdx(null);
    setDrawTool('off');
    setActiveStroke(null);
    setAnnotations(projectId ? forscoreStore.getAnnotations(projectId) : []);
  }, [projectId]);

  useEffect(() => {
    const audible = new Set<number>();
    for (const tr of staffTracks) {
      if (tr.visible && !tr.muted) {
        audible.add(tr.staffKey);
      }
    }
    audibleStaffKeysRef.current = audible;
  }, [staffTracks]);

  useEffect(() => {
    loopStartRef.current = loopStartIdx;
    loopEndRef.current = loopEndIdx;
    loopEnabledRef.current = loopEnabled;
  }, [loopStartIdx, loopEndIdx, loopEnabled]);

  useEffect(() => {
    if (scanPageIdx >= originalPages.length) {
      setScanPageIdx(0);
    }
  }, [originalPages.length, scanPageIdx]);

  useEffect(() => {
    if (!musicXmlUrl && hasOriginal) {
      setDisplayMode('scan');
    } else if (musicXmlUrl && !hasOriginal) {
      setDisplayMode('score');
    }
  }, [musicXmlUrl, hasOriginal]);

  // Smart responsive auto-zoom on resize / mobile rotation
  useEffect(() => {
    if (zoomMode !== 'auto') return;
    const updateAutoZoom = () => {
      const w = stageRef.current?.clientWidth || window.innerWidth;
      const effectiveW = displayMode === 'split' && w > 760 ? w * 0.56 : w;
      setZoom(computeSmartZoom(effectiveW));
    };
    updateAutoZoom();
    window.addEventListener('resize', updateAutoZoom);
    return () => window.removeEventListener('resize', updateAutoZoom);
  }, [zoomMode, displayMode, isFullscreen]);

  // Sync browser native fullscreen exit
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement && isFullscreen) {
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [isFullscreen]);

  const toggleFullscreen = async () => {
    const next = !isFullscreen;
    setIsFullscreen(next);
    try {
      if (next && stageRef.current?.requestFullscreen) {
        await stageRef.current.requestFullscreen();
        const orient = screen.orientation as unknown as { lock?: (m: string) => Promise<void> };
        await orient?.lock?.('landscape').catch(() => {});
      } else if (!next && document.fullscreenElement) {
        await document.exitFullscreen();
        const orient = screen.orientation as unknown as { unlock?: () => void };
        orient?.unlock?.();
      }
    } catch {
      // CSS fixed fullscreen handles Android WebView / iOS seamlessly
    }
  };

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (countInTimerRef.current !== null) {
      window.clearTimeout(countInTimerRef.current);
      countInTimerRef.current = null;
    }
    setCountInBeat(null);
    nextDueAtRef.current = null;
  };

  const getOrCreateAudioCtx = (): AudioContext => {
    if (!audioCtxRef.current) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtxRef.current = new AudioCtx();
    }
    if (audioCtxRef.current.state === 'suspended') {
      void audioCtxRef.current.resume();
    }
    return audioCtxRef.current;
  };

  const playMetronomeClick = useCallback((accent: boolean) => {
    try {
      const ctx = getOrCreateAudioCtx();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(accent ? 1320 : 880, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(accent ? 0.24 : 0.14, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.042);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.048);
    } catch {
      // ignore audio context error
    }
  }, []);

  const stopTuner = useCallback(() => {
    try {
      tunerOscRef.current?.stop();
      tunerOscRef.current?.disconnect();
    } catch {
      // ignore
    }
    try {
      tunerGainRef.current?.disconnect();
    } catch {
      // ignore
    }
    tunerOscRef.current = null;
    tunerGainRef.current = null;
    setTunerActive(false);
  }, []);

  const toggleTuner = (hzOverride?: 440 | 442 | 443) => {
    const nextHz = hzOverride ?? tunerHz;
    if (hzOverride) setTunerHz(hzOverride);
    if (tunerActive && !hzOverride) {
      stopTuner();
      return;
    }
    if (tunerActive && tunerOscRef.current && hzOverride) {
      tunerOscRef.current.frequency.setTargetAtTime(hzOverride, getOrCreateAudioCtx().currentTime, 0.01);
      return;
    }
    try {
      stopTuner();
      const ctx = getOrCreateAudioCtx();
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(nextHz, ctx.currentTime);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1400, ctx.currentTime);
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.linearRampToValueAtTime(0.14, ctx.currentTime + 0.05);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      tunerOscRef.current = osc;
      tunerGainRef.current = gain;
      setTunerActive(true);
    } catch {
      stopTuner();
    }
  };

  const stopAllSound = () => {
    try {
      soundfontRef.current?.stop();
    } catch {
      // ignore
    }
    try {
      fallbackSynthRef.current?.releaseAll();
    } catch {
      // ignore
    }
  };

  /** Moves the OSMD visual cursor cleanly to exact step index `targetIdx`. */
  const moveOsmdCursorToStep = useCallback((targetIdx: number) => {
    const osmd = osmdRef.current;
    const cursor = osmd?.cursor;
    if (!cursor) return;
    try {
      cursor.reset();
      for (let i = 0; i < targetIdx && !cursor.Iterator.EndReached; i++) {
        cursor.next();
      }
      cursor.show();
      cursorStepRef.current = targetIdx;
    } catch {
      // ignore
    }
  }, []);

  const stopPlayback = useCallback(
    (resetCursor = true) => {
      clearTimer();
      lastMetronomeBeatRef.current = -1;
      playingRef.current = false;
      setIsPlaying(false);
      setIsPaused(false);
      stopAllSound();
      if (resetCursor) {
        const startIdx =
          loopEnabledRef.current && loopStartRef.current !== null ? loopStartRef.current : 0;
        stepIndexRef.current = startIdx;
        setCurrentStepIdx(startIdx);
        const step = stepsRef.current[startIdx];
        setCurrentBeat(step?.beat ?? 0);
        setCurrentMeasure(step?.measureNumber ?? 1);
        moveOsmdCursorToStep(startIdx);
      }
    },
    [moveOsmdCursorToStep]
  );

  useEffect(() => {
    return () => {
      stopPlayback(false);
      stopTuner();
      fallbackSynthRef.current?.dispose();
      audioCtxRef.current?.close().catch(() => {});
    };
  }, [stopPlayback, stopTuner]);

  /** Extract playback steps from OSMD, properly supporting musical repeats! */
  const extractStepsFromOsmd = (osmd: OpenSheetMusicDisplay) => {
    const steps: PlaybackStep[] = [];
    const cursor = osmd.cursor;
    if (!cursor) return { steps, maxBeats: 0, maxMeasure: 0 };

    cursor.reset();
    let cumBeat = 0;
    let prevRawBeat: number | null = null;
    let prevMeasureNumber: number | null = null;
    let lastAdvance = 0.5;
    let maxBeats = 0;
    let maxMeasure = 1;
    let guard = 0;

    while (!cursor.Iterator.EndReached && guard < 12000) {
      guard++;
      const rawBeat = cursor.Iterator.currentTimeStamp.RealValue * 4;
      const measureNumber = (cursor.Iterator.CurrentMeasureIndex ?? 0) + 1;
      if (measureNumber > maxMeasure) maxMeasure = measureNumber;

      if (prevRawBeat !== null) {
        const diff = rawBeat - prevRawBeat;
        const skippedMeasures =
          prevMeasureNumber !== null && measureNumber > prevMeasureNumber + 1;
        if (diff > 0.0001 && !skippedMeasures) {
          cumBeat += diff;
          lastAdvance = diff;
        } else {
          // Valid repeat jumped cursor backwards OR volta 2. jumped forward over ending 1. —
          // advance timeline by previous step's musical duration (no silent gap)!
          cumBeat += Math.max(0.125, lastAdvance);
        }
      }
      prevRawBeat = rawBeat;
      prevMeasureNumber = measureNumber;

      const notesUnder = cursor.NotesUnderCursor();
      const stepNotes: StepNote[] = [];

      for (const n of notesUnder) {
        if (n.isRest()) continue;
        if (n.NoteTie && n.NoteTie.StartNote !== n) continue;

        const midi = n.halfTone + 12;
        if (midi < 21 || midi > 108) continue;

        let durBeats = n.Length.RealValue * 4;
        if (n.NoteTie && n.NoteTie.Notes?.length > 1) {
          durBeats = n.NoteTie.Notes.reduce((acc, tn) => acc + tn.Length.RealValue * 4, 0);
        }
        durBeats = Math.max(0.15, durBeats);
        if (cumBeat + durBeats > maxBeats) {
          maxBeats = cumBeat + durBeats;
        }
        stepNotes.push({
          midi,
          durationBeats: durBeats,
          velocity: 90,
          staffKey: n.ParentStaff?.idInMusicSheet ?? 0,
        });
      }

      if (cumBeat > maxBeats) maxBeats = cumBeat + 0.5;

      steps.push({
        index: steps.length,
        beat: cumBeat,
        measureNumber,
        notes: stepNotes,
      });
      cursor.next();
    }

    cursor.reset();
    cursor.show();
    cursorStepRef.current = 0;
    return { steps, maxBeats, maxMeasure };
  };

  useEffect(() => {
    stopPlayback(false);
    stepsRef.current = [];
    totalBeatsRef.current = 0;
    setTotalBeats(0);
    setStepCount(0);
    setTotalMeasures(0);
    setCurrentStepIdx(0);
    setCurrentBeat(0);
    setCurrentMeasure(1);
    setLoopStartIdx(null);
    setLoopEndIdx(null);
    setLoopEnabled(false);
    setStaffTracks([]);
    setShowVoiceMixer(false);

    if (!musicXmlUrl || displayMode === 'scan' || !containerRef.current) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    const renderScore = async () => {
      try {
        const fetchUrl = musicXmlUrl.startsWith('blob:')
          ? musicXmlUrl
          : `${musicXmlUrl}?v=${encodeURIComponent(cacheKey)}`;
        const rawXml = await api.fetchText(fetchUrl);
        const xmlText = sanitizeScoreXml(rawXml);
        rawXmlRef.current = xmlText;
        const beatsMatch = xmlText.match(/<beats>\s*(\d+)\s*<\/beats>/i);
        beatsPerMeasureRef.current = beatsMatch
          ? Math.max(1, Math.min(12, parseInt(beatsMatch[1], 10) || 4))
          : 4;
        if (cancelled || !containerRef.current) return;

        const containerW = containerRef.current.clientWidth || window.innerWidth;
        const isNarrowMobile = containerW < 560;

        containerRef.current.innerHTML = '';
        const osmd = new OpenSheetMusicDisplay(containerRef.current, {
          autoResize: true,
          drawTitle: true,
          drawSubtitle: true,
          drawComposer: true,
          drawPartNames: !isNarrowMobile,
          drawMeasureNumbers: true,
          drawMeasureNumbersOnlyAtSystemStart: true,
          followCursor: true,
          cursorsOptions: [
            {
              type: 0,
              color: '#0284c7',
              alpha: 0.42,
              follow: true,
            },
          ],
          backend: 'svg',
        });

        osmd.EngravingRules.DefaultFontFamily = 'Georgia, "Times New Roman", serif';
        if (isNarrowMobile) {
          osmd.EngravingRules.CompactMode = true;
          osmd.EngravingRules.PageTopMargin = 1.6;
          osmd.EngravingRules.PageLeftMargin = 0.6;
          osmd.EngravingRules.PageRightMargin = 0.6;
          osmd.EngravingRules.StaffDistance = 6.2;
          osmd.EngravingRules.BetweenStaffDistance = 5.0;
          osmd.EngravingRules.MinSkyBottomDistBetweenSystems = 3.2;
          osmd.EngravingRules.VoiceSpacingMultiplierVexflow = 0.74;
          osmd.EngravingRules.VoiceSpacingAddendVexflow = 1.8;
        } else {
          osmd.EngravingRules.PageTopMargin = 3.0;
          osmd.EngravingRules.PageLeftMargin = 2.2;
          osmd.EngravingRules.PageRightMargin = 2.2;
          osmd.EngravingRules.StaffDistance = 7.0;
          osmd.EngravingRules.BetweenStaffDistance = 6.0;
          osmd.EngravingRules.MinSkyBottomDistBetweenSystems = 4.2;
        }

        osmdRef.current = osmd;
        await osmd.load(xmlText);
        if (cancelled || !containerRef.current) return;
        if (containerRef.current.clientWidth === 0) {
          await new Promise((r) => requestAnimationFrame(r));
        }
        if (cancelled || !containerRef.current || containerRef.current.clientWidth === 0) return;
        if (transposeSemitones !== 0 && osmd.Sheet) {
          osmd.TransposeCalculator = new TransposeCalculator();
          osmd.Sheet.Transpose = transposeSemitones;
          osmd.updateGraphic();
        }
        osmd.zoom = zoom;
        osmd.render();

        // Auto-apply tempo from MusicXML `<sound tempo="..."/>`, `<per-minute>`, or OSMD sheet tempo
        const xmlTempoMatch =
          xmlText.match(/<sound[^>]*\btempo="(\d+(?:\.\d+)?)"/i) ||
          xmlText.match(/<per-minute>\s*(\d+(?:\.\d+)?)\s*<\/per-minute>/i);
        const xmlBpm = xmlTempoMatch ? Math.round(parseFloat(xmlTempoMatch[1])) : null;
        const scoreBpm = xmlBpm ?? osmd.Sheet?.DefaultStartTempoInBpm;
        if (scoreBpm && scoreBpm >= 40 && scoreBpm <= 220) {
          setBpm(Math.round(scoreBpm));
        }

        // Discover individual staves / voices for one-hand piano & choir practice (hide / mute / solo)
        const instruments = osmd.Sheet?.Instruments ?? [];
        const discoveredTracks: StaffTrackInfo[] = [];
        instruments.forEach((inst, instIdx) => {
          const rawName = (inst.Name || '').trim();
          const cleanName =
            rawName && rawName.toLowerCase() !== 'part 1'
              ? rawName
              : instruments.length === 1 && inst.Staves.length === 2
                ? 'Klavier'
                : `Stimme ${instIdx + 1}`;
          inst.Staves.forEach((st, stIdx) => {
            let label = cleanName;
            if (inst.Staves.length === 2) {
              if (instruments.length === 1) {
                label = stIdx === 0 ? 'Rechte Hand' : 'Linke Hand';
              } else {
                label = `${cleanName} (${stIdx === 0 ? 'RH' : 'LH'})`;
              }
            } else if (inst.Staves.length > 2) {
              label = `${cleanName} ${stIdx + 1}`;
            }
            discoveredTracks.push({
              staffKey: st.idInMusicSheet,
              instrumentIdx: instIdx,
              staffIdx: stIdx,
              label,
              visible: st.Visible !== false,
              muted: false,
            });
          });
        });
        setStaffTracks(discoveredTracks);
        audibleStaffKeysRef.current = new Set(discoveredTracks.map((t) => t.staffKey));

        const { steps, maxBeats, maxMeasure } = extractStepsFromOsmd(osmd);
        stepsRef.current = steps;
        totalBeatsRef.current = maxBeats;
        setTotalBeats(maxBeats);
        setStepCount(steps.length);
        setTotalMeasures(maxMeasure);
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? `Notenvorschau konnte nicht gerendert werden: ${err.message}`
              : 'Notenvorschau konnte nicht gerendert werden.'
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    renderScore();
    return () => {
      cancelled = true;
    };
  }, [musicXmlUrl, cacheKey, displayMode]);

  useEffect(() => {
    if (osmdRef.current && musicXmlUrl && displayMode !== 'scan' && !loading && !error) {
      try {
        const curIdx = stepIndexRef.current;
        const wasPlaying = playingRef.current;
        if (wasPlaying) stopPlayback(false);
        osmdRef.current.zoom = zoom;
        osmdRef.current.render();
        moveOsmdCursorToStep(curIdx);
      } catch {
        // ignore
      }
    }
  }, [zoom]);

  const ensureInstrumentLoaded = async (instId: InstrumentId) => {
    if (!audioCtxRef.current) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtxRef.current = new AudioCtx();
    }
    if (audioCtxRef.current.state === 'suspended') {
      await audioCtxRef.current.resume();
    }

    if (loadedInstRef.current === instId && soundfontRef.current) {
      return;
    }

    setAudioLoading(true);
    try {
      stopAllSound();
      const sf = new Soundfont(audioCtxRef.current, {
        instrument: instId,
        kit: 'FluidR3_GM',
      });
      await sf.load;
      soundfontRef.current = sf;
      loadedInstRef.current = instId;
    } catch {
      soundfontRef.current = null;
      loadedInstRef.current = null;
      await Tone.start();
      if (!fallbackSynthRef.current) {
        fallbackSynthRef.current = new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: 'triangle8' },
          envelope: { attack: 0.01, decay: 0.35, sustain: 0.25, release: 0.8 },
        }).toDestination();
        fallbackSynthRef.current.volume.value = -8;
      }
    } finally {
      setAudioLoading(false);
    }
  };

  const triggerStepNotes = (notes: StepNote[]) => {
    const audible = audibleStaffKeysRef.current;
    const activeNotes =
      audible.size > 0 || staffTracks.length > 0
        ? notes.filter((n) => audible.has(n.staffKey))
        : notes;
    if (activeNotes.length === 0) return;

    const emphKey = emphasizedStaffKeyRef.current;
    const secPerBeat = 60 / bpmRef.current;
    const sf = soundfontRef.current;

    if (sf && audioCtxRef.current) {
      const now = audioCtxRef.current.currentTime;
      for (const n of activeNotes) {
        const vel =
          emphKey === null ? n.velocity : n.staffKey === emphKey ? 115 : 34;
        sf.start({
          note: n.midi,
          velocity: vel,
          time: now,
          duration: Math.max(0.08, n.durationBeats * secPerBeat),
        });
      }
    } else if (fallbackSynthRef.current) {
      for (const n of activeNotes) {
        const freq = Tone.Frequency(n.midi, 'midi').toFrequency();
        const vel =
          emphKey === null ? 0.75 : n.staffKey === emphKey ? 0.95 : 0.25;
        fallbackSynthRef.current.triggerAttackRelease(
          freq,
          Math.max(0.08, n.durationBeats * secPerBeat),
          undefined,
          vel
        );
      }
    }
  };

  /** Transpose score visually and acoustically in real time via OSMD TransposeCalculator. */
  const applyTranspose = (nextSemis: number) => {
    const clamped = Math.max(-12, Math.min(12, Math.round(nextSemis)));
    setTransposeSemitones(clamped);
    const osmd = osmdRef.current;
    if (!osmd?.Sheet) return;
    const wasPlaying = playingRef.current;
    const anchorMeasure = stepsRef.current[stepIndexRef.current]?.measureNumber ?? currentMeasure;
    if (wasPlaying) stopPlayback(false);

    try {
      osmd.TransposeCalculator = new TransposeCalculator();
      osmd.Sheet.Transpose = clamped;
      osmd.updateGraphic();
      osmd.render();

      const { steps, maxBeats, maxMeasure } = extractStepsFromOsmd(osmd);
      stepsRef.current = steps;
      totalBeatsRef.current = maxBeats;
      setTotalBeats(maxBeats);
      setStepCount(steps.length);
      setTotalMeasures(maxMeasure);
      setLoopStartIdx(null);
      setLoopEndIdx(null);
      setLoopEnabled(false);

      const resumeIdx = Math.max(
        0,
        steps.findIndex((s) => s.measureNumber >= anchorMeasure)
      );
      stepIndexRef.current = resumeIdx;
      setCurrentStepIdx(resumeIdx);
      setCurrentBeat(steps[resumeIdx]?.beat ?? 0);
      setCurrentMeasure(steps[resumeIdx]?.measureNumber ?? 1);
      moveOsmdCursorToStep(resumeIdx);
    } catch {
      // ignore
    }
  };

  const triggerBlobDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadPartXml = (tr: StaffTrackInfo) => {
    if (!rawXmlRef.current) return;
    const partXml = extractPartFromMusicXml(
      rawXmlRef.current,
      tr.instrumentIdx,
      tr.staffIdx,
      transposeSemitones
    );
    const blob = new Blob([partXml], { type: 'application/vnd.recordare.musicxml+xml' });
    const safeLabel = tr.label.replace(/[^\w\däöüÄÖÜß-]+/g, '_');
    triggerBlobDownload(blob, `${title}_${safeLabel}.musicxml`);
  };

  const handleExportPracticeWav = async () => {
    if (stepsRef.current.length === 0 || exportingWav) return;
    setExportingWav(true);
    setError(null);
    try {
      const gains = new Map<number, number>();
      for (const tr of staffTracks) {
        if (!tr.visible || tr.muted) {
          gains.set(tr.staffKey, 0);
        } else if (emphasizedStaffKey !== null) {
          gains.set(tr.staffKey, tr.staffKey === emphasizedStaffKey ? 1.0 : 0.34);
        } else {
          gains.set(tr.staffKey, 1.0);
        }
      }
      const wavBlob = await renderPracticeWavBlob(stepsRef.current, bpm, gains, {
        metronome: metronomeOn,
        beatsPerMeasure: beatsPerMeasureRef.current,
      });
      const emphName =
        emphasizedStaffKey !== null
          ? staffTracks.find((t) => t.staffKey === emphasizedStaffKey)?.label.replace(/[^\w\däöüÄÖÜß-]+/g, '_')
          : null;
      triggerBlobDownload(wavBlob, `${title}${emphName ? `_${emphName}` : ''}_UebeAudio.wav`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Übe-Audio konnte nicht exportiert werden.');
    } finally {
      setExportingWav(false);
    }
  };

  const handleEmphasizeTrack = (staffKey: number) => {
    const next = emphasizedStaffKey === staffKey ? null : staffKey;
    setEmphasizedStaffKey(next);
    if (next !== null) {
      // Ensure accompaniment tracks are audible when emphasizing one solo part
      const anyHidden = staffTracks.some((t) => !t.visible);
      const unmuted = staffTracks.map((t) => ({ ...t, visible: true, muted: false }));
      setStaffTracks(unmuted);
      if (anyHidden) applyStaffVisibilityToOsmd(unmuted);
    }
  };

  /** Apply visual staff visibility changes directly to OSMD and re-sync the playback cursor. */
  const applyStaffVisibilityToOsmd = (nextTracks: StaffTrackInfo[]) => {
    const osmd = osmdRef.current;
    if (!osmd?.Sheet?.Instruments) return;
    const wasPlaying = playingRef.current;
    const anchorMeasure = stepsRef.current[stepIndexRef.current]?.measureNumber ?? currentMeasure;
    if (wasPlaying) {
      stopPlayback(false);
    }

    const visByKey = new Map<number, boolean>(nextTracks.map((t) => [t.staffKey, t.visible]));
    for (const inst of osmd.Sheet.Instruments) {
      let anyVisible = false;
      for (const st of inst.Staves) {
        const v = visByKey.get(st.idInMusicSheet) ?? true;
        st.Visible = v;
        if (v) anyVisible = true;
      }
      inst.Visible = anyVisible;
    }

    try {
      osmd.render();
      const { steps, maxBeats, maxMeasure } = extractStepsFromOsmd(osmd);
      stepsRef.current = steps;
      totalBeatsRef.current = maxBeats;
      setTotalBeats(maxBeats);
      setStepCount(steps.length);
      setTotalMeasures(maxMeasure);
      setLoopStartIdx(null);
      setLoopEndIdx(null);
      setLoopEnabled(false);

      const resumeIdx = Math.max(
        0,
        steps.findIndex((s) => s.measureNumber >= anchorMeasure)
      );
      stepIndexRef.current = resumeIdx;
      setCurrentStepIdx(resumeIdx);
      setCurrentBeat(steps[resumeIdx]?.beat ?? 0);
      setCurrentMeasure(steps[resumeIdx]?.measureNumber ?? 1);
      moveOsmdCursorToStep(resumeIdx);
    } catch {
      // ignore transient render error
    }
  };

  const handleToggleTrackVisible = (staffKey: number) => {
    const visibleCount = staffTracks.filter((t) => t.visible).length;
    const target = staffTracks.find((t) => t.staffKey === staffKey);
    if (!target) return;
    if (target.visible && visibleCount <= 1) return; // Always keep >= 1 staff visible!

    const nextTracks = staffTracks.map((t) =>
      t.staffKey === staffKey ? { ...t, visible: !t.visible } : t
    );
    setStaffTracks(nextTracks);
    applyStaffVisibilityToOsmd(nextTracks);
  };

  const handleToggleTrackMute = (staffKey: number) => {
    setStaffTracks((prev) =>
      prev.map((t) => (t.staffKey === staffKey ? { ...t, muted: !t.muted } : t))
    );
  };

  const handleSoloTrack = (staffKey: number) => {
    const target = staffTracks.find((t) => t.staffKey === staffKey);
    if (!target) return;
    const isAlreadySolo =
      target.visible &&
      !target.muted &&
      staffTracks.every((t) => t.staffKey === staffKey || t.muted || !t.visible);

    let needVisualRender = false;
    const nextTracks = staffTracks.map((t) => {
      if (isAlreadySolo) {
        return { ...t, muted: false };
      }
      if (t.staffKey === staffKey) {
        if (!t.visible) needVisualRender = true;
        return { ...t, visible: true, muted: false };
      }
      return { ...t, muted: true };
    });
    setStaffTracks(nextTracks);
    if (needVisualRender) {
      applyStaffVisibilityToOsmd(nextTracks);
    }
  };

  const handleResetTracks = () => {
    const anyHidden = staffTracks.some((t) => !t.visible);
    const nextTracks = staffTracks.map((t) => ({ ...t, visible: true, muted: false }));
    setStaffTracks(nextTracks);
    if (anyHidden) {
      applyStaffVisibilityToOsmd(nextTracks);
    }
  };

  const scheduleNextStep = useCallback(() => {
    if (!playingRef.current) return;
    const steps = stepsRef.current;
    let idx = stepIndexRef.current;

    const lStart = loopEnabledRef.current && loopStartRef.current !== null ? loopStartRef.current : null;
    const lEnd = loopEnabledRef.current && loopEndRef.current !== null ? loopEndRef.current : null;

    // Loop wrap-around when reaching end marker B
    if (lStart !== null && lEnd !== null && idx > lEnd) {
      idx = lStart;
      stepIndexRef.current = idx;
      lastMetronomeBeatRef.current = -1;
      moveOsmdCursorToStep(idx);
      if (tempoRampOnRef.current && bpmRef.current < 200) {
        setBpm((prev) => Math.min(200, prev + 5));
      }
    }

    if (idx >= steps.length) {
      if (lStart !== null) {
        idx = lStart;
        stepIndexRef.current = idx;
        lastMetronomeBeatRef.current = -1;
        moveOsmdCursorToStep(idx);
        if (tempoRampOnRef.current && bpmRef.current < 200) {
          setBpm((prev) => Math.min(200, prev + 5));
        }
      } else {
        stopPlayback(true);
        return;
      }
    }

    const current = steps[idx];
    setCurrentStepIdx(idx);
    setCurrentBeat(current.beat);
    setCurrentMeasure(current.measureNumber);

    const beatInt = Math.floor(current.beat + 0.001);
    if (metronomeOnRef.current && beatInt > lastMetronomeBeatRef.current) {
      lastMetronomeBeatRef.current = beatInt;
      playMetronomeClick(beatInt % Math.max(1, beatsPerMeasureRef.current) === 0);
    } else if (!metronomeOnRef.current) {
      lastMetronomeBeatRef.current = beatInt;
    }

    if (current.notes.length > 0) {
      triggerStepNotes(current.notes);
    }

    const cursor = osmdRef.current?.cursor;
    if (cursor) {
      if (cursorStepRef.current !== idx) {
        if (cursorStepRef.current + 1 === idx && !cursor.Iterator.EndReached) {
          cursor.next();
          cursorStepRef.current = idx;
        } else {
          moveOsmdCursorToStep(idx);
        }
      }
    }

    const nextIdx = idx + 1;
    stepIndexRef.current = nextIdx;

    const nextStep = steps[nextIdx];
    const secPerBeat = 60 / bpmRef.current;
    const deltaBeats = nextStep
      ? Math.max(0.02, nextStep.beat - current.beat)
      : Math.max(0.5, totalBeatsRef.current - current.beat);

    // Drift-compensated wall-clock scheduling so dense 16th-note runs stay locked to the cursor
    const now = performance.now();
    const stepMs = deltaBeats * secPerBeat * 1000;
    const baseTime =
      nextDueAtRef.current !== null && Math.abs(now - nextDueAtRef.current) < 250
        ? nextDueAtRef.current
        : now;
    const targetTime = baseTime + stepMs;
    nextDueAtRef.current = targetTime;
    const delayMs = Math.max(4, Math.round(targetTime - now));

    timerRef.current = window.setTimeout(() => {
      scheduleNextStep();
    }, delayMs);
  }, [moveOsmdCursorToStep, playMetronomeClick, stopPlayback]);

  /** Jump cursor & playback position directly to any step index! */
  const seekToStep = useCallback(
    (targetIdx: number) => {
      const steps = stepsRef.current;
      if (steps.length === 0) return;
      const clamped = Math.max(0, Math.min(steps.length - 1, targetIdx));
      const wasPlaying = playingRef.current;
      if (wasPlaying) {
        clearTimer();
        stopAllSound();
      }
      lastMetronomeBeatRef.current = -1;
      stepIndexRef.current = clamped;
      setCurrentStepIdx(clamped);
      setCurrentBeat(steps[clamped].beat);
      setCurrentMeasure(steps[clamped].measureNumber);
      moveOsmdCursorToStep(clamped);

      if (wasPlaying) {
        scheduleNextStep();
      } else {
        setIsPaused(clamped > 0);
      }
    },
    [moveOsmdCursorToStep, scheduleNextStep]
  );

  const seekToMeasure = (targetMeasure: number) => {
    const steps = stepsRef.current;
    if (steps.length === 0) return;
    const clampedM = Math.max(1, Math.min(totalMeasures || 999, targetMeasure));
    const idx = steps.findIndex((s) => s.measureNumber >= clampedM);
    seekToStep(idx >= 0 ? idx : steps.length - 1);
    setShowMeasureJump(false);
  };

  /** Click/tap directly on the rendered MusicXML score to move the playback cursor! */
  const handleScoreClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const osmd = osmdRef.current;
    const container = containerRef.current;
    const steps = stepsRef.current;
    if (!osmd || !container || steps.length === 0) return;

    const svg = container.querySelector('svg');
    if (!svg) return;
    const svgRect = svg.getBoundingClientRect();
    const clickX = e.clientX - svgRect.left;
    const clickY = e.clientY - svgRect.top;

    // OSMD renders in 10px * zoom units relative to the SVG origin
    const unitPx = 10 * osmd.zoom;
    const measureList = osmd.GraphicSheet?.MeasureList;
    if (!measureList || measureList.length === 0) return;

    let bestMeasureIdx = -1;
    let bestDist = Infinity;
    let bestFracX = 0;

    for (let mIdx = 0; mIdx < measureList.length; mIdx++) {
      const staffMeasures = measureList[mIdx];
      if (!staffMeasures || staffMeasures.length === 0) continue;
      // Union vertical span across staves (e.g. treble + bass in piano grand staff)
      let left = Infinity;
      let right = -Infinity;
      let top = Infinity;
      let bottom = -Infinity;
      for (const gm of staffMeasures) {
        const bb = gm?.PositionAndShape;
        if (!bb?.AbsolutePosition || !bb?.Size) continue;
        const x0 = (bb.AbsolutePosition.x + (bb.BorderLeft ?? 0)) * unitPx;
        const x1 = (bb.AbsolutePosition.x + (bb.BorderRight ?? bb.Size.width)) * unitPx;
        const y0 = (bb.AbsolutePosition.y + (bb.BorderTop ?? 0)) * unitPx;
        const y1 = (bb.AbsolutePosition.y + (bb.BorderBottom ?? bb.Size.height)) * unitPx;
        if (x0 < left) left = x0;
        if (x1 > right) right = x1;
        if (y0 < top) top = y0;
        if (y1 > bottom) bottom = y1;
      }
      if (!isFinite(left) || right <= left) continue;

      const dx = clickX < left ? left - clickX : clickX > right ? clickX - right : 0;
      const dy = clickY < top ? top - clickY : clickY > bottom ? clickY - bottom : 0;
      // Weight vertical distance slightly higher so clicking a system stays on that system
      const dist = dx + dy * 2.2;
      if (dist < bestDist) {
        bestDist = dist;
        bestMeasureIdx = mIdx;
        bestFracX = Math.max(0, Math.min(0.99, (clickX - left) / Math.max(1, right - left)));
      }
    }

    if (bestMeasureIdx < 0) return;
    const targetMeasureNum = bestMeasureIdx + 1;
    const matching = steps.filter((s) => s.measureNumber === targetMeasureNum);
    if (matching.length === 0) return;

    const pickOffset = Math.min(matching.length - 1, Math.floor(bestFracX * matching.length));
    seekToStep(matching[pickOffset].index);
  };

  const handleSetLoopStart = () => {
    const idx = stepIndexRef.current;
    if (loopEndIdx !== null && idx > loopEndIdx) {
      setLoopStartIdx(loopEndIdx);
      setLoopEndIdx(idx);
    } else {
      setLoopStartIdx(idx);
    }
    if (loopEndIdx !== null) setLoopEnabled(true);
  };

  const handleSetLoopEnd = () => {
    const idx = stepIndexRef.current;
    if (loopStartIdx !== null && idx < loopStartIdx) {
      setLoopEndIdx(loopStartIdx);
      setLoopStartIdx(idx);
    } else {
      setLoopEndIdx(idx);
    }
    if (loopStartIdx !== null || idx > 0) {
      if (loopStartIdx === null) setLoopStartIdx(0);
      setLoopEnabled(true);
    }
  };

  const handleClearLoop = () => {
    setLoopStartIdx(null);
    setLoopEndIdx(null);
    setLoopEnabled(false);
  };

  const handlePlayPause = useCallback(async () => {
    if (isPlaying || countInBeat !== null) {
      clearTimer();
      lastMetronomeBeatRef.current = -1;
      playingRef.current = false;
      setIsPlaying(false);
      setIsPaused(true);
      stopAllSound();
      return;
    }

    if (displayMode === 'scan') {
      setDisplayMode('score');
      return;
    }

    if (stepsRef.current.length === 0) {
      setError('Keine abspielbaren Noten in der Partitur gefunden.');
      return;
    }

    setError(null);
    await ensureInstrumentLoaded(instrument);

    // If loop A-B is active and cursor is outside [A, B], start cleanly at A
    if (loopEnabledRef.current && loopStartRef.current !== null) {
      const lEnd = loopEndRef.current ?? stepsRef.current.length - 1;
      if (stepIndexRef.current < loopStartRef.current || stepIndexRef.current > lEnd) {
        stepIndexRef.current = loopStartRef.current;
        moveOsmdCursorToStep(loopStartRef.current);
      }
    } else if (!isPaused && stepIndexRef.current >= stepsRef.current.length) {
      stepIndexRef.current = 0;
      moveOsmdCursorToStep(0);
    }

    lastMetronomeBeatRef.current = -1;
    if (countInOn) {
      const totalCount = Math.max(2, beatsPerMeasureRef.current);
      let beat = 1;
      setCountInBeat(1);
      playMetronomeClick(true);
      const stepMs = Math.round((60 / bpmRef.current) * 1000);
      const tickCountIn = () => {
        beat += 1;
        if (beat <= totalCount) {
          setCountInBeat(beat);
          playMetronomeClick(false);
          countInTimerRef.current = window.setTimeout(tickCountIn, stepMs);
        } else {
          countInTimerRef.current = null;
          setCountInBeat(null);
          playingRef.current = true;
          setIsPlaying(true);
          setIsPaused(false);
          scheduleNextStep();
        }
      };
      countInTimerRef.current = window.setTimeout(tickCountIn, stepMs);
      return;
    }

    playingRef.current = true;
    setIsPlaying(true);
    setIsPaused(false);
    scheduleNextStep();
  }, [
    countInBeat,
    countInOn,
    displayMode,
    instrument,
    isPaused,
    isPlaying,
    moveOsmdCursorToStep,
    playMetronomeClick,
    scheduleNextStep,
  ]);

  // Bluetooth foot pedal & keyboard navigation (PageUp/PageDown/Arrows + Space)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        if (displayMode === 'scan' && originalPages.length > 1) {
          setScanPageIdx((i) => Math.min(originalPages.length - 1, i + 1));
        } else if (scoreScrollRef.current) {
          const el = scoreScrollRef.current;
          el.scrollBy({ top: Math.round(el.clientHeight * 0.78), behavior: 'smooth' });
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        if (displayMode === 'scan' && originalPages.length > 1) {
          setScanPageIdx((i) => Math.max(0, i - 1));
        } else if (scoreScrollRef.current) {
          const el = scoreScrollRef.current;
          el.scrollBy({ top: -Math.round(el.clientHeight * 0.78), behavior: 'smooth' });
        }
      } else if (e.key === ' ' && musicXmlUrl && displayMode !== 'scan') {
        e.preventDefault();
        void handlePlayPause();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [displayMode, handlePlayPause, musicXmlUrl, originalPages.length]);

  // Sync 1-Click OMR Measure Notes when editor is open
  useEffect(() => {
    if (!showNoteFix || !rawXmlRef.current) {
      setFixNotes([]);
      return;
    }
    const list = listMeasureNotesFromXml(rawXmlRef.current, fixMeasure);
    setFixNotes(list);
    if (selectedNoteIdx !== null && selectedNoteIdx >= list.length) {
      setSelectedNoteIdx(list.length > 0 ? 0 : null);
    }
  }, [showNoteFix, fixMeasure, musicXmlUrl, cacheKey]);

  const handleApplyNoteFix = async (action: MeasureNoteEditAction) => {
    if (!rawXmlRef.current || selectedNoteIdx === null || !onSaveMusicXml || savingFix) return;
    setSavingFix(true);
    try {
      const updatedXml = editMeasureNoteInXml(
        rawXmlRef.current,
        fixMeasure,
        selectedNoteIdx,
        action
      );
      rawXmlRef.current = updatedXml;
      setFixNotes(listMeasureNotesFromXml(updatedXml, fixMeasure));
      await onSaveMusicXml(updatedXml);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Notenkorrektur fehlgeschlagen.');
    } finally {
      setSavingFix(false);
    }
  };

  // Pointer drawing handlers for normalized 0..1000 annotation overlay
  const toNormPoint = (e: React.PointerEvent<SVGSVGElement>): [number, number] => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1000, ((e.clientX - rect.left) / Math.max(1, rect.width)) * 1000));
    const y = Math.max(0, Math.min(1000, ((e.clientY - rect.top) / Math.max(1, rect.height)) * 1000));
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
  };

  const eraseNearbyStrokes = (pt: [number, number]) => {
    const [px, py] = pt;
    setAnnotations((prev) => {
      const next = prev.filter(
        (st) => !st.points.some(([x, y]) => Math.hypot(x - px, y - py) < 22)
      );
      if (next.length !== prev.length && projectId) {
        forscoreStore.saveAnnotations(projectId, next);
      }
      return next;
    });
  };

  const handleDrawPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (drawTool === 'off') return;
    e.stopPropagation();
    e.preventDefault();
    const pt = toNormPoint(e);
    if (drawTool === 'eraser') {
      drawingPointerIdRef.current = e.pointerId;
      e.currentTarget.setPointerCapture(e.pointerId);
      eraseNearbyStrokes(pt);
      return;
    }
    const styleMap = {
      red: { color: '#ef4444', width: 3.2, opacity: 0.92 },
      blue: { color: '#38bdf8', width: 3.2, opacity: 0.92 },
      highlight: { color: '#facc15', width: 13, opacity: 0.34 },
    } as const;
    const st = styleMap[drawTool];
    drawingPointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    setActiveStroke({
      id: `st-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      color: st.color,
      width: st.width,
      opacity: st.opacity,
      points: [pt],
    });
  };

  const handleDrawPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (drawingPointerIdRef.current !== e.pointerId || drawTool === 'off') return;
    e.preventDefault();
    const pt = toNormPoint(e);
    if (drawTool === 'eraser') {
      eraseNearbyStrokes(pt);
      return;
    }
    setActiveStroke((prev) => (prev ? { ...prev, points: [...prev.points, pt] } : null));
  };

  const handleDrawPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (drawingPointerIdRef.current !== e.pointerId) return;
    drawingPointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (activeStroke) {
      const finalized = activeStroke;
      setActiveStroke(null);
      if (finalized.points.length >= 1) {
        setAnnotations((prev) => {
          const next = [...prev, finalized];
          if (projectId) forscoreStore.saveAnnotations(projectId, next);
          return next;
        });
      }
    }
  };

  const handleInstrumentChange = async (newInst: InstrumentId) => {
    setInstrument(newInst);
    if (isPlaying) {
      await ensureInstrumentLoaded(newInst);
    }
  };

  const handleZoomSelect = (val: string) => {
    if (displayMode === 'scan') {
      setScanZoom(val === 'auto' ? 1.0 : Math.max(0.6, Math.min(2.8, parseFloat(val))));
      return;
    }
    if (val === 'auto') {
      setZoomMode('auto');
      const w = stageRef.current?.clientWidth || window.innerWidth;
      setZoom(computeSmartZoom(w));
    } else {
      setZoomMode('manual');
      setZoom(parseFloat(val));
    }
  };

  const nudgeZoom = (delta: number) => {
    if (displayMode === 'scan') {
      setScanZoom((z) => Math.max(0.6, Math.min(2.8, +(z + delta).toFixed(2))));
      return;
    }
    setZoomMode('manual');
    setZoom((z) => Math.max(0.45, Math.min(1.8, +(z + delta).toFixed(2))));
  };

  const secPerBeat = 60 / bpm;
  const elapsedSec = currentBeat * secPerBeat;
  const totalSec = totalBeats * secPerBeat;
  const maxStepIdx = Math.max(1, stepCount - 1);
  const progressPct = stepCount > 1 ? Math.min(100, (currentStepIdx / maxStepIdx) * 100) : 0;
  const loopStartPct =
    loopStartIdx !== null && stepCount > 1 ? (loopStartIdx / maxStepIdx) * 100 : null;
  const loopEndPct =
    loopEndIdx !== null && stepCount > 1 ? (loopEndIdx / maxStepIdx) * 100 : null;
  const loopStartMeasure =
    loopStartIdx !== null ? stepsRef.current[loopStartIdx]?.measureNumber ?? 1 : null;
  const loopEndMeasure =
    loopEndIdx !== null ? stepsRef.current[loopEndIdx]?.measureNumber ?? totalMeasures : null;

  const currentOriginalPage = originalPages[scanPageIdx] ?? null;

  return (
    <div ref={stageRef} className={`practice-stage ${isFullscreen ? 'is-fullscreen' : ''}`}>
      {/* Ultra-Compact Pinned Controls */}
      <div className="stage-controls">
        {/* Optional forScore-style Setlist Bar */}
        {setlistNav && (
          <div className="setlist-practice-bar">
            <button
              type="button"
              className="btn-icon"
              disabled={setlistNav.index <= 0}
              onClick={setlistNav.onPrev}
              title="Vorheriges Stück in Setlist"
            >
              <ChevronLeft size={15} />
            </button>
            <span className="tiny truncate">
              Setlist: <strong>{setlistNav.name}</strong> ({setlistNav.index + 1}/{setlistNav.total})
            </span>
            <div className="row gap-1">
              <button
                type="button"
                className="btn-icon"
                disabled={setlistNav.index >= setlistNav.total - 1}
                onClick={setlistNav.onNext}
                title="Nächstes Stück in Setlist"
              >
                <ChevronRight size={15} />
              </button>
              <button
                type="button"
                className="btn-icon"
                onClick={setlistNav.onExit}
                title="Setlist-Modus verlassen"
              >
                <X size={13} />
              </button>
            </div>
          </div>
        )}

        {/* Row 1: Clickable Piece Switcher + View Mode + Zoom + Fullscreen */}
        <div className="stage-row-top">
          <div className="row gap-1" style={{ minWidth: 0, flex: '1 1 auto' }}>
            {canSwitchProject && onOpenProjectPicker ? (
              <button
                type="button"
                className="piece-picker-btn"
                onClick={onOpenProjectPicker}
                title="Anderes Stück wählen"
              >
                <span className="truncate">{title}</span>
                <ChevronDown size={15} style={{ flexShrink: 0 }} />
              </button>
            ) : (
              <div className="stage-title truncate" title={title}>
                <strong>{title}</strong>
              </div>
            )}
            {onOpenDetails && !isFullscreen && (
              <button
                type="button"
                className="btn-icon"
                onClick={onOpenDetails}
                title="Seiten & Projekt-Details öffnen"
              >
                <FileText size={15} />
              </button>
            )}
          </div>

          <div className="row gap-1">
            {/* View Mode Switcher */}
            <div className="segmented">
              <button
                type="button"
                className={displayMode === 'score' ? 'active' : ''}
                onClick={() => setDisplayMode('score')}
                disabled={!musicXmlUrl}
                title="Notensatz (MusicXML)"
              >
                <Music size={14} /> <span className="hide-xs">Noten</span>
              </button>
              {hasOriginal && (
                <button
                  type="button"
                  className={displayMode === 'scan' ? 'active' : ''}
                  onClick={() => setDisplayMode('scan')}
                  title="Original-Vorlage (Bild / PDF)"
                >
                  <FileText size={14} /> <span className="hide-xs">Vorlage</span>
                </button>
              )}
              {hasOriginal && musicXmlUrl && (
                <button
                  type="button"
                  className={`hide-sm ${displayMode === 'split' ? 'active' : ''}`}
                  onClick={() => setDisplayMode('split')}
                  title="Vorlage & Notensatz nebeneinander"
                >
                  <Columns2 size={14} /> Vergleich
                </button>
              )}
            </div>

            {/* Compact Zoom */}
            <div className="zoom-group">
              <button className="btn-icon" onClick={() => nudgeZoom(-0.1)} title="Verkleinern">
                <ZoomOut size={14} />
              </button>
              <select
                className="zoom-select hide-xs"
                value={
                  displayMode === 'scan'
                    ? scanZoom <= 1.01
                      ? 'auto'
                      : String(scanZoom)
                    : zoomMode === 'auto'
                      ? 'auto'
                      : String(zoom)
                }
                onChange={(e) => handleZoomSelect(e.target.value)}
                title="Zoomstufe wählen"
              >
                <option value="auto">
                  Auto ({Math.round((displayMode === 'scan' ? scanZoom : zoom) * 100)}%)
                </option>
                {ZOOM_PRESETS.map((p) => (
                  <option key={p} value={String(p)}>
                    {Math.round(p * 100)}%
                  </option>
                ))}
              </select>
              <button className="btn-icon" onClick={() => nudgeZoom(0.1)} title="Vergrößern">
                <ZoomIn size={14} />
              </button>
            </div>

            {projectId && (
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${drawTool !== 'off' ? 'active-chip' : ''}`}
                onClick={() => setDrawTool((t) => (t === 'off' ? 'red' : 'off'))}
                title="Fingersätze, Atemzeichen & Markierungen ins Blatt zeichnen"
              >
                <PenTool size={14} />
                {annotations.length > 0 && <span className="tiny">{annotations.length}</span>}
              </button>
            )}

            {/* Fullscreen Button (works for BOTH Notensatz & Original-Vorlage!) */}
            <button
              className="btn btn-secondary btn-xs"
              onClick={() => void toggleFullscreen()}
              title={isFullscreen ? 'Vollbild beenden' : 'Vollbild maximieren'}
            >
              {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              <span className="hide-sm">{isFullscreen ? 'Beenden' : 'Vollbild'}</span>
            </button>
          </div>
        </div>

        {/* Row 2 (Score mode): Play + Seekable Scrubber + A-B Practice Loop + Settings Toggle */}
        {musicXmlUrl && displayMode !== 'scan' && (
          <div className="audio-bar">
            <div className="row gap-1">
              <button
                className={`btn ${isPlaying || countInBeat !== null ? 'btn-secondary' : 'btn-primary'} btn-xs`}
                onClick={() => void handlePlayPause()}
                disabled={audioLoading || loading || stepCount === 0}
                title={isPlaying || countInBeat !== null ? 'Pause' : 'Abspielen'}
              >
                {audioLoading ? (
                  <Loader2 size={15} className="spin" />
                ) : isPlaying || countInBeat !== null ? (
                  <Pause size={15} />
                ) : (
                  <Play size={15} />
                )}
                <span className="hide-xs">
                  {countInBeat !== null
                    ? `Vorz. ${countInBeat}`
                    : isPlaying
                      ? 'Pause'
                      : 'Play'}
                </span>
              </button>

              <button
                className="btn-icon"
                onClick={() => stopPlayback(true)}
                disabled={stepCount === 0}
                title="Zurück zum Start (bzw. Marker A)"
              >
                <RotateCcw size={14} />
              </button>
            </div>

            {/* Interactive Seekable Progress & A-B Range Scrubber */}
            <div className="scrubber-wrap">
              <div className="scrubber-track">
                {loopStartPct !== null && loopEndPct !== null && (
                  <div
                    className={`scrubber-loop-band ${loopEnabled ? 'active' : ''}`}
                    style={{
                      left: `${loopStartPct}%`,
                      width: `${Math.max(1, loopEndPct - loopStartPct)}%`,
                    }}
                  />
                )}
                <div className="scrubber-fill" style={{ width: `${progressPct}%` }} />
                {loopStartPct !== null && (
                  <div className="scrubber-pin pin-a" style={{ left: `${loopStartPct}%` }} />
                )}
                {loopEndPct !== null && (
                  <div className="scrubber-pin pin-b" style={{ left: `${loopEndPct}%` }} />
                )}
                <input
                  type="range"
                  className="scrubber-input"
                  min={0}
                  max={maxStepIdx}
                  value={currentStepIdx}
                  disabled={stepCount <= 1}
                  onChange={(e) => seekToStep(parseInt(e.target.value, 10))}
                  aria-label="Abspielposition versetzen"
                />
              </div>
              {showMeasureJump ? (
                <form
                  className="measure-jump-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    seekToMeasure(parseInt(measureJumpInput, 10) || 1);
                  }}
                >
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, totalMeasures)}
                    value={measureJumpInput}
                    onChange={(e) => setMeasureJumpInput(e.target.value)}
                    autoFocus
                    aria-label="Ziel-Takt"
                  />
                  <button type="submit" className="ab-btn set">
                    Los
                  </button>
                  <button
                    type="button"
                    className="ab-btn"
                    onClick={() => setShowMeasureJump(false)}
                  >
                    <X size={11} />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  className="tiny muted audio-time measure-jump-btn"
                  onClick={() => {
                    setMeasureJumpInput(String(currentMeasure));
                    setShowMeasureJump(true);
                  }}
                  disabled={totalMeasures === 0}
                  title="Direkt zu einem Takt springen"
                >
                  T.{currentMeasure}
                  {totalMeasures > 0 ? `/${totalMeasures}` : ''} · {formatTime(elapsedSec)}
                  <span className="hide-xs">/{totalSec > 0 ? formatTime(totalSec) : '--:--'}</span>
                </button>
              )}
            </div>

            {/* Compact A-B Practice Loop Controls */}
            <div className="ab-loop-group" title="Übe-Bereich mit Start- (A) und End-Marker (B)">
              <button
                type="button"
                className={`ab-btn ${loopStartIdx !== null ? 'set' : ''}`}
                onClick={handleSetLoopStart}
                disabled={stepCount === 0}
                title="Start-Marker A auf aktuelle Position setzen"
              >
                A{loopStartMeasure ? `:${loopStartMeasure}` : ''}
              </button>
              <button
                type="button"
                className={`ab-btn ${loopEndIdx !== null ? 'set' : ''}`}
                onClick={handleSetLoopEnd}
                disabled={stepCount === 0}
                title="End-Marker B auf aktuelle Position setzen"
              >
                B{loopEndMeasure ? `:${loopEndMeasure}` : ''}
              </button>
              {(loopStartIdx !== null || loopEndIdx !== null) && (
                <>
                  <button
                    type="button"
                    className={`ab-btn ${loopEnabled ? 'loop-on' : ''}`}
                    onClick={() => setLoopEnabled((v) => !v)}
                    title={loopEnabled ? 'Schleife deaktivieren' : 'A–B Schleife aktivieren'}
                  >
                    <Repeat size={12} />
                  </button>
                  <button
                    type="button"
                    className={`ab-btn ${tempoRampOn ? 'loop-on' : ''}`}
                    onClick={() => setTempoRampOn((v) => !v)}
                    title="Auto-Tempo-Trainer: Steigert Tempo je Loop-Durchgang um +5 BPM"
                  >
                    <TrendingUp size={12} />
                  </button>
                  <button
                    type="button"
                    className="ab-btn"
                    onClick={handleClearLoop}
                    title="Marker A/B löschen"
                  >
                    <X size={12} />
                  </button>
                </>
              )}
            </div>

            {/* Voices / Hands Toggle (Choir SATB, Vocal+Piano, Piano RH/LH one-hand practice) */}
            {staffTracks.length >= 2 && (
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${
                  showVoiceMixer || staffTracks.some((t) => !t.visible || t.muted)
                    ? 'active-chip'
                    : ''
                }`}
                onClick={() => {
                  setShowVoiceMixer((v) => !v);
                  setShowAudioSettings(false);
                }}
                title="Stimmen & Hände ein-/ausblenden oder stummschalten (Chor & einhändiges Üben)"
              >
                <Layers size={13} />
                <span className="hide-xs tiny">Stimmen</span>
                {staffTracks.some((t) => !t.visible || t.muted) && (
                  <span className="tiny">
                    {staffTracks.filter((t) => t.visible && !t.muted).length}/{staffTracks.length}
                  </span>
                )}
              </button>
            )}

            {onSaveMusicXml && (
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${showNoteFix ? 'active-chip' : ''}`}
                onClick={() => {
                  const next = !showNoteFix;
                  if (next) {
                    setFixMeasure(currentMeasure);
                    setSelectedNoteIdx(0);
                    setShowAudioSettings(false);
                    setShowVoiceMixer(false);
                  }
                  setShowNoteFix(next);
                }}
                title="Erkannte Noten im Takt schnell per Tipp korrigieren"
              >
                <Wrench size={13} />
                <span className="hide-xs tiny">Korrektur</span>
              </button>
            )}

            {/* Toggle BPM / Instrument / Transposition / Proben / Export drawer */}
            <button
              type="button"
              className={`btn btn-secondary btn-xs ${
                showAudioSettings || transposeSemitones !== 0 || tunerActive || metronomeOn || countInOn
                  ? 'active-chip'
                  : ''
              }`}
              onClick={() => {
                setShowAudioSettings((v) => !v);
                setShowVoiceMixer(false);
                setShowNoteFix(false);
              }}
              title="Tempo, Transposition, Metronom, Stimmton, Instrument & Export"
            >
              <SlidersHorizontal size={13} />
              <span className="tiny">
                {bpm}
                {transposeSemitones !== 0
                  ? ` · ${transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones}`
                  : ''}
              </span>
            </button>
          </div>
        )}

        {/* Collapsible Voice / Hand Mixer (Hide, Mute, Solo, Emphasize, XML Part Export, Practice WAV) */}
        {musicXmlUrl && displayMode !== 'scan' && showVoiceMixer && staffTracks.length >= 2 && (
          <div className="voice-mixer-drawer">
            <div className="voice-mixer-list">
              {staffTracks.map((tr) => {
                const visibleCount = staffTracks.filter((x) => x.visible).length;
                const isLastVisible = tr.visible && visibleCount <= 1;
                const isSolo =
                  tr.visible &&
                  !tr.muted &&
                  staffTracks.every((x) => x.staffKey === tr.staffKey || x.muted || !x.visible);
                const isEmph = emphasizedStaffKey === tr.staffKey;
                return (
                  <div
                    key={tr.staffKey}
                    className={`voice-pill ${!tr.visible ? 'is-hidden' : tr.muted ? 'is-muted' : ''}`}
                  >
                    <span className="voice-pill-name">{tr.label}</span>
                    <button
                      type="button"
                      className={`voice-pill-btn ${tr.visible ? 'on' : ''}`}
                      disabled={isLastVisible}
                      onClick={() => handleToggleTrackVisible(tr.staffKey)}
                      title={
                        isLastVisible
                          ? 'Mindestens eine Stimme muss sichtbar bleiben'
                          : tr.visible
                            ? `${tr.label} im Notenbild ausblenden`
                            : `${tr.label} im Notenbild einblenden`
                      }
                    >
                      {tr.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                    </button>
                    <button
                      type="button"
                      className={`voice-pill-btn ${tr.visible && !tr.muted ? 'on' : ''}`}
                      disabled={!tr.visible}
                      onClick={() => handleToggleTrackMute(tr.staffKey)}
                      title={
                        tr.muted
                          ? `${tr.label} beim Abspielen einschalten`
                          : `${tr.label} beim Abspielen stummschalten`
                      }
                    >
                      {tr.visible && !tr.muted ? <Volume2 size={13} /> : <VolumeX size={13} />}
                    </button>
                    <button
                      type="button"
                      className={`voice-pill-btn solo ${isSolo ? 'solo-on' : ''}`}
                      onClick={() => handleSoloTrack(tr.staffKey)}
                      title={isSolo ? 'Solo aufheben (alle Stimmen an)' : `Nur ${tr.label} anhören (Solo)`}
                    >
                      S
                    </button>
                    <button
                      type="button"
                      className={`voice-pill-btn ${isEmph ? 'emph-on' : ''}`}
                      onClick={() => handleEmphasizeTrack(tr.staffKey)}
                      title={`${tr.label} laut hervorheben, übrige Stimmen leise als Begleitung`}
                    >
                      <Star size={12} fill={isEmph ? 'currentColor' : 'none'} />
                    </button>
                    <button
                      type="button"
                      className="voice-pill-btn"
                      onClick={() => handleDownloadPartXml(tr)}
                      title={`Stimmen-Auszug (${tr.label}) als MusicXML herunterladen`}
                    >
                      <Download size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="row gap-1">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={exportingWav || stepCount === 0}
                onClick={() => void handleExportPracticeWav()}
                title="Aktuellen Stimmen-Mix als Übe-Audio (.wav) für Proben zu Hause herunterladen"
              >
                <FileAudio size={13} /> {exportingWav ? 'Rendere…' : 'Übe-WAV'}
              </button>
              {(staffTracks.some((t) => !t.visible || t.muted) || emphasizedStaffKey !== null) && (
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => {
                    setEmphasizedStaffKey(null);
                    handleResetTracks();
                  }}
                  title="Alle Stimmen wieder einblenden & einschalten"
                >
                  Alle an
                </button>
              )}
            </div>
          </div>
        )}

        {/* Collapsible Row 3: BPM, Transposition, Metronom/Vorzähler, Stimmton, Instrument & Export */}
        {musicXmlUrl && displayMode !== 'scan' && showAudioSettings && (
          <div className="audio-settings-drawer">
            <label className="audio-control" title="Tempo live in BPM steuern">
              <Gauge size={14} className="muted" />
              <span className="tiny muted audio-bpm-label">{bpm} BPM</span>
              <input
                type="range"
                min={40}
                max={220}
                step={5}
                value={bpm}
                onChange={(e) => setBpm(parseInt(e.target.value, 10))}
              />
            </label>

            <div className="transpose-group" title="Transposition auf Knopfdruck (Halbtöne)">
              <span className="tiny muted">Transp.</span>
              <button
                type="button"
                className="ab-btn"
                onClick={() => applyTranspose(transposeSemitones - 1)}
                title="1 Halbton tiefer"
              >
                −
              </button>
              <span className="tiny" style={{ minWidth: 34, textAlign: 'center', fontWeight: 700 }}>
                {transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones}
              </span>
              <button
                type="button"
                className="ab-btn"
                onClick={() => applyTranspose(transposeSemitones + 1)}
                title="1 Halbton höher"
              >
                +
              </button>
              {[
                { label: 'C', val: 0 },
                { label: 'Bb', val: 2 },
                { label: 'Eb', val: -3 },
                { label: 'F', val: 7 },
              ].map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className={`ab-btn ${transposeSemitones === p.val ? 'set' : ''}`}
                  onClick={() => applyTranspose(p.val)}
                  title={`${p.label}-Stimmung (${p.val >= 0 ? `+${p.val}` : p.val} Halbtöne)`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="row gap-1 wrap">
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${metronomeOn ? 'active-chip' : ''}`}
                onClick={() => setMetronomeOn((v) => !v)}
                title="Metronom-Klick beim Abspielen"
              >
                <Timer size={13} /> Metronom
              </button>
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${countInOn ? 'active-chip' : ''}`}
                onClick={() => setCountInOn((v) => !v)}
                title="1 Takt Vorzähler vor Start"
              >
                Vorzähler
              </button>
            </div>

            <div className="tuner-group" title="Stimmton A (Orchester / Blasorchester)">
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${tunerActive ? 'active-chip' : ''}`}
                onClick={() => toggleTuner()}
              >
                <Radio size={13} /> A {tunerHz} Hz
              </button>
              {([440, 442, 443] as const).map((hz) => (
                <button
                  key={hz}
                  type="button"
                  className={`ab-btn ${tunerHz === hz ? 'set' : ''}`}
                  onClick={() => toggleTuner(hz)}
                  title={`Stimmton auf ${hz} Hz setzen`}
                >
                  {hz}
                </button>
              ))}
            </div>

            <select
              className="audio-select"
              value={instrument}
              onChange={(e) => void handleInstrumentChange(e.target.value as InstrumentId)}
              title="Instrument wählen"
            >
              {INSTRUMENT_GROUPS.map((grp) => (
                <optgroup key={grp.group} label={grp.group}>
                  {grp.items.map((inst) => (
                    <option key={inst.id} value={inst.id}>
                      {inst.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>

            <div className="row gap-1">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={exportingWav || stepCount === 0}
                onClick={() => void handleExportPracticeWav()}
                title="Aktuellen Mix als Übe-Audio (.wav) herunterladen"
              >
                <FileAudio size={13} /> {exportingWav ? '…' : 'WAV'}
              </button>
              <a
                className="btn btn-secondary btn-xs"
                href={musicXmlUrl}
                download={`${title}.musicxml`}
                title="MusicXML herunterladen"
              >
                <Download size={13} /> XML
              </a>
              {midiUrl && (
                <a
                  className="btn btn-secondary btn-xs"
                  href={midiUrl}
                  download={`${title}.mid`}
                  title="MIDI herunterladen"
                >
                  <Download size={13} /> MIDI
                </a>
              )}
            </div>
          </div>
        )}

        {/* 1-Click OMR Measure Note Correction Drawer */}
        {musicXmlUrl && displayMode !== 'scan' && showNoteFix && onSaveMusicXml && (
          <div className="note-fix-drawer">
            <div className="row between wrap gap-1">
              <div className="row gap-1">
                <button
                  type="button"
                  className="btn-icon"
                  disabled={fixMeasure <= 1 || savingFix}
                  onClick={() => {
                    setFixMeasure((m) => Math.max(1, m - 1));
                    setSelectedNoteIdx(0);
                  }}
                >
                  <ChevronLeft size={14} />
                </button>
                <strong className="tiny">
                  Takt {fixMeasure}/{Math.max(1, totalMeasures)}
                </strong>
                <button
                  type="button"
                  className="btn-icon"
                  disabled={fixMeasure >= Math.max(1, totalMeasures) || savingFix}
                  onClick={() => {
                    setFixMeasure((m) => Math.min(Math.max(1, totalMeasures), m + 1));
                    setSelectedNoteIdx(0);
                  }}
                >
                  <ChevronRight size={14} />
                </button>
              </div>
              <span className="tiny muted">Note antippen → korrigieren</span>
            </div>

            {fixNotes.length === 0 ? (
              <span className="tiny muted">Keine bearbeitbaren Noten in Takt {fixMeasure}.</span>
            ) : (
              <div className="note-chip-list">
                {fixNotes.map((n) => (
                  <button
                    key={n.index}
                    type="button"
                    className={`note-chip ${selectedNoteIdx === n.index ? 'active' : ''}`}
                    onClick={() => setSelectedNoteIdx(n.index)}
                  >
                    {n.staff > 1 ? `S${n.staff}:` : ''}
                    {n.label}
                  </button>
                ))}
              </div>
            )}

            {selectedNoteIdx !== null && fixNotes[selectedNoteIdx] && (
              <div className="row gap-1 wrap">
                <button
                  type="button"
                  className="ab-btn set"
                  disabled={savingFix}
                  onClick={() => void handleApplyNoteFix({ kind: 'shift', delta: -1 })}
                >
                  −1 HT
                </button>
                <button
                  type="button"
                  className="ab-btn set"
                  disabled={savingFix}
                  onClick={() => void handleApplyNoteFix({ kind: 'shift', delta: 1 })}
                >
                  +1 HT
                </button>
                <button
                  type="button"
                  className="ab-btn"
                  disabled={savingFix}
                  onClick={() => void handleApplyNoteFix({ kind: 'alter', alter: -1 })}
                >
                  ♭
                </button>
                <button
                  type="button"
                  className="ab-btn"
                  disabled={savingFix}
                  onClick={() => void handleApplyNoteFix({ kind: 'alter', alter: 0 })}
                >
                  ♮
                </button>
                <button
                  type="button"
                  className="ab-btn"
                  disabled={savingFix}
                  onClick={() => void handleApplyNoteFix({ kind: 'alter', alter: 1 })}
                >
                  ♯
                </button>
                {(['whole', 'half', 'quarter', 'eighth', '16th'] as const).map((nt, i) => (
                  <button
                    key={nt}
                    type="button"
                    className={`ab-btn ${fixNotes[selectedNoteIdx]?.type === nt ? 'set' : ''}`}
                    disabled={savingFix}
                    onClick={() => void handleApplyNoteFix({ kind: 'type', noteType: nt })}
                  >
                    {['1/1', '1/2', '1/4', '1/8', '1/16'][i]}
                  </button>
                ))}
                <button
                  type="button"
                  className="ab-btn"
                  disabled={savingFix}
                  onClick={() => void handleApplyNoteFix({ kind: 'toRest' })}
                  title="Note in Pause umwandeln"
                >
                  → Pause
                </button>
              </div>
            )}
          </div>
        )}

        {/* Stift-Annotation Toolbar */}
        {drawTool !== 'off' && projectId && (
          <div className="annotation-bar">
            <div className="row gap-1 wrap">
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${drawTool === 'red' ? 'active-chip' : ''}`}
                onClick={() => setDrawTool('red')}
              >
                <PenTool size={12} className="text-red" /> Rot
              </button>
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${drawTool === 'blue' ? 'active-chip' : ''}`}
                onClick={() => setDrawTool('blue')}
              >
                <PenTool size={12} className="text-sky" /> Blau
              </button>
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${drawTool === 'highlight' ? 'active-chip' : ''}`}
                onClick={() => setDrawTool('highlight')}
              >
                <Highlighter size={12} className="text-amber" /> Marker
              </button>
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${drawTool === 'eraser' ? 'active-chip' : ''}`}
                onClick={() => setDrawTool('eraser')}
              >
                <Eraser size={12} /> Radierer
              </button>
            </div>
            <div className="row gap-1">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={annotations.length === 0}
                onClick={() => {
                  const next = annotations.slice(0, -1);
                  setAnnotations(next);
                  forscoreStore.saveAnnotations(projectId, next);
                }}
                title="Letzten Strich rückgängig"
              >
                <Undo2 size={12} />
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={annotations.length === 0}
                onClick={() => {
                  setAnnotations([]);
                  forscoreStore.clearAnnotations(projectId);
                }}
                title="Alle Annotationen löschen"
              >
                <Trash2 size={12} />
              </button>
              <button
                type="button"
                className="btn btn-primary btn-xs"
                onClick={() => setDrawTool('off')}
              >
                Fertig
              </button>
            </div>
          </div>
        )}

        {/* Row 2 (Original Scan / PDF mode): Multi-page Pager & Retroactive Image Enhancement */}
        {displayMode === 'scan' &&
          (originalPages.length > 1 || (onEditOriginalPage && currentOriginalPage)) && (
            <div className="audio-bar" style={{ justifyContent: 'space-between' }}>
              <div className="row gap-1">
                {originalPages.length > 1 && (
                  <>
                    <button
                      className="btn btn-secondary btn-xs"
                      disabled={scanPageIdx === 0}
                      onClick={() => setScanPageIdx((i) => Math.max(0, i - 1))}
                    >
                      <ChevronLeft size={14} /> Zurück
                    </button>
                    <span className="tiny muted">
                      S. {scanPageIdx + 1}/{originalPages.length}
                    </span>
                    <button
                      className="btn btn-secondary btn-xs"
                      disabled={scanPageIdx >= originalPages.length - 1}
                      onClick={() =>
                        setScanPageIdx((i) => Math.min(originalPages.length - 1, i + 1))
                      }
                    >
                      Weiter <ChevronRight size={14} />
                    </button>
                  </>
                )}
                {originalPages.length <= 1 && currentOriginalPage && (
                  <span className="tiny muted truncate">{currentOriginalPage.filename}</span>
                )}
              </div>
              {onEditOriginalPage && currentOriginalPage && (
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => onEditOriginalPage(currentOriginalPage.id)}
                  title="Vorlage nachträglich zuschneiden, entzerren, Schatten entfernen & Kontrast erhöhen"
                >
                  <SlidersHorizontal size={13} /> Bild optimieren
                </button>
              )}
            </div>
          )}
      </div>

      {/* Main Sheet / Original Canvas (internally scrollable, chrome stays locked!) */}
      <div className={`stage-body ${displayMode === 'split' ? 'is-split' : ''}`}>
        {countInBeat !== null && (
          <div className="count-in-badge" role="status">
            Vorzähler: {countInBeat} / {Math.max(2, beatsPerMeasureRef.current)}
          </div>
        )}
        {(displayMode === 'scan' || displayMode === 'split') && currentOriginalPage && (
          <div
            ref={scanScrollRef}
            className={`scan-canvas-wrap ${displayMode === 'scan' && scanZoom <= 1.01 ? 'scan-fit' : ''}`}
          >
            <div
              className={`score-surface-box ${displayMode === 'scan' && scanZoom <= 1.01 ? 'scan-fit-box' : ''}`}
            >
              <img
                src={currentOriginalPage.url}
                alt={currentOriginalPage.filename}
                className={`scan-zoom-img ${displayMode === 'scan' && scanZoom <= 1.01 ? 'fit-full' : ''}`}
                style={
                  displayMode === 'scan' && scanZoom <= 1.01
                    ? undefined
                    : { width: `${Math.round((displayMode === 'scan' ? scanZoom : zoom) * 100)}%` }
                }
              />
              {displayMode === 'scan' && (annotations.length > 0 || drawTool !== 'off') && (
                <svg
                  className={`annotation-overlay ${drawTool !== 'off' ? 'drawing' : ''}`}
                  viewBox="0 0 1000 1000"
                  preserveAspectRatio="none"
                  onPointerDown={handleDrawPointerDown}
                  onPointerMove={handleDrawPointerMove}
                  onPointerUp={handleDrawPointerUp}
                  onPointerCancel={handleDrawPointerUp}
                >
                  {[...annotations, ...(activeStroke ? [activeStroke] : [])].map((st) => (
                    <polyline
                      key={st.id}
                      fill="none"
                      stroke={st.color}
                      strokeWidth={st.width}
                      strokeOpacity={st.opacity}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={st.points.map(([x, y]) => `${x},${y}`).join(' ')}
                    />
                  ))}
                </svg>
              )}
            </div>
          </div>
        )}

        {(displayMode === 'score' || displayMode === 'split') && (
          <div ref={scoreScrollRef} className="score-canvas-wrap noble-paper">
            {loading && (
              <div className="score-overlay">
                <Loader2 size={28} className="spin" />
                <span>Notensatz wird gestochen…</span>
              </div>
            )}
            {error && <div className="alert-error">{error}</div>}
            <div
              className="score-surface-box"
              style={
                liveScoreScale !== 1
                  ? { transform: `scale(${liveScoreScale})`, transformOrigin: 'top center' }
                  : undefined
              }
            >
              <div
                ref={containerRef}
                className="osmd-container clickable-score"
                onClick={handleScoreClick}
                title="Auf einen Takt tippen, um den Abspielbalken dorthin zu setzen"
              />
              {(annotations.length > 0 || drawTool !== 'off') && (
                <svg
                  className={`annotation-overlay ${drawTool !== 'off' ? 'drawing' : ''}`}
                  viewBox="0 0 1000 1000"
                  preserveAspectRatio="none"
                  onPointerDown={handleDrawPointerDown}
                  onPointerMove={handleDrawPointerMove}
                  onPointerUp={handleDrawPointerUp}
                  onPointerCancel={handleDrawPointerUp}
                >
                  {[...annotations, ...(activeStroke ? [activeStroke] : [])].map((st) => (
                    <polyline
                      key={st.id}
                      fill="none"
                      stroke={st.color}
                      strokeWidth={st.width}
                      strokeOpacity={st.opacity}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={st.points.map(([x, y]) => `${x},${y}`).join(' ')}
                    />
                  ))}
                </svg>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
