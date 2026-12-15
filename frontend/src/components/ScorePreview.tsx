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
  Plus,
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
  Stamp,
  Type,
  Link2,
  Piano,
  Save,
  Cable,
  Check,
  Mic,
  MicOff,
  Moon,
  Sun,
  Library,
} from 'lucide-react';
import { api } from '../api';
import { DEFAULT_ANNOTATION_LAYERS, MAX_ANNOTATION_LAYERS, forscoreStore } from '../browser/forscoreStore';
import {
  editMeasureNoteInXml,
  extractPartFromMusicXml,
  listMeasureNotesFromXml,
  renderPracticeWavBlob,
  type EditableXmlNote,
  type MeasureNoteEditAction,
} from '../browser/scoreTools';
import { KeyboardRoll, type PlaybackKeyHighlight } from './KeyboardRoll';
import {
  formatMidiBinding,
  GM_PROGRAM_BY_INSTRUMENT,
  loadMidiBindings,
  matchesMidiBinding,
  requestMidiPorts,
  saveMidiBindings,
  sendMidiAllNotesOff,
  sendMidiNoteOff,
  sendMidiNoteOn,
  sendMidiProgramChange,
  sendMidiVolume,
  subscribeMidiInput,
  type MidiAction,
  type MidiBindingsMap,
  type MidiEvent,
  type MidiPortInfo,
} from '../utils/midiBridge';
import { startMicPitchTracker, type PitchReading } from '../utils/pitchDetector';
import { usePinchZoom } from '../utils/usePinchZoom';
import type {
  AnnotationLayer,
  AnnotationStamp,
  AnnotationStroke,
  ScoreJumpLink,
  ScoreMeasureBox,
} from '../types';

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

const STAMP_PRESETS = ['p', 'mp', 'mf', 'f', '𝄐', '👓', "'", '∨', '∏', '1', '2', '3', '4', '5'];

const VOICE_COLORS = ['#38bdf8', '#a855f7', '#f59e0b', '#ec4899', '#14b8a6', '#f97316'];

const PITCH_PIPE_NOTES: Array<{ label: string; midi: number; sharp?: boolean }> = [
  { label: 'C', midi: 60 },
  { label: 'C♯', midi: 61, sharp: true },
  { label: 'D', midi: 62 },
  { label: 'D♯', midi: 63, sharp: true },
  { label: 'E', midi: 64 },
  { label: 'F', midi: 65 },
  { label: 'F♯', midi: 66, sharp: true },
  { label: 'G', midi: 67 },
  { label: 'G♯', midi: 68, sharp: true },
  { label: 'A', midi: 69 },
  { label: 'B', midi: 70, sharp: true },
  { label: 'H', midi: 71 },
];

const METRONOME_COLORS = ['#38bdf8', '#22c55e', '#f59e0b', '#ef4444'] as const;

function guessDefaultInstrumentForLabel(label: string, fallback: InstrumentId): InstrumentId {
  const l = label.toLowerCase();
  if (l.includes('klavier') || l.includes('piano') || l.includes('rechte hand') || l.includes('linke hand')) {
    return 'acoustic_grand_piano';
  }
  if (l.includes('orgel') || l.includes('organ')) return 'church_organ';
  if (l.includes('akkordeon') || l.includes('accordion')) return 'accordion';
  if (l.includes('gitarre') || l.includes('guitar')) return 'acoustic_guitar_nylon';
  if (l.includes('cello')) return 'cello';
  if (l.includes('kontrabass') || l.includes('e-bass')) return 'acoustic_bass';
  if (l.includes('violine') || l.includes('geige') || l.includes('violin')) return 'violin';
  if (l.includes('flöte') || l.includes('flute')) return 'flute';
  if (l.includes('klarinette') || l.includes('clarinet')) return 'clarinet';
  if (l.includes('sax')) return 'alto_sax';
  if (l.includes('trompete') || l.includes('trumpet')) return 'trumpet';
  if (
    l.includes('sopran') ||
    l.includes('alt') ||
    l.includes('tenor') ||
    l.includes('chor') ||
    l.includes('choir') ||
    l.includes('gesang') ||
    l.includes('vocal') ||
    l.includes('voice') ||
    l === 'bass'
  ) {
    return 'choir_aahs';
  }
  return fallback;
}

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
  instrument: InstrumentId;
  volume: number; // 0..1
  midiChannel: number; // 1..16
  midiOutputId: string; // '' = default/global MIDI Out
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
  initialScanPageIdx?: number;
  onDirtyChange?: (dirty: boolean) => void;
  invertSheet?: boolean;
  onToggleInvertSheet?: () => void;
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
  initialScanPageIdx = 0,
  onDirtyChange,
  invertSheet = false,
  onToggleInvertSheet,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scoreScrollRef = useRef<HTMLDivElement | null>(null);
  const scanScrollRef = useRef<HTMLDivElement | null>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const stepsRef = useRef<PlaybackStep[]>([]);
  const totalBeatsRef = useRef<number>(0);
  const rawXmlRef = useRef<string | null>(null);
  const committedXmlRef = useRef<string | null>(null);
  const beatsPerMeasureRef = useRef<number>(4);

  // Audio engines
  const audioCtxRef = useRef<AudioContext | null>(null);
  const soundfontRef = useRef<Soundfont | null>(null);
  const soundfontsMapRef = useRef<Map<InstrumentId, Soundfont>>(new Map());
  const loadedInstRef = useRef<InstrumentId | null>(null);
  const fallbackSynthRef = useRef<Tone.PolySynth | null>(null);
  const tunerOscRef = useRef<OscillatorNode | null>(null);
  const tunerGainRef = useRef<GainNode | null>(null);
  const tracksCacheKeyRef = useRef<string>('');
  const staffAudioRef = useRef<
    Map<
      number,
      {
        instrument: InstrumentId;
        volume: number;
        midiChannel: number;
        midiOutputId: string;
        muted: boolean;
        color: string;
      }
    >
  >(new Map());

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
  const [scanPageIdx, setScanPageIdx] = useState(initialScanPageIdx);
  const [halfPageMode, setHalfPageMode] = useState(false);
  const [halfPageSplit, setHalfPageSplit] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fsChromeVisible, setFsChromeVisible] = useState(true);
  const [showAudioSettings, setShowAudioSettings] = useState(false);
  const [showVoiceMixer, setShowVoiceMixer] = useState(false);
  const [showNoteFix, setShowNoteFix] = useState(false);
  const [showKeyboardRoll, setShowKeyboardRoll] = useState(false);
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
  const [metronomeOnlyRunning, setMetronomeOnlyRunning] = useState(false);
  const [metronomeVisualOn, setMetronomeVisualOn] = useState(true);
  const [metronomeVisualColor, setMetronomeVisualColor] = useState<string>('#38bdf8');
  const [beatFlash, setBeatFlash] = useState<'accent' | 'beat' | null>(null);
  const [countInOn, setCountInOn] = useState(false);
  const [countInBars, setCountInBars] = useState<1 | 2>(1);
  const [countInBeat, setCountInBeat] = useState<number | null>(null);
  const [tempoRampOn, setTempoRampOn] = useState(false);
  const [tunerActive, setTunerActive] = useState(false);
  const [tunerHz, setTunerHz] = useState<440 | 442 | 443>(442);
  const [pitchPipeNote, setPitchPipeNote] = useState<number>(69); // A4 default
  const [exportingWav, setExportingWav] = useState(false);

  // MIDI & Keyboard Roll state
  const [midiSupported, setMidiSupported] = useState(false);
  const [midiInputs, setMidiInputs] = useState<MidiPortInfo[]>([]);
  const [midiOutputs, setMidiOutputs] = useState<MidiPortInfo[]>([]);
  const [selectedMidiInId, setSelectedMidiInId] = useState('');
  const [selectedMidiOutId, setSelectedMidiOutId] = useState('');
  const [midiBindings, setMidiBindings] = useState<MidiBindingsMap>(() => loadMidiBindings());
  const [learningMidiAction, setLearningMidiAction] = useState<MidiAction | null>(null);
  const [activePlaybackNotes, setActivePlaybackNotes] = useState<PlaybackKeyHighlight[]>([]);
  const [activeTargetNotes, setActiveTargetNotes] = useState<number[]>([]);
  const [activeMidiInNotes, setActiveMidiInNotes] = useState<number[]>([]);
  const [practiceTargetStaffKey, setPracticeTargetStaffKey] = useState<number | null>(null);
  const practiceTargetStaffKeyRef = useRef<number | null>(null);

  // MusicXML Draft Editing & Measure Boxes
  const [draftXml, setDraftXml] = useState<string | null>(null);
  const [unsavedXmlDirty, setUnsavedXmlDirty] = useState(false);
  const [measureBoxes, setMeasureBoxes] = useState<ScoreMeasureBox[]>(() =>
    projectId ? forscoreStore.getMeasureBoxes(projectId) : []
  );

  // Live Microphone Pitch Tracker
  const [micActive, setMicActive] = useState(false);
  const [micReading, setMicReading] = useState<PitchReading | null>(null);
  const micStopRef = useRef<(() => void) | null>(null);
  const tunerHzRef = useRef(442);

  const metronomeOnlyTimerRef = useRef<number | null>(null);
  const beatFlashTimerRef = useRef<number | null>(null);
  const tapTimesRef = useRef<number[]>([]);
  const metronomeVisualOnRef = useRef(true);
  const midiOutIdRef = useRef('');
  const sentMidiStateRef = useRef<Map<string, { program: number; vol: number }>>(new Map());
  const playbackRollTimerRef = useRef<number | null>(null);

  // Measure Jump
  const [showMeasureJump, setShowMeasureJump] = useState(false);
  const [measureJumpInput, setMeasureJumpInput] = useState('1');

  // Stift-Annotationen, Ebenen, Stempel & Sprunglinks (normalized 0..1000)
  const [drawTool, setDrawTool] = useState<
    'off' | 'red' | 'blue' | 'highlight' | 'stamp' | 'text' | 'link' | 'eraser'
  >('off');
  const [layers, setLayers] = useState<AnnotationLayer[]>(() =>
    projectId
      ? forscoreStore.getLayers(projectId)
      : DEFAULT_ANNOTATION_LAYERS.map((l) => ({ ...l }))
  );
  const [activeLayer, setActiveLayer] = useState<number>(1);
  const [showLayerPanel, setShowLayerPanel] = useState(false);
  const [pendingDeleteLayerId, setPendingDeleteLayerId] = useState<number | null>(null);
  const undoStackRef = useRef<Array<{ kind: 'stroke' | 'stamp' | 'link'; id: string }>>([]);
  const isLayerVisible = (layerId?: number) =>
    layers.find((l) => l.id === (layerId ?? 1))?.visible ?? true;
  const activeLayerName =
    layers.find((l) => l.id === activeLayer)?.name ?? `Ebene ${activeLayer}`;
  const [activeStampText, setActiveStampText] = useState<string>('mf');
  const [customTextInput, setCustomTextInput] = useState<string>('Achtung!');
  const [linkTargetPage, setLinkTargetPage] = useState<number>(1);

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
  const [stamps, setStamps] = useState<AnnotationStamp[]>(() =>
    projectId ? forscoreStore.getStamps(projectId) : []
  );
  const [jumpLinks, setJumpLinks] = useState<ScoreJumpLink[]>(() =>
    projectId ? forscoreStore.getJumpLinks(projectId) : []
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
    metronomeVisualOnRef.current = metronomeVisualOn;
  }, [metronomeVisualOn]);

  useEffect(() => {
    tunerHzRef.current = tunerHz;
  }, [tunerHz]);

  useEffect(() => {
    practiceTargetStaffKeyRef.current = practiceTargetStaffKey;
  }, [practiceTargetStaffKey]);

  useEffect(() => {
    setMeasureBoxes(projectId ? forscoreStore.getMeasureBoxes(projectId) : []);
  }, [projectId, cacheKey]);

  useEffect(() => {
    return () => {
      micStopRef.current?.();
      micStopRef.current = null;
    };
  }, []);

  useEffect(() => {
    midiOutIdRef.current = selectedMidiOutId;
    sentMidiStateRef.current.clear();
  }, [selectedMidiOutId]);

  useEffect(() => {
    onDirtyChange?.(unsavedXmlDirty);
    if (!unsavedXmlDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [onDirtyChange, unsavedXmlDirty]);

  useEffect(() => {
    setTransposeSemitones(0);
    setEmphasizedStaffKey(null);
    setPracticeTargetStaffKey(null);
    setShowNoteFix(false);
    setSelectedNoteIdx(null);
    setDrawTool('off');
    setActiveStroke(null);
    setHalfPageSplit(false);
    setDraftXml(null);
    setUnsavedXmlDirty(false);
    onDirtyChange?.(false);
    {
      const nextLayers = projectId
        ? forscoreStore.getLayers(projectId)
        : DEFAULT_ANNOTATION_LAYERS.map((l) => ({ ...l }));
      setLayers(nextLayers);
      setActiveLayer(nextLayers[0]?.id ?? 1);
      setShowLayerPanel(false);
      setPendingDeleteLayerId(null);
      undoStackRef.current = [];
    }
    setAnnotations(projectId ? forscoreStore.getAnnotations(projectId) : []);
    setStamps(projectId ? forscoreStore.getStamps(projectId) : []);
    setJumpLinks(projectId ? forscoreStore.getJumpLinks(projectId) : []);
  }, [projectId]);

  useEffect(() => {
    const maxIdx = Math.max(0, originalPages.length - 1);
    setScanPageIdx(Math.max(0, Math.min(maxIdx, initialScanPageIdx)));
    setHalfPageSplit(false);
  }, [projectId, initialScanPageIdx, originalPages.length]);

  useEffect(() => {
    const audible = new Set<number>();
    const audioMap = new Map<
      number,
      {
        instrument: InstrumentId;
        volume: number;
        midiChannel: number;
        midiOutputId: string;
        muted: boolean;
        color: string;
      }
    >();
    staffTracks.forEach((tr, idx) => {
      audioMap.set(tr.staffKey, {
        instrument: tr.instrument,
        volume: tr.volume,
        midiChannel: tr.midiChannel,
        midiOutputId: tr.midiOutputId,
        muted: tr.muted,
        color: VOICE_COLORS[idx % VOICE_COLORS.length],
      });
      if (tr.visible && !tr.muted) {
        audible.add(tr.staffKey);
      }
    });
    audibleStaffKeysRef.current = audible;
    staffAudioRef.current = audioMap;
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
        setFsChromeVisible(true);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [isFullscreen]);

  const toggleFullscreen = async () => {
    const next = !isFullscreen;
    setIsFullscreen(next);
    setFsChromeVisible(!next);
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
    if (metronomeVisualOnRef.current) {
      if (beatFlashTimerRef.current !== null) {
        window.clearTimeout(beatFlashTimerRef.current);
      }
      setBeatFlash(accent ? 'accent' : 'beat');
      beatFlashTimerRef.current = window.setTimeout(() => {
        setBeatFlash(null);
        beatFlashTimerRef.current = null;
      }, 130);
    }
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

  const stopMetronomeOnly = useCallback(() => {
    if (metronomeOnlyTimerRef.current !== null) {
      window.clearTimeout(metronomeOnlyTimerRef.current);
      metronomeOnlyTimerRef.current = null;
    }
    setMetronomeOnlyRunning(false);
  }, []);

  const toggleMetronomeOnly = useCallback(() => {
    if (metronomeOnlyRunning) {
      stopMetronomeOnly();
      return;
    }
    stopMetronomeOnly();
    setMetronomeOnlyRunning(true);
    let beat = 0;
    const tick = () => {
      const bpb = Math.max(1, beatsPerMeasureRef.current);
      playMetronomeClick(beat % bpb === 0);
      beat += 1;
      const intervalMs = Math.max(240, Math.round((60 / bpmRef.current) * 1000));
      metronomeOnlyTimerRef.current = window.setTimeout(tick, intervalMs);
    };
    tick();
  }, [metronomeOnlyRunning, playMetronomeClick, stopMetronomeOnly]);

  const handleTapTempo = () => {
    const now = performance.now();
    const recent = tapTimesRef.current.filter((t) => now - t < 2400);
    recent.push(now);
    if (recent.length > 5) recent.shift();
    tapTimesRef.current = recent;
    if (recent.length >= 2) {
      let sum = 0;
      for (let i = 1; i < recent.length; i++) sum += recent[i] - recent[i - 1];
      const avgMs = sum / (recent.length - 1);
      const nextBpm = Math.max(40, Math.min(220, Math.round(60000 / avgMs)));
      setBpm(nextBpm);
    }
  };

  const toggleMicPitchTracker = async () => {
    if (micActive) {
      micStopRef.current?.();
      micStopRef.current = null;
      setMicActive(false);
      setMicReading(null);
      return;
    }
    setError(null);
    setMicActive(true);
    const stop = await startMicPitchTracker(
      tunerHzRef,
      (reading) => setMicReading(reading),
      (errMsg) => {
        setError(errMsg);
        setMicActive(false);
        setMicReading(null);
      }
    );
    micStopRef.current = stop;
  };

  useEffect(() => {
    return () => {
      stopMetronomeOnly();
      if (beatFlashTimerRef.current !== null) window.clearTimeout(beatFlashTimerRef.current);
    };
  }, [stopMetronomeOnly]);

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

  const toggleTuner = (hzOverride?: 440 | 442 | 443, midiOverride?: number) => {
    const nextHz = hzOverride ?? tunerHz;
    const nextMidi = midiOverride ?? pitchPipeNote;
    if (hzOverride) setTunerHz(hzOverride);
    if (midiOverride !== undefined) setPitchPipeNote(midiOverride);
    const targetFreq = nextHz * Math.pow(2, (nextMidi - 69) / 12);

    if (tunerActive && hzOverride === undefined && midiOverride === undefined) {
      stopTuner();
      return;
    }
    if (tunerActive && midiOverride !== undefined && midiOverride === pitchPipeNote && !hzOverride) {
      stopTuner();
      return;
    }
    if (tunerActive && tunerOscRef.current) {
      tunerOscRef.current.frequency.setTargetAtTime(targetFreq, getOrCreateAudioCtx().currentTime, 0.01);
      return;
    }
    try {
      stopTuner();
      const ctx = getOrCreateAudioCtx();
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(targetFreq, ctx.currentTime);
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
    setActivePlaybackNotes([]);
    setActiveTargetNotes([]);
    if (playbackRollTimerRef.current !== null) {
      window.clearTimeout(playbackRollTimerRef.current);
      playbackRollTimerRef.current = null;
    }
    const outIds = new Set<string>();
    if (midiOutIdRef.current) outIds.add(midiOutIdRef.current);
    staffAudioRef.current.forEach((cfg) => {
      if (cfg.midiOutputId) outIds.add(cfg.midiOutputId);
    });
    outIds.forEach((id) => sendMidiAllNotesOff(id));
    try {
      soundfontRef.current?.stop();
    } catch {
      // ignore
    }
    soundfontsMapRef.current.forEach((sf) => {
      try {
        sf.stop();
      } catch {
        // ignore
      }
    });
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
        committedXmlRef.current = xmlText;
        setDraftXml(null);
        setUnsavedXmlDirty(false);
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
              instrument: guessDefaultInstrumentForLabel(label, instrument),
              volume: 1.0,
              midiChannel: (discoveredTracks.length % 16) + 1,
              midiOutputId: '',
            });
          });
        });
        const sameScore = tracksCacheKeyRef.current === cacheKey;
        tracksCacheKeyRef.current = cacheKey;
        setStaffTracks((prev) => {
          const merged =
            sameScore && prev.length === discoveredTracks.length
              ? discoveredTracks.map((tr) => {
                  const existing = prev.find((p) => p.staffKey === tr.staffKey);
                  return existing
                    ? {
                        ...tr,
                        visible: existing.visible,
                        muted: existing.muted,
                        instrument: existing.instrument,
                        volume: existing.volume,
                        midiChannel: existing.midiChannel,
                        midiOutputId: existing.midiOutputId,
                      }
                    : tr;
                })
              : discoveredTracks;
          audibleStaffKeysRef.current = new Set(
            merged.filter((t) => t.visible && !t.muted).map((t) => t.staffKey)
          );
          return merged;
        });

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

  const ensureInstrumentLoaded = async (instId: InstrumentId): Promise<Soundfont | null> => {
    if (!audioCtxRef.current) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtxRef.current = new AudioCtx();
    }
    if (audioCtxRef.current.state === 'suspended') {
      await audioCtxRef.current.resume();
    }

    const cached = soundfontsMapRef.current.get(instId);
    if (cached) {
      soundfontRef.current = cached;
      loadedInstRef.current = instId;
      return cached;
    }

    setAudioLoading(true);
    try {
      const sf = new Soundfont(audioCtxRef.current, {
        instrument: instId,
        kit: 'FluidR3_GM',
      });
      await sf.load;
      soundfontsMapRef.current.set(instId, sf);
      soundfontRef.current = sf;
      loadedInstRef.current = instId;
      return sf;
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
      return null;
    } finally {
      setAudioLoading(false);
    }
  };

  const ensurePlaybackInstrumentsLoaded = async () => {
    if (staffTracks.length >= 2) {
      const needed = Array.from(
        new Set(
          staffTracks
            .filter((t) => t.visible && !t.muted && t.volume > 0.005)
            .map((t) => t.instrument)
        )
      );
      if (needed.length > 0) {
        for (const instId of needed) {
          await ensureInstrumentLoaded(instId);
        }
        return;
      }
    }
    await ensureInstrumentLoaded(instrument);
  };

  const triggerStepNotes = (notes: StepNote[]) => {
    const audible = audibleStaffKeysRef.current;
    const activeNotes =
      audible.size > 0 || staffTracks.length > 0
        ? notes.filter((n) => audible.has(n.staffKey))
        : notes;

    const targetKey = practiceTargetStaffKeyRef.current;
    const anyMuted = Array.from(staffAudioRef.current.values()).some((v) => v.muted);
    const targetNotesForPractice =
      targetKey !== null
        ? notes.filter((n) => n.staffKey === targetKey)
        : anyMuted
          ? notes.filter((n) => staffAudioRef.current.get(n.staffKey)?.muted)
          : activeNotes;
    const targetMidis = targetNotesForPractice.map((n) => n.midi);

    if (activeNotes.length === 0 && targetMidis.length === 0) return;

    const emphKey = emphasizedStaffKeyRef.current;
    const secPerBeat = 60 / bpmRef.current;
    const multiVoice = staffAudioRef.current.size >= 2;
    const rollKeys: PlaybackKeyHighlight[] = [];
    let maxDurMs = 150;

    if (audioCtxRef.current && (soundfontsMapRef.current.size > 0 || soundfontRef.current)) {
      const now = audioCtxRef.current.currentTime;
      for (const n of activeNotes) {
        const cfg = staffAudioRef.current.get(n.staffKey);
        const trackVol = cfg?.volume ?? 1;
        if (trackVol <= 0.005) continue;
        const sf =
          (multiVoice && cfg?.instrument
            ? soundfontsMapRef.current.get(cfg.instrument)
            : undefined) ?? soundfontRef.current;
        const baseVel = emphKey === null ? n.velocity : n.staffKey === emphKey ? 115 : 34;
        const vel = Math.max(1, Math.min(127, Math.round(baseVel * trackVol)));
        const durSec = Math.max(0.08, n.durationBeats * secPerBeat);
        maxDurMs = Math.max(maxDurMs, Math.min(1600, Math.round(durSec * 1000)));
        rollKeys.push({ midi: n.midi, color: cfg?.color ?? '#38bdf8' });
        if (sf) {
          sf.start({
            note: n.midi,
            velocity: vel,
            time: now,
            duration: durSec,
          });
        }
      }
    } else if (fallbackSynthRef.current) {
      for (const n of activeNotes) {
        const cfg = staffAudioRef.current.get(n.staffKey);
        const trackVol = cfg?.volume ?? 1;
        if (trackVol <= 0.005) continue;
        const freq = Tone.Frequency(n.midi, 'midi').toFrequency();
        const baseVel = emphKey === null ? 0.75 : n.staffKey === emphKey ? 0.95 : 0.25;
        const vel = Math.max(0.02, Math.min(1, baseVel * trackVol));
        const durSec = Math.max(0.08, n.durationBeats * secPerBeat);
        maxDurMs = Math.max(maxDurMs, Math.min(1600, Math.round(durSec * 1000)));
        rollKeys.push({ midi: n.midi, color: cfg?.color ?? '#38bdf8' });
        fallbackSynthRef.current.triggerAttackRelease(freq, durSec, undefined, vel);
      }
    }

    // MIDI Out per voice (supports routing Piano -> App 1, Cello -> App 2, Vocal -> App 3)
    for (const n of activeNotes) {
      const cfg = staffAudioRef.current.get(n.staffKey);
      const outId = cfg?.midiOutputId || midiOutIdRef.current;
      if (!outId) continue;
      const trackVol = cfg?.volume ?? 1;
      if (trackVol <= 0.005) continue;
      const ch = cfg?.midiChannel ?? 1;
      const instKey = multiVoice && cfg?.instrument ? cfg.instrument : instrument;
      const program = GM_PROGRAM_BY_INSTRUMENT[instKey] ?? 0;
      const stateKey = `${outId}:${ch}`;
      const prevSent = sentMidiStateRef.current.get(stateKey);
      if (!prevSent || prevSent.program !== program) {
        sendMidiProgramChange(outId, ch, program);
      }
      if (!prevSent || Math.abs(prevSent.vol - trackVol) > 0.02) {
        sendMidiVolume(outId, ch, trackVol);
      }
      sentMidiStateRef.current.set(stateKey, { program, vol: trackVol });
      const baseVel = emphKey === null ? n.velocity : n.staffKey === emphKey ? 115 : 34;
      const vel = Math.max(1, Math.min(127, Math.round(baseVel * trackVol)));
      sendMidiNoteOn(outId, ch, n.midi, vel);
      const durMs = Math.max(60, Math.round(n.durationBeats * secPerBeat * 1000));
      maxDurMs = Math.max(maxDurMs, Math.min(1600, durMs));
      window.setTimeout(() => sendMidiNoteOff(outId, ch, n.midi), durMs);
    }

    if (rollKeys.length > 0 || targetMidis.length > 0) {
      setActivePlaybackNotes(rollKeys);
      setActiveTargetNotes(targetMidis);
      if (playbackRollTimerRef.current !== null) {
        window.clearTimeout(playbackRollTimerRef.current);
      }
      playbackRollTimerRef.current = window.setTimeout(() => {
        setActivePlaybackNotes([]);
        setActiveTargetNotes([]);
        playbackRollTimerRef.current = null;
      }, maxDurMs);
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
        if (!tr.visible || tr.muted || tr.volume <= 0.005) {
          gains.set(tr.staffKey, 0);
        } else if (emphasizedStaffKey !== null) {
          gains.set(tr.staffKey, (tr.staffKey === emphasizedStaffKey ? 1.0 : 0.34) * tr.volume);
        } else {
          gains.set(tr.staffKey, tr.volume);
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

  const handleSetTrackInstrument = (staffKey: number, nextInst: InstrumentId) => {
    setStaffTracks((prev) =>
      prev.map((t) => (t.staffKey === staffKey ? { ...t, instrument: nextInst } : t))
    );
    if (playingRef.current) {
      void ensureInstrumentLoaded(nextInst);
    }
  };

  const handleSetTrackVolume = (staffKey: number, nextVol: number) => {
    const clamped = Math.max(0, Math.min(1, nextVol));
    setStaffTracks((prev) =>
      prev.map((t) => (t.staffKey === staffKey ? { ...t, volume: clamped } : t))
    );
  };

  const handleSetTrackMidiChannel = (staffKey: number, nextCh: number) => {
    const clamped = Math.max(1, Math.min(16, Math.round(nextCh)));
    setStaffTracks((prev) =>
      prev.map((t) => (t.staffKey === staffKey ? { ...t, midiChannel: clamped } : t))
    );
  };

  const handleSetTrackMidiOutput = (staffKey: number, outId: string) => {
    setStaffTracks((prev) =>
      prev.map((t) => (t.staffKey === staffKey ? { ...t, midiOutputId: outId } : t))
    );
  };

  const handleTogglePracticeVoice = (staffKey: number) => {
    if (practiceTargetStaffKey === staffKey) {
      setPracticeTargetStaffKey(null);
      setStaffTracks((prev) =>
        prev.map((t) => (t.staffKey === staffKey ? { ...t, muted: false } : t))
      );
      return;
    }
    setPracticeTargetStaffKey(staffKey);
    setStaffTracks((prev) =>
      prev.map((t) =>
        t.staffKey === staffKey ? { ...t, visible: true, muted: true } : { ...t, muted: false }
      )
    );
    if (!micActive) {
      void toggleMicPitchTracker();
    }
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

    if (stepsRef.current.length === 0) {
      setError('Keine abspielbaren Noten in der Partitur gefunden.');
      return;
    }

    setError(null);
    stopMetronomeOnly();
    await ensurePlaybackInstrumentsLoaded();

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
      const bpb = Math.max(2, beatsPerMeasureRef.current);
      const totalCount = bpb * countInBars;
      let beat = 1;
      setCountInBeat(1);
      playMetronomeClick(true);
      const stepMs = Math.round((60 / bpmRef.current) * 1000);
      const tickCountIn = () => {
        beat += 1;
        if (beat <= totalCount) {
          setCountInBeat(beat);
          playMetronomeClick((beat - 1) % bpb === 0);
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
    countInBars,
    countInBeat,
    countInOn,
    displayMode,
    instrument,
    isPaused,
    isPlaying,
    moveOsmdCursorToStep,
    playMetronomeClick,
    scheduleNextStep,
    stopMetronomeOnly,
  ]);

  const goNextScanPage = useCallback(() => {
    if (originalPages.length <= 1) return;
    if (halfPageMode) {
      if (!halfPageSplit && scanPageIdx < originalPages.length - 1) {
        setHalfPageSplit(true);
      } else if (halfPageSplit && scanPageIdx < originalPages.length - 1) {
        setScanPageIdx((i) => Math.min(originalPages.length - 1, i + 1));
        setHalfPageSplit(false);
      }
    } else {
      setScanPageIdx((i) => Math.min(originalPages.length - 1, i + 1));
    }
  }, [halfPageMode, halfPageSplit, originalPages.length, scanPageIdx]);

  const goPrevScanPage = useCallback(() => {
    if (originalPages.length <= 1) return;
    if (halfPageMode && halfPageSplit) {
      setHalfPageSplit(false);
    } else if (scanPageIdx > 0) {
      setScanPageIdx((i) => Math.max(0, i - 1));
      setHalfPageSplit(halfPageMode);
    }
  }, [halfPageMode, halfPageSplit, originalPages.length, scanPageIdx]);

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
          goNextScanPage();
        } else if (scoreScrollRef.current) {
          const el = scoreScrollRef.current;
          el.scrollBy({ top: Math.round(el.clientHeight * 0.78), behavior: 'smooth' });
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        if (displayMode === 'scan' && originalPages.length > 1) {
          goPrevScanPage();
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
  }, [displayMode, goNextScanPage, goPrevScanPage, handlePlayPause, musicXmlUrl, originalPages.length]);

  const refreshMidiPorts = useCallback(async () => {
    const res = await requestMidiPorts();
    setMidiSupported(res.supported);
    setMidiInputs(res.inputs);
    setMidiOutputs(res.outputs);
    if (!selectedMidiInId && res.inputs.length > 0) setSelectedMidiInId(res.inputs[0].id);
    if (!selectedMidiOutId && res.outputs.length > 0) setSelectedMidiOutId(res.outputs[0].id);
  }, [selectedMidiInId, selectedMidiOutId]);

  useEffect(() => {
    void refreshMidiPorts();
  }, [refreshMidiPorts]);

  useEffect(() => {
    if (!selectedMidiInId) return;
    return subscribeMidiInput(selectedMidiInId, (ev: MidiEvent) => {
      if (ev.type === 'noteon') {
        setActiveMidiInNotes((prev) => (prev.includes(ev.data1) ? prev : [...prev, ev.data1]));
      } else if (ev.type === 'noteoff') {
        setActiveMidiInNotes((prev) => prev.filter((n) => n !== ev.data1));
      }

      if (learningMidiAction) {
        if (
          (ev.type === 'cc' && ev.data2 >= 64) ||
          ev.type === 'pc' ||
          ev.type === 'noteon'
        ) {
          const nextMap: MidiBindingsMap = {
            ...midiBindings,
            [learningMidiAction]: { type: ev.type, data1: ev.data1, channel: ev.channel },
          };
          setMidiBindings(nextMap);
          saveMidiBindings(nextMap);
          setLearningMidiAction(null);
        }
        return;
      }

      if (matchesMidiBinding(ev, midiBindings.next)) {
        if (displayMode === 'scan' && originalPages.length > 1) {
          goNextScanPage();
        } else if (scoreScrollRef.current) {
          const el = scoreScrollRef.current;
          el.scrollBy({ top: Math.round(el.clientHeight * 0.78), behavior: 'smooth' });
        }
      } else if (matchesMidiBinding(ev, midiBindings.prev)) {
        if (displayMode === 'scan' && originalPages.length > 1) {
          goPrevScanPage();
        } else if (scoreScrollRef.current) {
          const el = scoreScrollRef.current;
          el.scrollBy({ top: -Math.round(el.clientHeight * 0.78), behavior: 'smooth' });
        }
      } else if (matchesMidiBinding(ev, midiBindings.playPause) && musicXmlUrl && displayMode !== 'scan') {
        void handlePlayPause();
      }
    });
  }, [
    displayMode,
    goNextScanPage,
    goPrevScanPage,
    handlePlayPause,
    learningMidiAction,
    midiBindings,
    musicXmlUrl,
    originalPages.length,
    selectedMidiInId,
  ]);

  const rerenderXmlTextInOsmd = async (xmlText: string, anchorMeasure?: number) => {
    const osmd = osmdRef.current;
    if (!osmd) return;
    try {
      await osmd.load(sanitizeScoreXml(xmlText));
      if (transposeSemitones !== 0 && osmd.Sheet) {
        osmd.TransposeCalculator = new TransposeCalculator();
        osmd.Sheet.Transpose = transposeSemitones;
        osmd.updateGraphic();
      }
      osmd.zoom = zoom;
      osmd.render();
      const { steps, maxBeats, maxMeasure } = extractStepsFromOsmd(osmd);
      stepsRef.current = steps;
      totalBeatsRef.current = maxBeats;
      setTotalBeats(maxBeats);
      setStepCount(steps.length);
      setTotalMeasures(maxMeasure);
      if (anchorMeasure) {
        const idx = steps.findIndex((s) => s.measureNumber >= anchorMeasure);
        if (idx >= 0) {
          stepIndexRef.current = idx;
          setCurrentStepIdx(idx);
          setCurrentBeat(steps[idx].beat);
          setCurrentMeasure(steps[idx].measureNumber);
          moveOsmdCursorToStep(idx);
        }
      }
    } catch {
      // ignore transient OSMD load error
    }
  };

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
      const nextList = listMeasureNotesFromXml(updatedXml, fixMeasure);
      setFixNotes(nextList);
      if (action.kind === 'delete') {
        setSelectedNoteIdx(nextList.length > 0 ? Math.min(selectedNoteIdx, nextList.length - 1) : null);
      }
      setDraftXml(updatedXml);
      setUnsavedXmlDirty(true);
      await rerenderXmlTextInOsmd(updatedXml, fixMeasure);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Notenkorrektur fehlgeschlagen.');
    } finally {
      setSavingFix(false);
    }
  };

  const handleSaveDraftXml = async () => {
    if (!draftXml || !onSaveMusicXml || savingFix) return;
    setSavingFix(true);
    try {
      await onSaveMusicXml(draftXml);
      committedXmlRef.current = draftXml;
      setDraftXml(null);
      setUnsavedXmlDirty(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Noten konnten nicht gespeichert werden.');
    } finally {
      setSavingFix(false);
    }
  };

  const handleDiscardDraftXml = async () => {
    if (!committedXmlRef.current) return;
    const orig = committedXmlRef.current;
    rawXmlRef.current = orig;
    setDraftXml(null);
    setUnsavedXmlDirty(false);
    if (showNoteFix) {
      setFixNotes(listMeasureNotesFromXml(orig, fixMeasure));
    }
    await rerenderXmlTextInOsmd(orig, fixMeasure);
  };

  const playPreviewMidiKey = (midi: number) => {
    try {
      const sf = soundfontRef.current;
      if (sf && audioCtxRef.current) {
        if (audioCtxRef.current.state === 'suspended') void audioCtxRef.current.resume();
        sf.start({ note: midi, velocity: 95, time: audioCtxRef.current.currentTime, duration: 0.45 });
        return;
      }
      const ctx = getOrCreateAudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(tunerHz * Math.pow(2, (midi - 69) / 12), ctx.currentTime);
      gain.gain.setValueAtTime(0.001, ctx.currentTime);
      gain.gain.linearRampToValueAtTime(0.18, ctx.currentTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.4);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.42);
    } catch {
      // ignore
    }
  };

  // Pointer drawing handlers for normalized 0..1000 annotation overlay
  const toNormPoint = (e: React.PointerEvent<SVGSVGElement>): [number, number] => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1000, ((e.clientX - rect.left) / Math.max(1, rect.width)) * 1000));
    const y = Math.max(0, Math.min(1000, ((e.clientY - rect.top) / Math.max(1, rect.height)) * 1000));
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
  };

  const persistLayers = (next: AnnotationLayer[]) => {
    setLayers(next);
    if (projectId) forscoreStore.saveLayers(projectId, next);
  };

  const handleToggleLayerVisible = (layerId: number) => {
    persistLayers(layers.map((l) => (l.id === layerId ? { ...l, visible: !l.visible } : l)));
  };

  const handleShowAllLayers = () => {
    persistLayers(layers.map((l) => ({ ...l, visible: true })));
  };

  const handleRenameLayer = (layerId: number, name: string) => {
    persistLayers(layers.map((l) => (l.id === layerId ? { ...l, name: name.slice(0, 24) } : l)));
  };

  const handleCommitLayerName = (layerId: number) => {
    const target = layers.find((l) => l.id === layerId);
    if (target && !target.name.trim()) {
      handleRenameLayer(layerId, `Ebene ${layerId}`);
    }
  };

  const handleAddLayer = () => {
    if (layers.length >= MAX_ANNOTATION_LAYERS) return;
    const nextId = layers.reduce((m, l) => Math.max(m, l.id), 0) + 1;
    persistLayers([...layers, { id: nextId, name: `Ebene ${nextId}`, visible: true }]);
    setActiveLayer(nextId);
    setPendingDeleteLayerId(null);
  };

  const handleDeleteLayer = (layerId: number) => {
    if (layers.length <= 1) return;
    if (pendingDeleteLayerId !== layerId) {
      setPendingDeleteLayerId(layerId);
      return;
    }
    const nextLayers = layers.filter((l) => l.id !== layerId);
    persistLayers(nextLayers);
    const nextStrokes = annotations.filter((a) => (a.layer ?? 1) !== layerId);
    const nextStamps = stamps.filter((s) => s.layer !== layerId);
    setAnnotations(nextStrokes);
    setStamps(nextStamps);
    if (projectId) {
      forscoreStore.saveAnnotations(projectId, nextStrokes);
      forscoreStore.saveStamps(projectId, nextStamps);
    }
    if (activeLayer === layerId) setActiveLayer(nextLayers[0]?.id ?? 1);
    setPendingDeleteLayerId(null);
  };

  const eraseNearbyStrokes = (pt: [number, number]) => {
    const [px, py] = pt;
    setAnnotations((prev) => {
      const next = prev.filter(
        (st) =>
          (st.layer ?? 1) !== activeLayer ||
          !st.points.some(([x, y]) => Math.hypot(x - px, y - py) < 22)
      );
      if (next.length !== prev.length && projectId) {
        forscoreStore.saveAnnotations(projectId, next);
      }
      return next;
    });
    setStamps((prev) => {
      const next = prev.filter(
        (sm) => sm.layer !== activeLayer || Math.hypot(sm.x - px, sm.y - py) >= 30
      );
      if (next.length !== prev.length && projectId) {
        forscoreStore.saveStamps(projectId, next);
      }
      return next;
    });
    setJumpLinks((prev) => {
      const next = prev.filter(
        (lnk) => lnk.fromPage !== scanPageIdx || Math.hypot(lnk.x - px, lnk.y - py) >= 34
      );
      if (next.length !== prev.length && projectId) {
        forscoreStore.saveJumpLinks(projectId, next);
      }
      return next;
    });
  };

  const handleDrawPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (drawTool === 'off') return;
    e.stopPropagation();
    e.preventDefault();
    const pt = toNormPoint(e);
    if (drawTool !== 'eraser' && !isLayerVisible(activeLayer)) {
      persistLayers(layers.map((l) => (l.id === activeLayer ? { ...l, visible: true } : l)));
    }
    if (drawTool === 'eraser') {
      drawingPointerIdRef.current = e.pointerId;
      e.currentTarget.setPointerCapture(e.pointerId);
      eraseNearbyStrokes(pt);
      return;
    }
    if (drawTool === 'stamp' || drawTool === 'text') {
      const textVal = drawTool === 'stamp' ? activeStampText : customTextInput.trim() || 'Text';
      const nextStamp: AnnotationStamp = {
        id: `sm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        layer: activeLayer,
        x: pt[0],
        y: pt[1],
        text: textVal,
        color: '#ef4444',
        size: drawTool === 'stamp' ? 28 : 22,
        ...(displayMode !== 'scan' && musicXmlUrl ? { measure: currentMeasure } : {}),
      };
      setStamps((prev) => {
        const next = [...prev, nextStamp];
        if (projectId) forscoreStore.saveStamps(projectId, next);
        return next;
      });
      undoStackRef.current.push({ kind: 'stamp', id: nextStamp.id });
      return;
    }
    if (drawTool === 'link') {
      const clampedTargetIdx = Math.max(
        0,
        Math.min(Math.max(0, originalPages.length - 1), linkTargetPage - 1)
      );
      const nextLink: ScoreJumpLink = {
        id: `lk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        fromPage: scanPageIdx,
        targetPage: clampedTargetIdx,
        x: pt[0],
        y: pt[1],
        label: `→ S.${clampedTargetIdx + 1}`,
      };
      setJumpLinks((prev) => {
        const next = [...prev, nextLink];
        if (projectId) forscoreStore.saveJumpLinks(projectId, next);
        return next;
      });
      undoStackRef.current.push({ kind: 'link', id: nextLink.id });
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
      layer: activeLayer,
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
        undoStackRef.current.push({ kind: 'stroke', id: finalized.id });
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

  const activeScanMeasureBox: ScoreMeasureBox | null = (() => {
    if (!musicXmlUrl || totalMeasures <= 0) return null;
    const exact = measureBoxes.find((b) => b.measure === currentMeasure);
    if (exact) return exact;
    if (originalPages.length === 0) return null;
    const perPage = Math.max(1, Math.ceil(totalMeasures / originalPages.length));
    const pageIdx = Math.min(
      originalPages.length - 1,
      Math.max(0, Math.floor((currentMeasure - 1) / perPage))
    );
    const localM = Math.max(0, (currentMeasure - 1) % perPage);
    const row = Math.floor(localM / 4);
    const col = localM % 4;
    const rows = Math.max(3, Math.ceil(perPage / 4));
    return {
      pageIdx,
      measure: currentMeasure,
      x0: 0.08 + col * 0.21,
      y0: 0.1 + (row / rows) * 0.78,
      x1: 0.08 + (col + 1) * 0.21,
      y1: 0.1 + ((row + 0.85) / rows) * 0.78,
    };
  })();

  useEffect(() => {
    if (
      isPlaying &&
      displayMode === 'scan' &&
      activeScanMeasureBox &&
      activeScanMeasureBox.pageIdx !== scanPageIdx &&
      activeScanMeasureBox.pageIdx < originalPages.length
    ) {
      setScanPageIdx(activeScanMeasureBox.pageIdx);
      setHalfPageSplit(false);
    }
  }, [activeScanMeasureBox, displayMode, isPlaying, originalPages.length, scanPageIdx]);

  const pitchCompareSet =
    activeTargetNotes.length > 0 ? activeTargetNotes : activePlaybackNotes.map((p) => p.midi);
  const micMatchesPlayback =
    !!micReading &&
    pitchCompareSet.some((m) => ((m % 12) + 12) % 12 === ((micReading.midi % 12) + 12) % 12);

  const practiceVoiceLabel =
    practiceTargetStaffKey !== null
      ? staffTracks.find((t) => t.staffKey === practiceTargetStaffKey)?.label
      : staffTracks.find((t) => t.muted)?.label;

  return (
    <div
      ref={stageRef}
      className={`practice-stage ${isFullscreen ? 'is-fullscreen' : ''} ${
        isFullscreen && !fsChromeVisible ? 'fs-chrome-hidden' : ''
      }`}
    >
      {beatFlash && (
        <div
          className={`metronome-flash-frame ${beatFlash === 'accent' ? 'is-accent' : ''}`}
          style={{ borderColor: metronomeVisualColor }}
          aria-hidden="true"
        />
      )}
      {isFullscreen && !fsChromeVisible && (
        <div className="fs-floating-toggle">
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={() => setFsChromeVisible(true)}
            title="Menüleisten im Vollbild einblenden"
          >
            <SlidersHorizontal size={13} /> Menü
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={() => void toggleFullscreen()}
            title="Vollbild beenden"
          >
            <Minimize2 size={13} />
          </button>
        </div>
      )}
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
                title="Fingersätze, Stempel, Text, Sprunglinks & Markierungen ins Blatt zeichnen"
              >
                <PenTool size={14} />
                {annotations.length + stamps.length > 0 && (
                  <span className="tiny">{annotations.length + stamps.length}</span>
                )}
              </button>
            )}
            {projectId && drawTool === 'off' && annotations.length + stamps.length > 0 && (
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${
                  showLayerPanel || layers.some((l) => !l.visible) ? 'active-chip' : ''
                }`}
                onClick={() => setShowLayerPanel((v) => !v)}
                title="Annotations-Ebenen ein-/ausblenden"
              >
                {layers.some((l) => !l.visible) ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            )}

            {musicXmlUrl && displayMode !== 'scan' && (
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${showKeyboardRoll ? 'active-chip' : ''}`}
                onClick={() => setShowKeyboardRoll((v) => !v)}
                title="Einblendbare Klaviatur (Playback & MIDI-In)"
              >
                <Piano size={14} />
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
            <button
              type="button"
              className={`btn btn-secondary btn-xs ${micActive ? 'active-chip' : ''}`}
              onClick={() => void toggleMicPitchTracker()}
              title="Mikrofon Pitch-Tracking: prüft Stimmgenauigkeit live"
            >
              {micActive ? <Mic size={13} /> : <MicOff size={13} />}
              <span className="hide-sm tiny">Pitch</span>
            </button>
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
                className={`btn btn-secondary btn-xs ${showNoteFix || unsavedXmlDirty ? 'active-chip' : ''}`}
                onClick={() => {
                  if (showNoteFix && unsavedXmlDirty) {
                    if (!window.confirm('Ungespeicherte Notenänderungen verwerfen?')) return;
                    void handleDiscardDraftXml();
                    setShowNoteFix(false);
                    return;
                  }
                  const next = !showNoteFix;
                  if (next) {
                    setFixMeasure(currentMeasure);
                    setSelectedNoteIdx(0);
                    seekToMeasure(currentMeasure);
                    setShowAudioSettings(false);
                    setShowVoiceMixer(false);
                  }
                  setShowNoteFix(next);
                }}
                title="Erkannte Noten im Takt korrigieren (Änderungen vor Speichern prüfen)"
              >
                <Wrench size={13} />
                <span className="hide-xs tiny">
                  Korrektur{unsavedXmlDirty ? ' •' : ''}
                </span>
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

        {/* Collapsible Voice / Hand Mixer (Overlay Widget: Hide, Mute, Mic-Practice, MIDI Route, Instrument, Volume) */}
        {musicXmlUrl && displayMode !== 'scan' && showVoiceMixer && staffTracks.length >= 2 && (
          <div className="voice-mixer-drawer studio-overlay-sheet">
            <div className="row between gap-1">
              <strong className="tiny row gap-1">
                <Layers size={13} className="text-sky" /> Stimmen-Mixer &amp; Routing
              </strong>
              <button
                type="button"
                className="btn-icon"
                onClick={() => setShowVoiceMixer(false)}
                title="Mixer schließen"
              >
                <X size={14} />
              </button>
            </div>
            <div className="voice-mixer-list">
              {staffTracks.map((tr) => {
                const visibleCount = staffTracks.filter((x) => x.visible).length;
                const isLastVisible = tr.visible && visibleCount <= 1;
                const isSolo =
                  tr.visible &&
                  !tr.muted &&
                  staffTracks.every((x) => x.staffKey === tr.staffKey || x.muted || !x.visible);
                const isEmph = emphasizedStaffKey === tr.staffKey;
                const isPracticeMic = practiceTargetStaffKey === tr.staffKey;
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
                      className={`voice-pill-btn ${isPracticeMic ? 'solo-on' : ''}`}
                      onClick={() => handleTogglePracticeVoice(tr.staffKey)}
                      title={`Stimme „${tr.label}“ stummschalten & per Mikrofon üben`}
                    >
                      <Mic size={12} />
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
                    <select
                      className="voice-inst-select"
                      value={tr.instrument}
                      onChange={(e) =>
                        handleSetTrackInstrument(tr.staffKey, e.target.value as InstrumentId)
                      }
                      title={`Klang-Instrument für ${tr.label}`}
                    >
                      {INSTRUMENT_GROUPS.map((grp) => (
                        <optgroup key={grp.group} label={grp.group}>
                          {grp.items.map((it) => (
                            <option key={it.id} value={it.id}>
                              {it.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    <input
                      type="range"
                      className="voice-vol-slider"
                      min={0}
                      max={100}
                      value={Math.round(tr.volume * 100)}
                      disabled={!tr.visible || tr.muted}
                      onChange={(e) =>
                        handleSetTrackVolume(tr.staffKey, parseInt(e.target.value, 10) / 100)
                      }
                      title={`Lautstärke ${tr.label}: ${Math.round(tr.volume * 100)}%`}
                    />
                    {midiSupported && (selectedMidiOutId || midiOutputs.length > 0) && (
                      <>
                        {midiOutputs.length > 0 && (
                          <select
                            className="voice-midi-out-select"
                            value={tr.midiOutputId}
                            onChange={(e) => handleSetTrackMidiOutput(tr.staffKey, e.target.value)}
                            title={`Eigenes MIDI-Out-Ziel für ${tr.label} (z. B. andere App)`}
                          >
                            <option value="">Out: Std</option>
                            {midiOutputs.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        )}
                        <select
                          className="voice-ch-select"
                          value={tr.midiChannel}
                          onChange={(e) =>
                            handleSetTrackMidiChannel(tr.staffKey, parseInt(e.target.value, 10))
                          }
                          title={`MIDI-Out Kanal für ${tr.label}`}
                        >
                          {Array.from({ length: 16 }, (_, ci) => ci + 1).map((ch) => (
                            <option key={ch} value={ch}>
                              Ch{ch}
                            </option>
                          ))}
                        </select>
                      </>
                    )}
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

        {/* Collapsible Row 3 Overlay: BPM, Tap-Tempo, Profi-Metronom, Stimmpfeife, Transposition, MIDI & Export */}
        {showAudioSettings && (
          <div className="audio-settings-drawer studio-overlay-sheet">
            <div className="row between gap-1" style={{ width: '100%' }}>
              <strong className="tiny row gap-1">
                <SlidersHorizontal size={13} className="text-sky" /> Studio, Metronom &amp; MIDI
              </strong>
              <button
                type="button"
                className="btn-icon"
                onClick={() => setShowAudioSettings(false)}
                title="Schließen"
              >
                <X size={14} />
              </button>
            </div>
            <div className="row gap-1 wrap">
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
              <button
                type="button"
                className="ab-btn set"
                onClick={handleTapTempo}
                title="Mehrmals im Takt tippen, um Tempo zu übernehmen (Tap-Tempo)"
              >
                Tap
              </button>
            </div>

            {musicXmlUrl && displayMode !== 'scan' && (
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
            )}

            <div className="row gap-1 wrap">
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${metronomeOn ? 'active-chip' : ''}`}
                onClick={() => setMetronomeOn((v) => !v)}
                title="Metronom-Klick beim Abspielen"
              >
                <Timer size={13} /> Beim Play
              </button>
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${metronomeOnlyRunning ? 'active-chip' : ''}`}
                onClick={toggleMetronomeOnly}
                title="Metronom eigenständig ohne Musikwiedergabe starten/stoppen"
              >
                <Timer size={13} /> {metronomeOnlyRunning ? 'Metronom AN' : 'Metronom-Only'}
              </button>
              <button
                type="button"
                className={`ab-btn ${metronomeVisualOn ? 'loop-on' : ''}`}
                onClick={() => setMetronomeVisualOn((v) => !v)}
                title="Bildschirmrahmen passend zum Schlag blinken lassen"
              >
                Blitz
              </button>
              {metronomeVisualOn && (
                <div className="row" style={{ gap: 3 }} title="Blink-Farbe wählen">
                  {METRONOME_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setMetronomeVisualColor(c)}
                      style={{
                        width: 14,
                        height: 14,
                        borderRadius: '50%',
                        backgroundColor: c,
                        border:
                          metronomeVisualColor === c
                            ? '2px solid #fff'
                            : '1px solid rgba(255,255,255,0.25)',
                        cursor: 'pointer',
                      }}
                      aria-label={`Metronomfarbe ${c}`}
                    />
                  ))}
                </div>
              )}
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${countInOn ? 'active-chip' : ''}`}
                onClick={() => setCountInOn((v) => !v)}
                title="Vorzähler vor dem Abspielen"
              >
                Vorzähler
              </button>
              {countInOn && (
                <button
                  type="button"
                  className="ab-btn set"
                  onClick={() => setCountInBars((b) => (b === 1 ? 2 : 1))}
                  title="Anzahl Einzähltakte umschalten"
                >
                  {countInBars}T
                </button>
              )}
            </div>

            {/* Chor-Stimmpfeife (12-Ton chromatisch + Kammerton A) */}
            <div className="tuner-group" title="Chor-Stimmpfeife (kleine/eingestrichene Oktave)">
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${tunerActive ? 'active-chip' : ''}`}
                onClick={() => toggleTuner()}
              >
                <Radio size={13} /> {tunerActive ? 'Pfeife AUS' : 'Stimmpfeife'}
              </button>
              {([440, 442, 443] as const).map((hz) => (
                <button
                  key={hz}
                  type="button"
                  className={`ab-btn ${tunerHz === hz ? 'set' : ''}`}
                  onClick={() => toggleTuner(hz)}
                  title={`Kammerton A auf ${hz} Hz setzen`}
                >
                  {hz}
                </button>
              ))}
              <div className="pitch-pipe-grid">
                {PITCH_PIPE_NOTES.map((pn) => (
                  <button
                    key={pn.midi}
                    type="button"
                    className={`pitch-pipe-key ${pn.sharp ? 'is-sharp' : ''} ${
                      tunerActive && pitchPipeNote === pn.midi ? 'active' : ''
                    }`}
                    onClick={() => toggleTuner(undefined, pn.midi)}
                    title={`Ton ${pn.label} anblasen`}
                  >
                    {pn.label}
                  </button>
                ))}
              </div>
            </div>

            {/* MIDI-Blättern & MIDI-Out (Android/Desktop Web MIDI; iOS CoreMIDI-ready) */}
            <div className="midi-settings-block">
              <div className="row gap-1 wrap">
                <span className="tiny muted row gap-1">
                  <Cable size={13} /> MIDI
                </span>
                <button
                  type="button"
                  className="ab-btn"
                  onClick={() => void refreshMidiPorts()}
                  title="Verbundene MIDI-Geräte neu einlesen"
                >
                  Suchen
                </button>
                {!midiSupported && (
                  <span className="tiny muted">
                    In dieser WebView nicht aktiv (iOS-CoreMIDI-Bridge vorbereitet).
                  </span>
                )}
              </div>
              {midiSupported && (
                <>
                  <div className="row gap-1 wrap">
                    <select
                      className="audio-select"
                      value={selectedMidiInId}
                      onChange={(e) => setSelectedMidiInId(e.target.value)}
                      title="MIDI-Eingang (Pedal / E-Piano)"
                    >
                      <option value="">MIDI-In: Aus</option>
                      {midiInputs.map((p) => (
                        <option key={p.id} value={p.id}>
                          In: {p.name}
                        </option>
                      ))}
                    </select>
                    <select
                      className="audio-select"
                      value={selectedMidiOutId}
                      onChange={(e) => setSelectedMidiOutId(e.target.value)}
                      title="MIDI-Ausgang (Klang-Ausgabe pro Stimme)"
                    >
                      <option value="">MIDI-Out: Aus</option>
                      {midiOutputs.map((p) => (
                        <option key={p.id} value={p.id}>
                          Out: {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {selectedMidiInId && (
                    <div className="row gap-1 wrap">
                      {(
                        [
                          { id: 'prev', label: 'Zurück' },
                          { id: 'next', label: 'Weiter' },
                          { id: 'playPause', label: 'Play/Pause' },
                        ] as const
                      ).map((act) => (
                        <button
                          key={act.id}
                          type="button"
                          className={`ab-btn ${
                            learningMidiAction === act.id
                              ? 'loop-on'
                              : midiBindings[act.id]
                                ? 'set'
                                : ''
                          }`}
                          onClick={() =>
                            setLearningMidiAction((cur) => (cur === act.id ? null : act.id))
                          }
                          title="Antippen & danach MIDI-Taste/Pedal drücken zum Anlernen"
                        >
                          {learningMidiAction === act.id
                            ? `${act.label}: Taste drücken…`
                            : `${act.label}: ${formatMidiBinding(midiBindings[act.id])}`}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            {musicXmlUrl && displayMode !== 'scan' && (
              <>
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
              </>
            )}
          </div>
        )}

        {/* 1-Click OMR Measure Note Correction Drawer */}
        {musicXmlUrl && displayMode !== 'scan' && showNoteFix && onSaveMusicXml && (
          <div className="note-fix-drawer studio-overlay-sheet">
            <div className="row between wrap gap-1">
              <div className="row gap-1">
                <button
                  type="button"
                  className="btn-icon"
                  disabled={fixMeasure <= 1 || savingFix}
                  onClick={() => {
                    const nextM = Math.max(1, fixMeasure - 1);
                    setFixMeasure(nextM);
                    setSelectedNoteIdx(0);
                    seekToMeasure(nextM);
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
                    const nextM = Math.min(Math.max(1, totalMeasures), fixMeasure + 1);
                    setFixMeasure(nextM);
                    setSelectedNoteIdx(0);
                    seekToMeasure(nextM);
                  }}
                >
                  <ChevronRight size={14} />
                </button>
              </div>
              <div className="row gap-1 wrap">
                {unsavedXmlDirty && (
                  <>
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      disabled={savingFix}
                      onClick={() => void handleSaveDraftXml()}
                      title="Änderungen am MusicXML dauerhaft speichern"
                    >
                      <Save size={12} /> Speichern
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      disabled={savingFix}
                      onClick={() => void handleDiscardDraftXml()}
                      title="Alle ungespeicherten Notenänderungen verwerfen"
                    >
                      Verwerfen
                    </button>
                  </>
                )}
                <span className="tiny muted">Note antippen → korrigieren</span>
              </div>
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
                    onClick={() => {
                      setSelectedNoteIdx(n.index);
                      seekToMeasure(fixMeasure);
                    }}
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
                  onClick={() => void handleApplyNoteFix({ kind: 'toggleTie' })}
                  title="Haltebogen zur nächsten gleichen Note ein-/ausschalten"
                >
                  ⌢ Haltebogen
                </button>
                <button
                  type="button"
                  className="ab-btn"
                  disabled={savingFix}
                  onClick={() => void handleApplyNoteFix({ kind: 'toRest' })}
                  title="Note in Pause umwandeln"
                >
                  → Pause
                </button>
                <button
                  type="button"
                  className="ab-btn"
                  disabled={savingFix}
                  onClick={() => void handleApplyNoteFix({ kind: 'delete' })}
                  title="Ausgewählte Note löschen (bzw. Akkordton entfernen)"
                >
                  <Trash2 size={11} /> Löschen
                </button>
              </div>
            )}
          </div>
        )}

        {/* Stift-Annotation, Ebenen, Stempel & Sprunglinks Toolbar */}
        {drawTool !== 'off' && projectId && (
          <div className="annotation-bar studio-overlay-sheet">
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
                className={`btn btn-secondary btn-xs ${drawTool === 'stamp' ? 'active-chip' : ''}`}
                onClick={() => setDrawTool('stamp')}
              >
                <Stamp size={12} /> Stempel
              </button>
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${drawTool === 'text' ? 'active-chip' : ''}`}
                onClick={() => setDrawTool('text')}
              >
                <Type size={12} /> Text
              </button>
              {originalPages.length > 1 && displayMode === 'scan' && (
                <button
                  type="button"
                  className={`btn btn-secondary btn-xs ${drawTool === 'link' ? 'active-chip' : ''}`}
                  onClick={() => setDrawTool('link')}
                  title="Klickbaren Sprunglink (z. B. Da Capo / Coda) setzen"
                >
                  <Link2 size={12} /> Link
                </button>
              )}
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${drawTool === 'eraser' ? 'active-chip' : ''}`}
                onClick={() => setDrawTool('eraser')}
              >
                <Eraser size={12} /> Radierer
              </button>
              <span className="tiny muted">|</span>
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${showLayerPanel ? 'active-chip' : ''}`}
                onClick={() => setShowLayerPanel((v) => !v)}
                title="Ebenen verwalten: aktive Ebene wählen, ein-/ausblenden, umbenennen"
              >
                <Layers size={12} />
                <span className="truncate" style={{ maxWidth: 96 }}>
                  {activeLayerName}
                </span>
              </button>
            </div>

            {drawTool === 'stamp' && (
              <div className="stamp-palette">
                {STAMP_PRESETS.map((sym) => (
                  <button
                    key={sym}
                    type="button"
                    className={`ab-btn ${activeStampText === sym ? 'set' : ''}`}
                    onClick={() => setActiveStampText(sym)}
                  >
                    {sym}
                  </button>
                ))}
              </div>
            )}

            {drawTool === 'text' && (
              <div className="row gap-1 wrap">
                <input
                  type="text"
                  className="stamp-text-input"
                  value={customTextInput}
                  onChange={(e) => setCustomTextInput(e.target.value)}
                  placeholder="Text-Stempel…"
                  maxLength={32}
                />
                <span className="tiny muted">Tippen zum Platzieren</span>
              </div>
            )}

            {drawTool === 'link' && originalPages.length > 1 && (
              <div className="row gap-1 wrap">
                <span className="tiny muted">Zielseite:</span>
                <select
                  className="zoom-select"
                  value={linkTargetPage}
                  onChange={(e) => setLinkTargetPage(parseInt(e.target.value, 10))}
                >
                  {originalPages.map((p, idx) => (
                    <option key={p.id} value={idx + 1}>
                      Seite {idx + 1}
                    </option>
                  ))}
                </select>
                <span className="tiny muted">Auf Vorlage tippen</span>
              </div>
            )}

            <div className="row gap-1">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={annotations.length === 0 && stamps.length === 0 && jumpLinks.length === 0}
                onClick={() => {
                  // Undo in creation order (any layer) using the session undo stack
                  while (undoStackRef.current.length > 0) {
                    const last = undoStackRef.current.pop()!;
                    if (last.kind === 'stroke' && annotations.some((a) => a.id === last.id)) {
                      const next = annotations.filter((a) => a.id !== last.id);
                      setAnnotations(next);
                      forscoreStore.saveAnnotations(projectId, next);
                      return;
                    }
                    if (last.kind === 'stamp' && stamps.some((s) => s.id === last.id)) {
                      const next = stamps.filter((s) => s.id !== last.id);
                      setStamps(next);
                      forscoreStore.saveStamps(projectId, next);
                      return;
                    }
                    if (last.kind === 'link' && jumpLinks.some((l) => l.id === last.id)) {
                      const next = jumpLinks.filter((l) => l.id !== last.id);
                      setJumpLinks(next);
                      forscoreStore.saveJumpLinks(projectId, next);
                      return;
                    }
                  }
                  if (drawTool === 'link' && jumpLinks.length > 0) {
                    const next = jumpLinks.slice(0, -1);
                    setJumpLinks(next);
                    forscoreStore.saveJumpLinks(projectId, next);
                  } else if (
                    (drawTool === 'stamp' || drawTool === 'text' || annotations.length === 0) &&
                    stamps.length > 0
                  ) {
                    const next = stamps.slice(0, -1);
                    setStamps(next);
                    forscoreStore.saveStamps(projectId, next);
                  } else if (annotations.length > 0) {
                    const next = annotations.slice(0, -1);
                    setAnnotations(next);
                    forscoreStore.saveAnnotations(projectId, next);
                  }
                }}
                title="Letzte Annotation rückgängig"
              >
                <Undo2 size={12} />
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={
                  !annotations.some((a) => (a.layer ?? 1) === activeLayer) &&
                  !stamps.some((s) => s.layer === activeLayer)
                }
                onClick={() => {
                  const nextStrokes = annotations.filter((a) => (a.layer ?? 1) !== activeLayer);
                  const nextStamps = stamps.filter((s) => s.layer !== activeLayer);
                  setAnnotations(nextStrokes);
                  setStamps(nextStamps);
                  forscoreStore.saveAnnotations(projectId, nextStrokes);
                  forscoreStore.saveStamps(projectId, nextStamps);
                }}
                title={`Alle Striche & Stempel auf „${activeLayerName}“ löschen`}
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

        {/* Annotations-Ebenen Panel (forScore-style layers) */}
        {showLayerPanel && projectId && (
          <div className="layer-panel studio-overlay-sheet">
            <div className="row between gap-1">
              <span className="tiny muted row gap-1">
                <Layers size={12} /> Annotations-Ebenen
              </span>
              <button
                type="button"
                className="btn-icon"
                onClick={() => {
                  setShowLayerPanel(false);
                  setPendingDeleteLayerId(null);
                }}
                title="Ebenen-Panel schließen"
              >
                <X size={13} />
              </button>
            </div>
            {layers.map((l) => {
              const count =
                annotations.filter((a) => (a.layer ?? 1) === l.id).length +
                stamps.filter((s) => s.layer === l.id).length;
              const isActive = l.id === activeLayer;
              return (
                <div key={l.id} className={`layer-row ${isActive ? 'is-active' : ''}`}>
                  <button
                    type="button"
                    className={`voice-pill-btn ${l.visible ? 'on' : ''}`}
                    onClick={() => handleToggleLayerVisible(l.id)}
                    title={l.visible ? `„${l.name}“ ausblenden` : `„${l.name}“ einblenden`}
                  >
                    {l.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>
                  {isActive ? (
                    <input
                      type="text"
                      className="layer-name-input"
                      value={l.name}
                      maxLength={24}
                      onChange={(e) => handleRenameLayer(l.id, e.target.value)}
                      onBlur={() => handleCommitLayerName(l.id)}
                      title="Aktive Ebene umbenennen"
                    />
                  ) : (
                    <button
                      type="button"
                      className="layer-name-btn"
                      onClick={() => {
                        setActiveLayer(l.id);
                        setPendingDeleteLayerId(null);
                      }}
                      title={`Auf „${l.name}“ zeichnen`}
                    >
                      {l.name}
                    </button>
                  )}
                  <span className="tiny muted layer-count">{count}</span>
                  {layers.length > 1 && (
                    <button
                      type="button"
                      className="btn-icon danger-hover"
                      onClick={() => handleDeleteLayer(l.id)}
                      title={`„${l.name}“ inkl. ${count} Annotation(en) löschen`}
                    >
                      {pendingDeleteLayerId === l.id ? (
                        <span className="tiny text-red">Löschen?</span>
                      ) : (
                        <Trash2 size={12} />
                      )}
                    </button>
                  )}
                </div>
              );
            })}
            <div className="row gap-1 wrap">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={layers.length >= MAX_ANNOTATION_LAYERS}
                onClick={handleAddLayer}
                title={`Neue Ebene anlegen (max. ${MAX_ANNOTATION_LAYERS})`}
              >
                <Plus size={12} /> Ebene
              </button>
              {layers.some((l) => !l.visible) && (
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={handleShowAllLayers}
                >
                  <Eye size={12} /> Alle zeigen
                </button>
              )}
              <span className="tiny muted">
                Neue Striche landen auf der aktiven Ebene. Der Radierer wirkt nur dort.
              </span>
            </div>
          </div>
        )}

        {/* Row 2 (Original Scan / PDF mode): Multi-page Pager, Half-Page Turn & Image Enhancement */}
        {displayMode === 'scan' &&
          (originalPages.length > 1 || (onEditOriginalPage && currentOriginalPage)) && (
            <div className="audio-bar" style={{ justifyContent: 'space-between' }}>
              <div className="row gap-1 wrap">
                {originalPages.length > 1 && (
                  <>
                    <button
                      className="btn btn-secondary btn-xs"
                      disabled={scanPageIdx === 0 && !halfPageSplit}
                      onClick={goPrevScanPage}
                    >
                      <ChevronLeft size={14} /> Zurück
                    </button>
                    <span className="tiny muted">
                      {halfPageSplit && originalPages[scanPageIdx + 1]
                        ? `S. ${scanPageIdx + 1}↓ / ${scanPageIdx + 2}↑`
                        : `S. ${scanPageIdx + 1}/${originalPages.length}`}
                    </span>
                    <button
                      className="btn btn-secondary btn-xs"
                      disabled={scanPageIdx >= originalPages.length - 1}
                      onClick={goNextScanPage}
                    >
                      Weiter <ChevronRight size={14} />
                    </button>
                    <button
                      type="button"
                      className={`btn btn-secondary btn-xs ${halfPageMode ? 'active-chip' : ''}`}
                      onClick={() => {
                        setHalfPageMode((m) => {
                          if (m) setHalfPageSplit(false);
                          return !m;
                        });
                      }}
                      title="Halbseitiges Umblättern: zeigt beim Weiterblättern oben die nächste Seite und unten das Ende der aktuellen Seite"
                    >
                      ½-Seite
                    </button>
                  </>
                )}
                {originalPages.length <= 1 && currentOriginalPage && (
                  <span className="tiny muted truncate">{currentOriginalPage.filename}</span>
                )}
              </div>
              <div className="row gap-1">
                {musicXmlUrl && (
                  <button
                    type="button"
                    className={`btn btn-xs ${isPlaying ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => void handlePlayPause()}
                    disabled={audioLoading || loading || stepCount === 0}
                    title="Noten direkt über dem Originalblatt abspielen (mit Takt-Markierung)"
                  >
                    {isPlaying ? <Pause size={13} /> : <Play size={13} />}
                    <span className="hide-xs">{isPlaying ? 'Pause' : `T.${currentMeasure}`}</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`btn btn-secondary btn-xs ${micActive ? 'active-chip' : ''}`}
                  onClick={() => void toggleMicPitchTracker()}
                  title="Mikrofon Pitch-Tracking: Stimmgenauigkeit prüfen"
                >
                  {micActive ? <Mic size={13} /> : <MicOff size={13} />}
                </button>
                <button
                  type="button"
                  className={`btn btn-secondary btn-xs ${
                    showAudioSettings || metronomeOnlyRunning || tunerActive ? 'active-chip' : ''
                  }`}
                  onClick={() => setShowAudioSettings((v) => !v)}
                  title="Metronom, Tap-Tempo, Stimmpfeife & MIDI einblenden"
                >
                  <Timer size={13} /> <span className="hide-xs">{bpm}</span>
                </button>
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
            </div>
          )}

        {displayMode === 'scan' &&
          originalPages.length <= 1 &&
          !(onEditOriginalPage && currentOriginalPage) && (
            <div className="audio-bar" style={{ justifyContent: 'flex-end' }}>
              {musicXmlUrl && (
                <button
                  type="button"
                  className={`btn btn-xs ${isPlaying ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => void handlePlayPause()}
                  disabled={audioLoading || loading || stepCount === 0}
                  title="Noten direkt über dem Originalblatt abspielen (mit Takt-Markierung)"
                >
                  {isPlaying ? <Pause size={13} /> : <Play size={13} />}
                  <span className="hide-xs">{isPlaying ? 'Pause' : `T.${currentMeasure}`}</span>
                </button>
              )}
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${micActive ? 'active-chip' : ''}`}
                onClick={() => void toggleMicPitchTracker()}
                title="Mikrofon Pitch-Tracking: Stimmgenauigkeit prüfen"
              >
                {micActive ? <Mic size={13} /> : <MicOff size={13} />}
              </button>
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${
                  showAudioSettings || metronomeOnlyRunning || tunerActive ? 'active-chip' : ''
                }`}
                onClick={() => setShowAudioSettings((v) => !v)}
                title="Metronom, Tap-Tempo, Stimmpfeife & MIDI einblenden"
              >
                <Timer size={13} /> <span className="hide-xs">{bpm}</span>
              </button>
            </div>
          )}

        {micActive && (
          <div className="pitch-tracker-bar">
            <div className="row gap-2">
              <Mic size={13} className="text-sky" />
              <strong style={{ minWidth: 36 }}>{micReading?.noteName ?? '—'}</strong>
              <span className="tiny muted">
                {micReading
                  ? `${Math.round(micReading.freq)} Hz`
                  : practiceVoiceLabel
                    ? `Übe ${practiceVoiceLabel}…`
                    : 'Ton anspielen / singen…'}
              </span>
              {practiceVoiceLabel && (
                <span className="badge badge-pending">Ziel: {practiceVoiceLabel}</span>
              )}
              {micMatchesPlayback && <span className="badge badge-done">Treffer!</span>}
            </div>
            <div className="pitch-cent-meter" title="Stimmungs-Abweichung in Cent (-50 bis +50)">
              <span className="pitch-cent-center" />
              {micReading && (
                <span
                  className={`pitch-cent-needle ${
                    Math.abs(micReading.cents) <= 12
                      ? 'in-tune'
                      : Math.abs(micReading.cents) <= 25
                        ? 'near'
                        : 'off'
                  }`}
                  style={{ left: `${50 + Math.max(-46, Math.min(46, micReading.cents))}%` }}
                />
              )}
            </div>
            <span className="tiny" style={{ minWidth: 46, textAlign: 'right' }}>
              {micReading ? `${micReading.cents > 0 ? '+' : ''}${micReading.cents} ct` : '0 ct'}
            </span>
          </div>
        )}
      </div>

      {/* Main Sheet / Original Canvas (internally scrollable, chrome stays locked!) */}
      <div
        className={`stage-body ${displayMode === 'split' ? 'is-split' : ''}`}
        onClick={(e) => {
          if (!isFullscreen || drawTool !== 'off') return;
          const el = e.target as HTMLElement | null;
          if (!el) return;
          if (el.closest('button, input, select, a, .jump-link-pill')) return;
          if (displayMode === 'scan' || !el.closest('.clickable-score')) {
            setFsChromeVisible((v) => !v);
          }
        }}
      >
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
            {displayMode === 'scan' &&
            halfPageMode &&
            halfPageSplit &&
            originalPages[scanPageIdx + 1] ? (
              <div className="half-page-stage">
                <div className="half-page-half">
                  <img
                    src={originalPages[scanPageIdx + 1].url}
                    alt={originalPages[scanPageIdx + 1].filename}
                    className="half-page-img-top"
                  />
                  <span className="half-page-badge">S. {scanPageIdx + 2} (oben)</span>
                </div>
                <div className="half-page-divider" />
                <div className="half-page-half">
                  <img
                    src={currentOriginalPage.url}
                    alt={currentOriginalPage.filename}
                    className="half-page-img-bot"
                  />
                  <span className="half-page-badge">S. {scanPageIdx + 1} (unten)</span>
                </div>
              </div>
            ) : (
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
                {displayMode === 'scan' &&
                  (isPlaying || isPaused) &&
                  activeScanMeasureBox &&
                  activeScanMeasureBox.pageIdx === scanPageIdx && (
                    <div
                      className="scan-playback-cursor"
                      style={{
                        left: `${activeScanMeasureBox.x0 * 100}%`,
                        top: `${activeScanMeasureBox.y0 * 100}%`,
                        width: `${Math.max(4, (activeScanMeasureBox.x1 - activeScanMeasureBox.x0) * 100)}%`,
                        height: `${Math.max(4, (activeScanMeasureBox.y1 - activeScanMeasureBox.y0) * 100)}%`,
                      }}
                    />
                  )}
                {displayMode === 'scan' &&
                  jumpLinks
                    .filter((lnk) => lnk.fromPage === scanPageIdx)
                    .map((lnk) => (
                      <button
                        key={lnk.id}
                        type="button"
                        className="jump-link-pill"
                        style={{ left: `${lnk.x / 10}%`, top: `${lnk.y / 10}%` }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setScanPageIdx(
                            Math.max(0, Math.min(originalPages.length - 1, lnk.targetPage))
                          );
                          setHalfPageSplit(false);
                        }}
                        title={`Zu Seite ${lnk.targetPage + 1} springen`}
                      >
                        {lnk.label}
                      </button>
                    ))}
                {displayMode === 'scan' &&
                  (annotations.length > 0 || stamps.length > 0 || drawTool !== 'off') && (
                    <svg
                      className={`annotation-overlay ${drawTool !== 'off' ? 'drawing' : ''}`}
                      viewBox="0 0 1000 1000"
                      preserveAspectRatio="none"
                      onPointerDown={handleDrawPointerDown}
                      onPointerMove={handleDrawPointerMove}
                      onPointerUp={handleDrawPointerUp}
                      onPointerCancel={handleDrawPointerUp}
                    >
                      {[...annotations, ...(activeStroke ? [activeStroke] : [])]
                        .filter((st) => isLayerVisible(st.layer))
                        .map((st) => (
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
                      {stamps
                        .filter((sm) => isLayerVisible(sm.layer))
                        .map((sm) => {
                          let sx = sm.x;
                          let sy = sm.y;
                          if (sm.measure) {
                            const mBox = measureBoxes.find(
                              (b) => b.measure === sm.measure && b.pageIdx === scanPageIdx
                            );
                            if (mBox) {
                              sx = ((mBox.x0 + mBox.x1) / 2) * 1000;
                              sy = Math.max(20, mBox.y0 * 1000 - 12);
                            } else {
                              return null;
                            }
                          }
                          return (
                            <text
                              key={sm.id}
                              x={sx}
                              y={sy}
                              fill={sm.color}
                              fontSize={sm.size ?? 26}
                              fontWeight="700"
                              fontFamily="sans-serif"
                              dominantBaseline="middle"
                              textAnchor="middle"
                            >
                              {sm.text}
                            </text>
                          );
                        })}
                    </svg>
                  )}
              </div>
            )}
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
              {(annotations.length > 0 || stamps.length > 0 || drawTool !== 'off') && (
                <svg
                  className={`annotation-overlay ${drawTool !== 'off' ? 'drawing' : ''}`}
                  viewBox="0 0 1000 1000"
                  preserveAspectRatio="none"
                  onPointerDown={handleDrawPointerDown}
                  onPointerMove={handleDrawPointerMove}
                  onPointerUp={handleDrawPointerUp}
                  onPointerCancel={handleDrawPointerUp}
                >
                  {[...annotations, ...(activeStroke ? [activeStroke] : [])]
                    .filter((st) => isLayerVisible(st.layer))
                    .map((st) => (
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
                  {stamps
                    .filter((sm) => isLayerVisible(sm.layer))
                    .map((sm) => (
                      <text
                        key={sm.id}
                        x={sm.x}
                        y={sm.y}
                        fill={sm.color}
                        fontSize={sm.size ?? 26}
                        fontWeight="700"
                        fontFamily="sans-serif"
                        dominantBaseline="middle"
                        textAnchor="middle"
                      >
                        {sm.text}
                      </text>
                    ))}
                </svg>
              )}
            </div>
          </div>
        )}
      </div>

      {showKeyboardRoll && musicXmlUrl && (
        <KeyboardRoll
          playbackNotes={activePlaybackNotes}
          midiInNotes={activeMidiInNotes}
          onKeyPress={playPreviewMidiKey}
          onClose={() => setShowKeyboardRoll(false)}
        />
      )}

      {(!isFullscreen || fsChromeVisible) && (
        <div className="studio-floating-dock" role="toolbar" aria-label="Studio Schnellzugriff">
          {canSwitchProject && onOpenProjectPicker && (
            <button
              type="button"
              className="dock-btn"
              onClick={onOpenProjectPicker}
              title="Bibliothek, Suche & Lesezeichen einblenden"
            >
              <Library size={17} />
            </button>
          )}
          {musicXmlUrl && (
            <button
              type="button"
              className={`dock-btn dock-play ${isPlaying || countInBeat !== null ? 'active' : ''}`}
              onClick={() => void handlePlayPause()}
              disabled={audioLoading || loading || stepCount === 0}
              title={isPlaying ? 'Pause' : 'Abspielen'}
            >
              {isPlaying || countInBeat !== null ? <Pause size={17} /> : <Play size={17} />}
            </button>
          )}
          {musicXmlUrl && displayMode !== 'scan' && staffTracks.length >= 2 && (
            <button
              type="button"
              className={`dock-btn ${showVoiceMixer ? 'active' : ''}`}
              onClick={() => {
                setShowVoiceMixer((v) => !v);
                setShowAudioSettings(false);
                setShowNoteFix(false);
              }}
              title="Stimmen-Mixer, Mikro-Übe-Stimme & MIDI-Routing"
            >
              <Layers size={17} />
            </button>
          )}
          <button
            type="button"
            className={`dock-btn ${showAudioSettings ? 'active' : ''}`}
            onClick={() => {
              setShowAudioSettings((v) => !v);
              setShowVoiceMixer(false);
              setShowNoteFix(false);
            }}
            title="Studio-Tools: Metronom, Stimmpfeife & MIDI"
          >
            <SlidersHorizontal size={17} />
          </button>
          {projectId && (
            <button
              type="button"
              className={`dock-btn ${drawTool !== 'off' ? 'active' : ''}`}
              onClick={() => setDrawTool((t) => (t === 'off' ? 'red' : 'off'))}
              title="Stift, Stempel & Ebenen"
            >
              <PenTool size={17} />
            </button>
          )}
          {onToggleInvertSheet && (
            <button
              type="button"
              className={`dock-btn ${invertSheet ? 'active' : ''}`}
              onClick={onToggleInvertSheet}
              title="Notenblatt invertieren (Nacht- / Bühnenmodus)"
            >
              {invertSheet ? <Sun size={17} /> : <Moon size={17} />}
            </button>
          )}
          <button
            type="button"
            className={`dock-btn ${isFullscreen ? 'active' : ''}`}
            onClick={() => void toggleFullscreen()}
            title={isFullscreen ? 'Vollbild beenden' : 'Vollbild'}
          >
            {isFullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>
        </div>
      )}
    </div>
  );
};
