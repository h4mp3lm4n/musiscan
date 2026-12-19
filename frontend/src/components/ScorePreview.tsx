import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { OpenSheetMusicDisplay, TransposeCalculator } from 'opensheetmusicdisplay';
import { Soundfont } from 'smplr';
import * as Tone from 'tone';
import {
  Play,
  Pause,
  ZoomIn,
  ZoomOut,
  Loader2,
  Gauge,
  RotateCcw,
  FileText,
  FileCog,
  Music,
  Columns2,
  Repeat,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  ArrowLeftRight,
  SlidersHorizontal,
  Eye,
  EyeOff,
  Plus,
  Volume2,
  VolumeX,
  X,
  Star,
  PenTool,
  Eraser,
  Radio,
  TrendingUp,
  Undo2,
  Trash2,
  Link2,
  Piano,
  GraduationCap,
  Menu,
  Check,
  Mic,
  MicOff,
  Moon,
  Sun,
  Library,
  Settings,
  MousePointer2,
  Bold,
  Italic,
  GripHorizontal,
  Edit3,
  Save,
  ArrowUp,
  ArrowDown,
} from 'lucide-react';
import { api } from '../api';
import { DEFAULT_ANNOTATION_LAYERS, MAX_ANNOTATION_LAYERS, forscoreStore } from '../browser/forscoreStore';
import { t } from '../utils/i18n';
import { detectVisualMeasureBoxesFromImage } from '../utils/scanMeasureBoxes';
import {
  deleteMeasureFromScore,
  deleteNoteFromMeasure,
  insertBlankMeasureAfter,
  insertMeasureDirection,
  insertMultiMeasureHairpin,
  insertNoteInMeasure,
  listMeasureNotes,
  modifyNoteInMeasure,
  recognizeHandwrittenStroke,
  setMeasureBarlineRepeat,
  setMeasureClef,
  setMeasureKeySignature,
  setMeasureTimeSignature,
  toggleNoteArticulation,
  toggleNoteSlur,
  toggleNoteTie,
  yRatioToPitch,
  type EditorAccidental,
  type EditorDots,
  type EditorDuration,
  type EditorNoteInfo,
} from '../utils/musicXmlEditor';
import type { UiLanguage } from '../utils/uiTheme';
import { KeyboardRoll, type PlaybackKeyHighlight } from './KeyboardRoll';
import { ColorDotPickerButton } from './ProcreateColorWheel';
import {
  GM_PROGRAM_BY_INSTRUMENT,
  loadMidiBindings,
  loadMidiPortSelection,
  matchesMidiBinding,
  requestMidiPorts,
  sendMidiAllNotesOff,
  sendMidiNoteOff,
  sendMidiNoteOn,
  sendMidiProgramChange,
  sendMidiVolume,
  subscribeMidiInput,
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
  | 'drawbar_organ'
  | 'reed_organ'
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
  | 'trumpet'
  | 'synth_drum';

const MetronomeSvg: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m12 3-7 17h14L12 3Z" />
    <path d="M9 15h6" />
    <path d="m12 15 4-8" />
    <circle cx="16" cy="7" r="1.2" fill="currentColor" />
  </svg>
);

const ScanBracketCameraSvg: React.FC<{ size?: number }> = ({ size = 17 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M13 18H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h2.2l1.4-2h5.8l1.4 2H17a2 2 0 0 1 2 2v3" />
    <circle cx="10.5" cy="12.5" r="3" />
    <path d="M19 15v6" />
    <path d="M16 18h6" />
  </svg>
);

function classicalTempoLabel(bpmVal: number): string {
  if (bpmVal < 46) return 'Larghissimo';
  if (bpmVal < 60) return 'Largo';
  if (bpmVal < 66) return 'Larghetto';
  if (bpmVal < 76) return 'Adagio';
  if (bpmVal < 92) return 'Andante';
  if (bpmVal < 108) return 'Moderato';
  if (bpmVal < 120) return 'Allegretto';
  if (bpmVal < 144) return 'Allegro';
  if (bpmVal < 168) return 'Vivace';
  if (bpmVal < 192) return 'Presto';
  return 'Prestissimo';
}

const INSTRUMENT_GROUPS: { group: string; items: { id: InstrumentId; label: string }[] }[] = [
  {
    group: 'Tasten',
    items: [
      { id: 'acoustic_grand_piano', label: 'Konzertflügel' },
      { id: 'electric_piano_1', label: 'E-Piano' },
      { id: 'church_organ', label: 'Kirchenorgel' },
      { id: 'reed_organ', label: 'Holzpfeifenorgel' },
      { id: 'drawbar_organ', label: 'Hammond Orgel' },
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
  {
    group: 'Percussion & Drums',
    items: [{ id: 'synth_drum', label: 'Schlagzeug / Drums' }],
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
  lang?: UiLanguage;
  canSwitchProject?: boolean;
  onOpenProjectPicker?: () => void;
  onOpenLibrary?: () => void;
  onOpenScanMenu?: () => void;
  onOpenThemeMenu?: () => void;
  onOpenDetails?: () => void;
  onStartRecognizeCurrent?: () => void;
  onSaveMusicXml?: (xmlText: string) => Promise<void>;
  onEditOriginalPage?: (pageId: string) => void;
  setlistNav?: SetlistNavProps | null;
  initialScanPageIdx?: number;
  onDirtyChange?: (dirty: boolean) => void;
  invertSheet?: boolean;
  onToggleInvertSheet?: () => void;
  initialOpenEditor?: boolean;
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

const STEP_TO_SEMITONE: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

/**
 * Lightweight MusicXML timeline & voice extractor for scan/vorlage playback
 * and WAV export without mounting OSMD DOM.
 */
export function parseMusicXmlForPlayback(
  xmlText: string,
  fallbackInst: InstrumentId = 'acoustic_grand_piano'
): {
  steps: { index: number; beat: number; measureNumber: number; notes: { midi: number; durationBeats: number; velocity: number; staffKey: number }[] }[];
  maxBeats: number;
  maxMeasure: number;
  detectedBpm: number | null;
  tracks: { staffKey: number; instrumentIdx: number; staffIdx: number; label: string }[];
} {
  try {
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    const scoreParts = Array.from(doc.getElementsByTagName('score-part'));
    const partNames = new Map<string, string>();
    for (const sp of scoreParts) {
      const id = sp.getAttribute('id') || '';
      const nm = sp.getElementsByTagName('part-name')[0]?.textContent?.trim() || '';
      if (id) partNames.set(id, nm);
    }

    const parts = Array.from(doc.getElementsByTagName('part'));
    const tracks: { staffKey: number; instrumentIdx: number; staffIdx: number; label: string }[] = [];
    const staffKeyByPartStaff = new Map<string, number>();
    const rawEvents: { beat: number; measureNumber: number; note?: StepNote }[] = [];
    let maxMeasure = 1;
    let maxBeats = 0;

    let nextStaffKey = 0;
    for (let pIdx = 0; pIdx < parts.length; pIdx++) {
      const part = parts[pIdx];
      const partId = part.getAttribute('id') || `P${pIdx + 1}`;
      const rawName = (partNames.get(partId) || '').trim();
      const stavesEl = part.getElementsByTagName('staves')[0];
      const numStaves = Math.max(1, parseInt(stavesEl?.textContent?.trim() || '1', 10) || 1);
      const cleanName =
        rawName && rawName.toLowerCase() !== 'part 1'
          ? rawName
          : parts.length === 1 && numStaves === 2
            ? 'Klavier'
            : `Stimme ${pIdx + 1}`;

      for (let stIdx = 0; stIdx < numStaves; stIdx++) {
        let label = cleanName;
        if (numStaves === 2) {
          label = parts.length === 1 ? (stIdx === 0 ? 'Rechte Hand' : 'Linke Hand') : `${cleanName} (${stIdx === 0 ? 'RH' : 'LH'})`;
        } else if (numStaves > 2) {
          label = `${cleanName} ${stIdx + 1}`;
        }
        const key = nextStaffKey++;
        staffKeyByPartStaff.set(`${pIdx}:${stIdx}`, key);
        tracks.push({ staffKey: key, instrumentIdx: pIdx, staffIdx: stIdx, label });
      }

      const measures = Array.from(part.getElementsByTagName('measure'));
      if (measures.length > maxMeasure) maxMeasure = measures.length;

      let divisions = 1;
      let measureStartBeat = 0;

      for (let mIdx = 0; mIdx < measures.length; mIdx++) {
        const m = measures[mIdx];
        const mNum = mIdx + 1;
        const divNode = m.getElementsByTagName('divisions')[0];
        if (divNode?.textContent) {
          const d = parseInt(divNode.textContent.trim(), 10);
          if (d > 0) divisions = d;
        }
        let cursorDiv = 0;
        let maxCursorDivInMeasure = 0;
        let prevChordBeat = measureStartBeat;

        for (const child of Array.from(m.children)) {
          const tag = child.tagName.toLowerCase();
          if (tag === 'note') {
            const isGrace = child.getElementsByTagName('grace').length > 0;
            const isChord = child.getElementsByTagName('chord').length > 0;
            const isRest = child.getElementsByTagName('rest').length > 0;
            const durText = child.getElementsByTagName('duration')[0]?.textContent?.trim();
            const durDiv = isGrace ? 0 : Math.max(0, parseInt(durText || '0', 10) || 0);
            const durBeats = Math.max(0.15, durDiv / Math.max(1, divisions));
            const noteBeat = isChord ? prevChordBeat : measureStartBeat + cursorDiv / Math.max(1, divisions);
            if (!isChord) {
              prevChordBeat = noteBeat;
              cursorDiv += durDiv;
              if (cursorDiv > maxCursorDivInMeasure) maxCursorDivInMeasure = cursorDiv;
            }
            const ties = Array.from(child.getElementsByTagName('tie'));
            const isTieStopOnly =
              ties.some((x) => x.getAttribute('type') === 'stop') &&
              !ties.some((x) => x.getAttribute('type') === 'start');
            if (!isRest && !isTieStopOnly) {
              const pitch = child.getElementsByTagName('pitch')[0];
              if (pitch) {
                const step = pitch.getElementsByTagName('step')[0]?.textContent?.trim() || '';
                const oct = parseInt(pitch.getElementsByTagName('octave')[0]?.textContent?.trim() || '4', 10);
                const alt = parseInt(pitch.getElementsByTagName('alter')[0]?.textContent?.trim() || '0', 10) || 0;
                const semi = STEP_TO_SEMITONE[step];
                if (semi !== undefined && !Number.isNaN(oct)) {
                  const midi = semi + alt + (oct + 1) * 12;
                  if (midi >= 21 && midi <= 108) {
                    const stNum = Math.max(1, parseInt(child.getElementsByTagName('staff')[0]?.textContent?.trim() || '1', 10) || 1);
                    const sKey = staffKeyByPartStaff.get(`${pIdx}:${Math.min(numStaves - 1, stNum - 1)}`) ?? pIdx;
                    if (noteBeat + durBeats > maxBeats) maxBeats = noteBeat + durBeats;
                    rawEvents.push({
                      beat: noteBeat,
                      measureNumber: mNum,
                      note: { midi, durationBeats: durBeats, velocity: 90, staffKey: sKey },
                    });
                  }
                }
              }
            } else {
              rawEvents.push({ beat: noteBeat, measureNumber: mNum });
            }
          } else if (tag === 'backup') {
            const durDiv = parseInt(child.getElementsByTagName('duration')[0]?.textContent?.trim() || '0', 10) || 0;
            cursorDiv = Math.max(0, cursorDiv - durDiv);
          } else if (tag === 'forward') {
            const durDiv = parseInt(child.getElementsByTagName('duration')[0]?.textContent?.trim() || '0', 10) || 0;
            cursorDiv += durDiv;
            if (cursorDiv > maxCursorDivInMeasure) maxCursorDivInMeasure = cursorDiv;
          }
        }
        measureStartBeat += maxCursorDivInMeasure > 0 ? maxCursorDivInMeasure / Math.max(1, divisions) : 4;
      }
    }

    rawEvents.sort((a, b) => a.beat - b.beat || a.measureNumber - b.measureNumber);
    const steps: PlaybackStep[] = [];
    for (const ev of rawEvents) {
      const prev = steps[steps.length - 1];
      if (prev && Math.abs(prev.beat - ev.beat) < 0.015) {
        if (ev.note) prev.notes.push(ev.note);
      } else {
        steps.push({
          index: steps.length,
          beat: ev.beat,
          measureNumber: ev.measureNumber,
          notes: ev.note ? [ev.note] : [],
        });
      }
    }

    const xmlTempoMatch =
      xmlText.match(/<sound[^>]*\btempo="(\d+(?:\.\d+)?)"/i) ||
      xmlText.match(/<per-minute>\s*(\d+(?:\.\d+)?)\s*<\/per-minute>/i);
    const detectedBpm = xmlTempoMatch ? Math.round(parseFloat(xmlTempoMatch[1])) : null;
    void fallbackInst;
    return { steps, maxBeats: Math.max(maxBeats, 1), maxMeasure, detectedBpm, tracks };
  } catch {
    return { steps: [], maxBeats: 0, maxMeasure: 0, detectedBpm: null, tracks: [] };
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
  midiUrl: _midiUrl,
  originalPages,
  cacheKey,
  lang = 'de',
  canSwitchProject: _canSwitchProject = false,
  onOpenProjectPicker,
  onOpenLibrary,
  onOpenScanMenu,
  onOpenThemeMenu,
  onOpenDetails,
  onStartRecognizeCurrent,
  onSaveMusicXml,
  onEditOriginalPage: _onEditOriginalPage,
  setlistNav = null,
  initialScanPageIdx = 0,
  onDirtyChange,
  invertSheet = false,
  onToggleInvertSheet,
  initialOpenEditor = false,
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
  const [chromeHidden, setChromeHidden] = useState(false);
  const [noXmlHint, setNoXmlHint] = useState(false);
  const [activePopup, setActivePopup] = useState<null | 'player' | 'metro' | 'pen' | 'practice'>(
    null
  );
  const [markerDragPos, setMarkerDragPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const markerDragRef = useRef<{
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [practiceDragPos, setPracticeDragPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const practiceDragRef = useRef<{
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [editorPalettePos, setEditorPalettePos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const editorPaletteDragRef = useRef<{
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [playerSubTab, setPlayerSubTab] = useState<'playback' | 'mixer'>('playback');
  const [showPitchPipe, setShowPitchPipe] = useState(false);

  // SingStar-style persistent note pitch evaluation bars on MusicXML notes
  const [pitchEvalHistory, setPitchEvalHistory] = useState<
    Array<{
      stepIndex: number;
      xPx: number;
      yPx: number;
      widthPx: number;
      status: 'in-tune' | 'near' | 'off';
    }>
  >([]);
  const stepPosCacheRef = useRef<Map<number, { xPx: number; yPx: number }>>(new Map());
  const pitchEvalMapRef = useRef<
    Map<
      number,
      { stepIndex: number; xPx: number; yPx: number; widthPx: number; status: 'in-tune' | 'near' | 'off' }
    >
  >(new Map());

  // Score Editor v1.5 states (Classic MuseScore + Handwriting + Movable Category Palettes)
  const [editorActive, setEditorActive] = useState(initialOpenEditor);
  useEffect(() => {
    if (initialOpenEditor) {
      setDisplayMode('score');
      setEditorActive(true);
    }
  }, [initialOpenEditor, projectId]);
  const [hairpinSpan, setHairpinSpan] = useState<number>(2);
  const [showPlaybackTracks, setShowPlaybackTracks] = useState(false);
  const [openPracticeLoop, setOpenPracticeLoop] = useState(true);
  const [openPracticeInput, setOpenPracticeInput] = useState(false);
  const [layerMenuOpen, setLayerMenuOpen] = useState(false);
  const [layerMenuPos, setLayerMenuPos] = useState<{ left: number; top: number }>({ left: 16, top: 120 });
  const layerMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const resizeDragRef = useRef<{
    kind: 'stamp' | 'stroke';
    id: string;
    startPt: [number, number];
    origCx: number;
    origCy: number;
    origHalfW: number;
    origHalfH: number;
    origPts: Array<[number, number]>;
    origScaleX: number;
    origScaleY: number;
  } | null>(null);
  const [editorMode, setEditorMode] = useState<'classic' | 'handwriting'>('classic');
  const [editorSubMode, setEditorSubMode] = useState<'input' | 'select'>('input');
  const [editorToolbarCollapsed, setEditorToolbarCollapsed] = useState(false);
  const [editorCategory, setEditorCategory] = useState<
    null | 'notes' | 'articulation' | 'dynamics' | 'meter' | 'repeats'
  >(null);
  const [editorDur, setEditorDur] = useState<EditorDuration>('quarter');
  const [editorDots, setEditorDots] = useState<EditorDots>(0);
  const [editorDotted, setEditorDotted] = useState(false);
  const [editorIsRest, setEditorIsRest] = useState(false);
  const [editorChordMode, setEditorChordMode] = useState(false);
  const [editorTripletMode, setEditorTripletMode] = useState(false);
  const [editorAccidental, setEditorAccidental] = useState<EditorAccidental>(null);
  const [editorTargetStaff, setEditorTargetStaff] = useState<number>(1);
  const [editorKeyFifths, setEditorKeyFifths] = useState<number>(0);
  const [editorTempoVal, setEditorTempoVal] = useState<number>(120);
  const [editedXml, setEditedXml] = useState<string | null>(null);
  const [editorUndoStack, setEditorUndoStack] = useState<string[]>([]);
  const [editorRedoStack, setEditorRedoStack] = useState<string[]>([]);
  const [editorDirty, setEditorDirty] = useState(false);
  const [editorSaving, setEditorSaving] = useState(false);
  const [selectedEditNote, setSelectedEditNote] = useState<EditorNoteInfo | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    clientX: number;
    clientY: number;
    measureNum: number;
    staff: number;
    step: string;
    octave: number;
    atNoteIndex?: number;
  } | null>(null);
  const editorDragRef = useRef<typeof dragPreview>(null);
  const hwCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hwStrokesRef = useRef<Array<Array<{ x: number; y: number }>>>([]);
  const hwDrawingRef = useRef(false);
  const [hwMeasureNum, setHwMeasureNum] = useState(1);
  const [hwStaff, setHwStaff] = useState(1);
  const [hwHasInk, setHwHasInk] = useState(false);
  const [practiceInputMode, setPracticeInputMode] = useState<'off' | 'mic' | 'midi'>('off');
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
  const [metronomeMode, setMetronomeMode] = useState<'off' | 'visual' | 'click' | 'combo'>('combo');
  const [metronomeAccentOn, setMetronomeAccentOn] = useState(true);
  const [metronomeOn, setMetronomeOn] = useState(false);
  const [metronomeOnlyRunning, setMetronomeOnlyRunning] = useState(false);
  const [metronomeVisualColor, setMetronomeVisualColor] = useState<string>('#38bdf8');
  const [beatFlash, setBeatFlash] = useState<'accent' | 'beat' | null>(null);
  const [countInOn, setCountInOn] = useState(false);
  const [countInBars, setCountInBars] = useState<1 | 2>(1);
  const [countInBeat, setCountInBeat] = useState<number | null>(null);
  const [tempoRampOn, setTempoRampOn] = useState(false);
  const [tempoRampStep, setTempoRampStep] = useState<number>(5);
  const [tempoRampEvery, setTempoRampEvery] = useState<number>(1);
  const [loopPassCount, setLoopPassCount] = useState<number>(0);
  const tempoRampStepRef = useRef(5);
  const tempoRampEveryRef = useRef(1);
  const loopCycleCountRef = useRef(0);
  const [tunerActive, setTunerActive] = useState(false);
  const [tunerHz, setTunerHz] = useState<440 | 442 | 443>(442);
  const [pitchPipeNote, setPitchPipeNote] = useState<number>(69); // A4 default

  // MIDI & Keyboard Roll state (configured via System & Design -> MIDI)
  const [midiSupported, setMidiSupported] = useState(false);
  const [midiOutputs, setMidiOutputs] = useState<MidiPortInfo[]>([]);
  const [selectedMidiInId, setSelectedMidiInId] = useState(() => loadMidiPortSelection().inId);
  const [selectedMidiOutId, setSelectedMidiOutId] = useState(() => loadMidiPortSelection().outId);
  const [midiBindings, setMidiBindings] = useState<MidiBindingsMap>(() => loadMidiBindings());
  const [activePlaybackNotes, setActivePlaybackNotes] = useState<PlaybackKeyHighlight[]>([]);
  const [activeTargetNotes, setActiveTargetNotes] = useState<number[]>([]);
  const [activeMidiInNotes, setActiveMidiInNotes] = useState<number[]>([]);
  const [practiceTargetStaffKey, setPracticeTargetStaffKey] = useState<number | null>(null);
  const practiceTargetStaffKeyRef = useRef<number | null>(null);

  // Measure Boxes for scan-mode PlayScore2 playhead
  const [measureBoxes, setMeasureBoxes] = useState<ScoreMeasureBox[]>(() =>
    projectId ? forscoreStore.getMeasureBoxes(projectId) : []
  );

  // Live Microphone Pitch Tracker
  const [micActive, setMicActive] = useState(false);
  const [micReading, setMicReading] = useState<PitchReading | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const micStopRef = useRef<(() => void) | null>(null);
  const tunerHzRef = useRef(442);

  const metronomeOnlyTimerRef = useRef<number | null>(null);
  const beatFlashTimerRef = useRef<number | null>(null);
  const tapTimesRef = useRef<number[]>([]);
  const metronomeVisualOnRef = useRef(true);
  const metronomeAudioOnRef = useRef(true);
  const metronomeAccentOnRef = useRef(true);
  const midiOutIdRef = useRef('');
  const sentMidiStateRef = useRef<Map<string, { program: number; vol: number }>>(new Map());
  const playbackRollTimerRef = useRef<number | null>(null);

  // Measure Jump
  const [showMeasureJump, setShowMeasureJump] = useState(false);
  const [measureJumpInput, setMeasureJumpInput] = useState('1');

  // Stift-Annotationen, Ebenen, Stempel, Edit/Move & Sprunglinks (normalized 0..1000)
  const [drawTool, setDrawTool] = useState<
    'off' | 'pen' | 'highlight' | 'stamp' | 'text' | 'link' | 'eraser' | 'select'
  >('off');
  const [drawColor, setDrawColor] = useState<string>('#ef4444');
  const [penWidth, setPenWidth] = useState<number>(3.2);
  const [highlightWidth, setHighlightWidth] = useState<number>(14);
  const [textSize, setTextSize] = useState<number>(24);
  const [textBold, setTextBold] = useState<boolean>(true);
  const [textItalic, setTextItalic] = useState<boolean>(false);
  const [stampSize, setStampSize] = useState<number>(28);
  const [selectedAnn, setSelectedAnn] = useState<{ kind: 'stamp' | 'stroke'; id: string } | null>(null);
  const dragAnnOriginRef = useRef<[number, number] | null>(null);
  const [layers, setLayers] = useState<AnnotationLayer[]>(() =>
    projectId
      ? forscoreStore.getLayers(projectId)
      : DEFAULT_ANNOTATION_LAYERS.map((l) => ({ ...l }))
  );
  const [activeLayer, setActiveLayer] = useState<number>(1);
  const [pendingDeleteLayerId, setPendingDeleteLayerId] = useState<number | null>(null);
  const undoStackRef = useRef<Array<{ kind: 'stroke' | 'stamp' | 'link'; id: string }>>([]);
  const isLayerVisible = (layerId?: number) =>
    layers.find((l) => l.id === (layerId ?? 1))?.visible ?? true;
  const activeLayerObj = layers.find((l) => l.id === activeLayer) ?? layers[0];
  const activeLayerName = activeLayerObj?.name ?? `Ebene ${activeLayer}`;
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
    metronomeOnRef.current = metronomeOn && metronomeMode !== 'off';
    metronomeVisualOnRef.current = metronomeMode === 'visual' || metronomeMode === 'combo';
    metronomeAudioOnRef.current = metronomeMode === 'click' || metronomeMode === 'combo';
    metronomeAccentOnRef.current = metronomeAccentOn;
  }, [metronomeOn, metronomeMode, metronomeAccentOn]);

  useEffect(() => {
    tempoRampOnRef.current = tempoRampOn;
    tempoRampStepRef.current = tempoRampStep;
    tempoRampEveryRef.current = tempoRampEvery;
  }, [tempoRampOn, tempoRampStep, tempoRampEvery]);

  useEffect(() => {
    emphasizedStaffKeyRef.current = emphasizedStaffKey;
  }, [emphasizedStaffKey]);

  useEffect(() => {
    tunerHzRef.current = tunerHz;
  }, [tunerHz]);

  useEffect(() => {
    practiceTargetStaffKeyRef.current = practiceTargetStaffKey;
  }, [practiceTargetStaffKey]);

  useEffect(() => {
    setMeasureBoxes(projectId ? forscoreStore.getMeasureBoxes(projectId) : []);
  }, [projectId, cacheKey]);

  // Automatically compute & repair visual barline measureBoxes when missing OR stale (e.g. Chopin Row 1 mismatch)
  useEffect(() => {
    if (totalMeasures <= 0 || originalPages.length === 0 || !rawXmlRef.current) {
      return;
    }
    const xmlStr = rawXmlRef.current;
    const sysBreaks: number[] = [];
    const mWeights: number[] = [];
    const measureRegex = /<measure\b[^>]*number="(\d+)"[^>]*>([\s\S]*?)(?=<\/measure>)/gi;
    let mMatch: RegExpExecArray | null;
    while ((mMatch = measureRegex.exec(xmlStr)) !== null) {
      const mNum = parseInt(mMatch[1], 10);
      const body = mMatch[2];
      if (mNum === 1 || /<print\b[^>]*new-system="yes"/i.test(body)) {
        sysBreaks.push(mNum);
      }
      const durMatches = Array.from(body.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)).filter(
        (nm) => !/<chord\b/i.test(nm[1])
      );
      const durSum = durMatches.reduce((acc, nm) => {
        const dm = nm[1].match(/<duration>\s*(\d+)\s*<\/duration>/i);
        return acc + (dm ? parseInt(dm[1], 10) : 6);
      }, 0);
      mWeights.push(Math.max(0.35, Math.min(2.2, Math.sqrt(Math.max(4, durSum) / 24))));
    }

    // Check if already cached measureBoxes match expected measure count & Row 1 break count
    if (measureBoxes.length === totalMeasures) {
      const expectedRow0 =
        sysBreaks.length >= 2 && sysBreaks[0] === 1 ? sysBreaks[1] - 1 : 0;
      if (expectedRow0 > 0 && measureBoxes.length > expectedRow0) {
        const sameRowAsM1 = measureBoxes.filter(
          (b) => b.pageIdx === 0 && Math.abs(b.y0 - measureBoxes[0].y0) < 0.045
        ).length;
        if (sameRowAsM1 === expectedRow0) {
          return;
        }
      } else {
        return;
      }
    }
    let cancelled = false;

    const run = async () => {
      try {
        const allBoxes: ScoreMeasureBox[] = [];
        const pageCount = originalPages.length;
        const perPage = Math.ceil(totalMeasures / pageCount);
        for (let pIdx = 0; pIdx < pageCount; pIdx++) {
          const mStart = pIdx * perPage + 1;
          const mEnd = Math.min(totalMeasures, (pIdx + 1) * perPage);
          const countForPage = Math.max(0, mEnd - mStart + 1);
          if (countForPage === 0) break;
          const pageBreaks = sysBreaks
            .filter((b) => b >= mStart && b <= mEnd)
            .map((b) => b - mStart + 1);
          const pageWeights = mWeights.slice(mStart - 1, mEnd);
          const detected = await detectVisualMeasureBoxesFromImage(
            originalPages[pIdx].url,
            countForPage,
            pageBreaks.length > 0 ? pageBreaks : undefined,
            pageWeights.length === countForPage ? pageWeights : undefined
          );
          if (cancelled) return;
          for (const b of detected) {
            allBoxes.push({
              pageIdx: pIdx,
              measure: mStart + b.measure - 1,
              x0: b.x0,
              y0: b.y0,
              x1: b.x1,
              y1: b.y1,
            });
          }
        }
        if (!cancelled && allBoxes.length > 0) {
          setMeasureBoxes(allBoxes);
          if (projectId) {
            forscoreStore.saveMeasureBoxes(projectId, allBoxes);
          }
        }
      } catch {
        // graceful fallback handled by activeScanMeasureBox
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [measureBoxes.length, originalPages, projectId, totalMeasures, displayMode]);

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
    const onBeforeUnload = (_e: BeforeUnloadEvent) => {};
    void onBeforeUnload;
  }, []);

  useEffect(() => {
    setTransposeSemitones(0);
    setEmphasizedStaffKey(null);
    setPracticeTargetStaffKey(null);
    setActivePopup(null);
    setDrawTool('off');
    setActiveStroke(null);
    setHalfPageSplit(false);
    setNoXmlHint(false);
    setEditedXml(null);
    setEditorUndoStack([]);
    setEditorRedoStack([]);
    setEditorDirty(false);
    onDirtyChange?.(false);
    setSelectedEditNote(null);
    setEditorActive(false);
    pitchEvalMapRef.current.clear();
    stepPosCacheRef.current.clear();
    setPitchEvalHistory([]);
    {
      const nextLayers = projectId
        ? forscoreStore.getLayers(projectId)
        : DEFAULT_ANNOTATION_LAYERS.map((l) => ({ ...l }));
      setLayers(nextLayers);
      setActiveLayer(nextLayers[0]?.id ?? 1);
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
  }, [zoomMode, displayMode]);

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

  const playMetronomeClick = useCallback((rawAccent: boolean) => {
    const accent = rawAccent && metronomeAccentOnRef.current;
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
    if (!metronomeAudioOnRef.current) return;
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

    const switchPracticeInput = async (mode: 'off' | 'mic' | 'midi') => {
      setPracticeInputMode(mode);
      if (mode === 'mic') {
        if (!micActive) {
          setError(null);
          setMicActive(true);
          const stop = await startMicPitchTracker(
            tunerHzRef,
            (reading) => setMicReading(reading),
            (errMsg) => {
              setError(errMsg);
              setMicActive(false);
              setMicReading(null);
              setMicLevel(0);
              setPracticeInputMode('off');
            },
            (lvl) => setMicLevel(lvl)
          );
          micStopRef.current = stop;
        }
      } else {
        if (micActive) {
          micStopRef.current?.();
          micStopRef.current = null;
          setMicActive(false);
          setMicReading(null);
          setMicLevel(0);
        }
        if (mode === 'midi') {
          const res = await requestMidiPorts();
          setMidiSupported(res.supported);
          setMidiOutputs(res.outputs);
          if (!selectedMidiInId && res.inputs.length > 0) {
            setSelectedMidiInId(res.inputs[0].id);
          }
        }
      }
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
    if (playerSubTab === 'mixer') {
      setPlayerSubTab('playback');
    }

    if (!musicXmlUrl) return;

    let cancelled = false;

    if (displayMode === 'scan') {
      const loadScanTimeline = async () => {
        try {
          const fetchUrl = musicXmlUrl.startsWith('blob:')
            ? musicXmlUrl
            : `${musicXmlUrl}?v=${encodeURIComponent(cacheKey)}`;
          const rawXml = await api.fetchText(fetchUrl);
          const xmlText = sanitizeScoreXml(rawXml);
          if (cancelled) return;
          rawXmlRef.current = xmlText;
          const beatsMatch = xmlText.match(/<beats>\s*(\d+)\s*<\/beats>/i);
          beatsPerMeasureRef.current = beatsMatch
            ? Math.max(1, Math.min(12, parseInt(beatsMatch[1], 10) || 4))
            : 4;
          const parsed = parseMusicXmlForPlayback(xmlText, instrument);
          if (parsed.detectedBpm && parsed.detectedBpm >= 40 && parsed.detectedBpm <= 220) {
            setBpm(parsed.detectedBpm);
          }
          const discoveredTracks: StaffTrackInfo[] = parsed.tracks.map((tr, idx) => ({
            staffKey: tr.staffKey,
            instrumentIdx: tr.instrumentIdx,
            staffIdx: tr.staffIdx,
            label: tr.label,
            visible: true,
            muted: false,
            instrument: guessDefaultInstrumentForLabel(tr.label, instrument),
            volume: 1.0,
            midiChannel: (idx % 16) + 1,
            midiOutputId: '',
          }));
          tracksCacheKeyRef.current = cacheKey;
          audibleStaffKeysRef.current = new Set(discoveredTracks.map((t) => t.staffKey));
          setStaffTracks(discoveredTracks);
          stepsRef.current = parsed.steps;
          totalBeatsRef.current = parsed.maxBeats;
          setTotalBeats(parsed.maxBeats);
          setStepCount(parsed.steps.length);
          setTotalMeasures(parsed.maxMeasure);
        } catch {
          // scan image remains viewable even without parsed timeline
        }
      };
      void loadScanTimeline();
      return () => {
        cancelled = true;
      };
    }

    if (!containerRef.current) return;

    setLoading(true);
    setError(null);

    const renderScore = async () => {
      try {
        const rawXml =
          editedXml !== null
            ? editedXml
            : await api.fetchText(
                musicXmlUrl.startsWith('blob:')
                  ? musicXmlUrl
                  : `${musicXmlUrl}?v=${encodeURIComponent(cacheKey)}`
              );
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
        stepPosCacheRef.current.clear();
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
  }, [musicXmlUrl, cacheKey, displayMode, editedXml]);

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

  // Warm wooden flute-pipe organ synthesis (Gedackt 8' + soft Rohrflöte 4' + gentle lowpass)
  const playWoodPipeOrganNote = (midi: number, durationSec: number, gainPeak: number) => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    const t0 = ctx.currentTime;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const osc8 = ctx.createOscillator();
    const osc4 = ctx.createOscillator();
    const subGain = ctx.createGain();
    const masterGain = ctx.createGain();
    const lp = ctx.createBiquadFilter();

    osc8.type = 'triangle';
    osc8.frequency.setValueAtTime(freq, t0);
    osc4.type = 'sine';
    osc4.frequency.setValueAtTime(freq * 2, t0);
    subGain.gain.setValueAtTime(0.28, t0);

    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.min(1800, Math.max(680, freq * 3.1)), t0);
    lp.Q.setValueAtTime(0.7, t0);

    const vol = Math.max(0.015, Math.min(0.26, gainPeak * 0.24));
    masterGain.gain.setValueAtTime(0.0001, t0);
    masterGain.gain.linearRampToValueAtTime(vol, t0 + 0.032);
    masterGain.gain.setValueAtTime(vol * 0.9, t0 + Math.max(0.05, durationSec - 0.04));
    masterGain.gain.exponentialRampToValueAtTime(0.0001, t0 + durationSec + 0.08);

    osc8.connect(lp);
    osc4.connect(subGain);
    subGain.connect(lp);
    lp.connect(masterGain);
    masterGain.connect(ctx.destination);

    osc8.start(t0);
    osc4.start(t0);
    osc8.stop(t0 + durationSec + 0.12);
    osc4.stop(t0 + durationSec + 0.12);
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
        const instKey = multiVoice && cfg?.instrument ? cfg.instrument : instrument;
        const baseVel = emphKey === null ? n.velocity : n.staffKey === emphKey ? 115 : 34;
        const vel = Math.max(1, Math.min(127, Math.round(baseVel * trackVol)));
        const durSec = Math.max(0.08, n.durationBeats * secPerBeat);
        maxDurMs = Math.max(maxDurMs, Math.min(1600, Math.round(durSec * 1000)));
        rollKeys.push({ midi: n.midi, color: cfg?.color ?? '#38bdf8' });
        if (instKey === 'reed_organ') {
          playWoodPipeOrganNote(n.midi, durSec, (baseVel / 127) * trackVol);
          continue;
        }
        const sf =
          (multiVoice && cfg?.instrument
            ? soundfontsMapRef.current.get(cfg.instrument)
            : undefined) ?? soundfontRef.current;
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
    if (practiceInputMode === 'off') {
      void switchPracticeInput('mic');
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
      loopCycleCountRef.current += 1;
      setLoopPassCount(loopCycleCountRef.current);
      if (
        tempoRampOnRef.current &&
        loopCycleCountRef.current % Math.max(1, tempoRampEveryRef.current) === 0 &&
        bpmRef.current < 210
      ) {
        setBpm((prev) => Math.min(210, prev + tempoRampStepRef.current));
      }
    }

    if (idx >= steps.length) {
      if (lStart !== null) {
        idx = lStart;
        stepIndexRef.current = idx;
        lastMetronomeBeatRef.current = -1;
        moveOsmdCursorToStep(idx);
        loopCycleCountRef.current += 1;
        setLoopPassCount(loopCycleCountRef.current);
        if (
          tempoRampOnRef.current &&
          loopCycleCountRef.current % Math.max(1, tempoRampEveryRef.current) === 0 &&
          bpmRef.current < 210
        ) {
          setBpm((prev) => Math.min(210, prev + tempoRampStepRef.current));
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
      const cel = cursor.cursorElement;
      if (cel) {
        stepPosCacheRef.current.set(idx, {
          xPx: (cel.offsetLeft || 0) + 8,
          yPx: Math.max(8, (cel.offsetTop || 14) - 8),
        });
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

  /** Computes normalized X fraction within a measure using OSMD's actual note-entry coordinates
   * so Measure 1 clef, key signature & time signature headers never shift clicks off Beat 1. */
  const computeNoteContentFracX = (
    staffMeasures: Array<{ staffEntries?: Array<{ PositionAndShape?: { AbsolutePosition?: { x: number } } }> }>,
    boxLeft: number,
    boxRight: number,
    clickX: number,
    unitPx: number
  ): number => {
    const entryXs: number[] = [];
    for (const gm of staffMeasures) {
      for (const se of gm?.staffEntries ?? []) {
        const ex = se?.PositionAndShape?.AbsolutePosition?.x;
        if (typeof ex === 'number' && Number.isFinite(ex)) {
          entryXs.push(ex * unitPx);
        }
      }
    }
    if (entryXs.length >= 2) {
      entryXs.sort((a, b) => a - b);
      // Merge identical beat X columns across treble & bass staves
      const uniqueCols: number[] = [entryXs[0]];
      for (let i = 1; i < entryXs.length; i++) {
        if (entryXs[i] - uniqueCols[uniqueCols.length - 1] > 5) {
          uniqueCols.push(entryXs[i]);
        }
      }
      if (uniqueCols.length >= 2) {
        let bestIdx = 0;
        let bestDist = Math.abs(clickX - uniqueCols[0]);
        for (let i = 1; i < uniqueCols.length; i++) {
          const d = Math.abs(clickX - uniqueCols[i]);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        return bestIdx / uniqueCols.length;
      }
    }
    const contentLeft = entryXs.length === 1 ? Math.max(boxLeft, entryXs[0] - 8) : boxLeft;
    return Math.max(0, Math.min(0.99, (clickX - contentLeft) / Math.max(12, boxRight - contentLeft)));
  };

  /** Click/tap directly on the rendered MusicXML score (including measure 1!) to move playback cursor. */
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
        bestFracX = computeNoteContentFracX(staffMeasures, left, right, clickX, unitPx);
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

    if (!musicXmlUrl || stepsRef.current.length === 0) {
      setNoXmlHint(true);
      return;
    }

    setNoXmlHint(false);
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
    setMidiOutputs(res.outputs);
    const saved = loadMidiPortSelection();
    const inId = saved.inId || res.inputs[0]?.id || '';
    const outId = saved.outId || res.outputs[0]?.id || '';
    setSelectedMidiInId(inId);
    setSelectedMidiOutId(outId);
    setMidiBindings(loadMidiBindings());
  }, []);

  useEffect(() => {
    void refreshMidiPorts();
    const onMidiConfig = () => {
      const saved = loadMidiPortSelection();
      setSelectedMidiInId(saved.inId);
      setSelectedMidiOutId(saved.outId);
      setMidiBindings(loadMidiBindings());
    };
    window.addEventListener('musiscan-midi-config', onMidiConfig);
    return () => window.removeEventListener('musiscan-midi-config', onMidiConfig);
  }, [refreshMidiPorts]);

  useEffect(() => {
    if (!selectedMidiInId) return;
    return subscribeMidiInput(selectedMidiInId, (ev: MidiEvent) => {
      if (ev.type === 'noteon') {
        setActiveMidiInNotes((prev) => (prev.includes(ev.data1) ? prev : [...prev, ev.data1]));
      } else if (ev.type === 'noteoff') {
        setActiveMidiInNotes((prev) => prev.filter((n) => n !== ev.data1));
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
      } else if (matchesMidiBinding(ev, midiBindings.playPause)) {
        void handlePlayPause();
      }
    });
  }, [
    displayMode,
    goNextScanPage,
    goPrevScanPage,
    handlePlayPause,
    midiBindings,
    originalPages.length,
    selectedMidiInId,
  ]);

  const switchDisplayMode = (nextMode: DisplayMode) => {
    setDisplayMode(nextMode);
  };

  const toggleStudioPopup = (target: 'player' | 'metro' | 'pen' | 'practice') => {
    if (activePopup === target) {
      if (target === 'pen') {
        setDrawTool('off');
        setSelectedAnn(null);
      }
      setActivePopup(null);
      return;
    }
    if (target === 'pen') {
      setDrawTool((cur) => (cur === 'off' ? 'pen' : cur));
    } else if (drawTool !== 'off') {
      setDrawTool('off');
      setSelectedAnn(null);
    }
    setActivePopup(target);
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

  const isStrokeInCurrentView = (st: AnnotationStroke, scope: 'scan' | 'score'): boolean => {
    const itemScope = st.viewScope ?? 'score';
    if (itemScope !== scope) return false;
    if (scope === 'scan' && st.pageIdx !== undefined && st.pageIdx !== scanPageIdx) return false;
    return true;
  };

  const isStampInCurrentView = (sm: AnnotationStamp, scope: 'scan' | 'score'): boolean => {
    const itemScope = sm.viewScope ?? 'score';
    if (itemScope !== scope) return false;
    if (scope === 'scan' && sm.pageIdx !== undefined && sm.pageIdx !== scanPageIdx) return false;
    return true;
  };

  const updateSelectedStamp = (patch: Partial<AnnotationStamp>) => {
    if (!selectedAnn || selectedAnn.kind !== 'stamp') return;
    setStamps((prev) => {
      const next = prev.map((s) => (s.id === selectedAnn.id ? { ...s, ...patch } : s));
      if (projectId) forscoreStore.saveStamps(projectId, next);
      return next;
    });
  };

  const updateSelectedStroke = (patch: Partial<AnnotationStroke>) => {
    if (!selectedAnn || selectedAnn.kind !== 'stroke') return;
    setAnnotations((prev) => {
      const next = prev.map((st) => (st.id === selectedAnn.id ? { ...st, ...patch } : st));
      if (projectId) forscoreStore.saveAnnotations(projectId, next);
      return next;
    });
  };

  const deleteSelectedAnnotation = () => {
    if (!selectedAnn) return;
    if (selectedAnn.kind === 'stamp') {
      setStamps((prev) => {
        const next = prev.filter((s) => s.id !== selectedAnn.id);
        if (projectId) forscoreStore.saveStamps(projectId, next);
        return next;
      });
    } else {
      setAnnotations((prev) => {
        const next = prev.filter((st) => st.id !== selectedAnn.id);
        if (projectId) forscoreStore.saveAnnotations(projectId, next);
        return next;
      });
    }
    setSelectedAnn(null);
  };

  const eraseNearbyStrokes = (pt: [number, number], scope: 'scan' | 'score') => {
    const [px, py] = pt;
    setAnnotations((prev) => {
      const next = prev.filter(
        (st) =>
          (st.layer ?? 1) !== activeLayer ||
          !isStrokeInCurrentView(st, scope) ||
          !st.points.some(([x, y]) => Math.hypot(x - px, y - py) < 26)
      );
      if (next.length !== prev.length && projectId) {
        forscoreStore.saveAnnotations(projectId, next);
      }
      return next;
    });
    setStamps((prev) => {
      const next = prev.filter(
        (sm) =>
          sm.layer !== activeLayer ||
          !isStampInCurrentView(sm, scope) ||
          Math.hypot(sm.x - px, sm.y - py) >= 34
      );
      if (next.length !== prev.length && projectId) {
        forscoreStore.saveStamps(projectId, next);
      }
      return next;
    });
    if (scope === 'scan') {
      setJumpLinks((prev) => {
        const next = prev.filter(
          (lnk) => lnk.fromPage !== scanPageIdx || Math.hypot(lnk.x - px, lnk.y - py) >= 34
        );
        if (next.length !== prev.length && projectId) {
          forscoreStore.saveJumpLinks(projectId, next);
        }
        return next;
      });
    }
  };

  const handleDrawPointerDown = (
    e: React.PointerEvent<SVGSVGElement>,
    scope: 'scan' | 'score'
  ) => {
    if (drawTool === 'off') return;
    e.stopPropagation();
    e.preventDefault();
    const pt = toNormPoint(e);

    if (drawTool === 'select') {
      const hitStamp = [...stamps]
        .reverse()
        .find(
          (sm) =>
            isLayerVisible(sm.layer) &&
            isStampInCurrentView(sm, scope) &&
            Math.hypot(sm.x - pt[0], sm.y - pt[1]) < 46
        );
      if (hitStamp) {
        setSelectedAnn({ kind: 'stamp', id: hitStamp.id });
        setDrawColor(hitStamp.color);
        dragAnnOriginRef.current = pt;
        drawingPointerIdRef.current = e.pointerId;
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
      const hitStroke = [...annotations]
        .reverse()
        .find(
          (st) =>
            isLayerVisible(st.layer) &&
            isStrokeInCurrentView(st, scope) &&
            st.points.some(([x, y]) => Math.hypot(x - pt[0], y - pt[1]) < 32)
        );
      if (hitStroke) {
        setSelectedAnn({ kind: 'stroke', id: hitStroke.id });
        setDrawColor(hitStroke.color);
        dragAnnOriginRef.current = pt;
        drawingPointerIdRef.current = e.pointerId;
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
      setSelectedAnn(null);
      return;
    }

    if (drawTool !== 'eraser' && !isLayerVisible(activeLayer)) {
      persistLayers(layers.map((l) => (l.id === activeLayer ? { ...l, visible: true } : l)));
    }
    if (drawTool === 'eraser') {
      drawingPointerIdRef.current = e.pointerId;
      e.currentTarget.setPointerCapture(e.pointerId);
      eraseNearbyStrokes(pt, scope);
      return;
    }
    if (drawTool === 'stamp' || drawTool === 'text') {
      const textVal = drawTool === 'stamp' ? activeStampText : customTextInput.trim() || 'Text';
      const nextStamp: AnnotationStamp = {
        id: `sm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        layer: activeLayer,
        viewScope: scope,
        ...(scope === 'scan' ? { pageIdx: scanPageIdx } : {}),
        x: pt[0],
        y: pt[1],
        text: textVal,
        color: drawColor,
        size: drawTool === 'stamp' ? stampSize : textSize,
        bold: drawTool === 'stamp' ? true : textBold,
        italic: drawTool === 'stamp' ? false : textItalic,
      };
      setStamps((prev) => {
        const next = [...prev, nextStamp];
        if (projectId) forscoreStore.saveStamps(projectId, next);
        return next;
      });
      setSelectedAnn({ kind: 'stamp', id: nextStamp.id });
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

    const isHl = drawTool === 'highlight';
    drawingPointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    setActiveStroke({
      id: `st-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      layer: activeLayer,
      viewScope: scope,
      ...(scope === 'scan' ? { pageIdx: scanPageIdx } : {}),
      color: drawColor,
      width: isHl ? highlightWidth : penWidth,
      opacity: isHl ? 0.34 : 0.92,
      points: [pt],
    });
  };

  const handleDrawPointerMove = (
    e: React.PointerEvent<SVGSVGElement>,
    scope: 'scan' | 'score'
  ) => {
    if (drawingPointerIdRef.current !== e.pointerId || drawTool === 'off') return;
    e.preventDefault();
    const pt = toNormPoint(e);
    if (drawTool === 'eraser') {
      eraseNearbyStrokes(pt, scope);
      return;
    }
    if (drawTool === 'select' && resizeDragRef.current) {
      e.preventDefault();
      const rd = resizeDragRef.current;
      const sx = Math.max(0.25, Math.abs(pt[0] - rd.origCx) / Math.max(18, rd.origHalfW));
      const sy = Math.max(0.25, Math.abs(pt[1] - rd.origCy) / Math.max(18, rd.origHalfH));
      if (rd.kind === 'stamp') {
        setStamps((prev) =>
          prev.map((s) =>
            s.id === rd.id
              ? {
                  ...s,
                  scaleX: Math.max(0.4, Math.min(4.5, +(rd.origScaleX * sx).toFixed(2))),
                  scaleY: Math.max(0.4, Math.min(4.5, +(rd.origScaleY * sy).toFixed(2))),
                }
              : s
          )
        );
      } else {
        setAnnotations((prev) =>
          prev.map((st) =>
            st.id === rd.id
              ? {
                  ...st,
                  points: rd.origPts.map(([px, py]) => [
                    Math.max(0, Math.min(1000, rd.origCx + (px - rd.origCx) * sx)),
                    Math.max(0, Math.min(1000, rd.origCy + (py - rd.origCy) * sy)),
                  ]),
                }
              : st
          )
        );
      }
      return;
    }
    if (drawTool === 'select' && selectedAnn && dragAnnOriginRef.current) {
      const dx = pt[0] - dragAnnOriginRef.current[0];
      const dy = pt[1] - dragAnnOriginRef.current[1];
      dragAnnOriginRef.current = pt;
      if (selectedAnn.kind === 'stamp') {
        setStamps((prev) =>
          prev.map((s) =>
            s.id === selectedAnn.id
              ? {
                  ...s,
                  x: Math.max(10, Math.min(990, s.x + dx)),
                  y: Math.max(10, Math.min(990, s.y + dy)),
                }
              : s
          )
        );
      } else {
        setAnnotations((prev) =>
          prev.map((st) =>
            st.id === selectedAnn.id
              ? {
                  ...st,
                  points: st.points.map(([x, y]) => [
                    Math.max(0, Math.min(1000, x + dx)),
                    Math.max(0, Math.min(1000, y + dy)),
                  ]),
                }
              : st
          )
        );
      }
      return;
    }
    setActiveStroke((prev) => (prev ? { ...prev, points: [...prev.points, pt] } : null));
  };

  const handleDrawPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (drawingPointerIdRef.current !== e.pointerId) return;
    drawingPointerIdRef.current = null;
    dragAnnOriginRef.current = null;
    resizeDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (drawTool === 'select' && selectedAnn && projectId) {
      forscoreStore.saveStamps(projectId, stamps);
      forscoreStore.saveAnnotations(projectId, annotations);
      return;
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
  const midiInMatchesPlayback =
    practiceInputMode === 'midi' &&
    activeMidiInNotes.some((played) =>
      pitchCompareSet.some((m) => ((m % 12) + 12) % 12 === ((played % 12) + 12) % 12)
    );
  const micMatchesPlayback =
    !!micReading &&
    pitchCompareSet.some((m) => ((m % 12) + 12) % 12 === ((micReading.midi % 12) + 12) % 12);

  const practiceVoiceLabel =
    practiceTargetStaffKey !== null
      ? staffTracks.find((t) => t.staffKey === practiceTargetStaffKey)?.label
      : staffTracks.find((t) => t.muted)?.label;

  useEffect(() => {
    const onMidiSync = () => {
      const sel = loadMidiPortSelection();
      setSelectedMidiInId(sel.inId);
      setSelectedMidiOutId(sel.outId);
      setMidiBindings(loadMidiBindings());
    };
    window.addEventListener('musiscan:midi-changed', onMidiSync);
    return () => window.removeEventListener('musiscan:midi-changed', onMidiSync);
  }, []);

  const activeScanPlayhead = (() => {
    if (!activeScanMeasureBox) return null;
    const mSteps = stepsRef.current.filter((s) => s.measureNumber === activeScanMeasureBox.measure);
    const idxInMeasure = mSteps.findIndex((s) => s.index === currentStepIdx);
    const frac =
      mSteps.length > 0 && idxInMeasure >= 0
        ? (idxInMeasure + 0.35) / mSteps.length
        : 0.12;
    const clampedFrac = Math.max(0.03, Math.min(0.97, frac));
    return {
      xPct:
        (activeScanMeasureBox.x0 +
          clampedFrac * (activeScanMeasureBox.x1 - activeScanMeasureBox.x0)) *
        100,
      yPct: activeScanMeasureBox.y0 * 100,
      hPct: Math.max(4, (activeScanMeasureBox.y1 - activeScanMeasureBox.y0) * 100),
    };
  })();

  const activePitchEval: 'in-tune' | 'near' | 'off' | null = (() => {
    if (!micActive && practiceInputMode !== 'midi') return null;
    if (practiceInputMode === 'midi') {
      if (activeMidiInNotes.length === 0) return null;
      return midiInMatchesPlayback ? 'in-tune' : 'off';
    }
    if (!micReading) return null;
    if (micMatchesPlayback) {
      return Math.abs(micReading.cents) <= 18 ? 'in-tune' : 'near';
    }
    return 'off';
  })();

  // Record SingStar-style persistent note pitch bars above played/sung notes in MusicXML view
  useEffect(() => {
    if (!activePitchEval || !isPlaying || displayMode === 'scan') return;
    const pos = stepPosCacheRef.current.get(currentStepIdx);
    const curStep = stepsRef.current[currentStepIdx];
    const nextStep = stepsRef.current[currentStepIdx + 1];
    const nextPos = nextStep ? stepPosCacheRef.current.get(currentStepIdx + 1) : null;
    if (!pos && !osmdRef.current?.cursor?.cursorElement) return;
    const cel = osmdRef.current?.cursor?.cursorElement;
    const xPx = pos?.xPx ?? (cel ? (cel.offsetLeft || 0) + 8 : 0);
    const yPx = pos?.yPx ?? (cel ? Math.max(8, (cel.offsetTop || 14) - 8) : 12);
    const stepDurBeats =
      curStep && nextStep ? Math.max(0.25, nextStep.beat - curStep.beat) : 1;
    const dx = nextPos && nextPos.xPx > xPx + 8 && Math.abs(nextPos.yPx - yPx) < 40
      ? Math.min(54, Math.max(18, nextPos.xPx - xPx - 4))
      : Math.min(44, Math.max(16, Math.round(stepDurBeats * 22)));
    const prev = pitchEvalMapRef.current.get(currentStepIdx);
    if (prev && prev.status === activePitchEval) return;
    pitchEvalMapRef.current.set(currentStepIdx, {
      stepIndex: currentStepIdx,
      xPx,
      yPx,
      widthPx: dx,
      status: activePitchEval,
    });
    if (pitchEvalMapRef.current.size > 260) {
      const firstKey = pitchEvalMapRef.current.keys().next().value;
      if (firstKey !== undefined) pitchEvalMapRef.current.delete(firstKey);
    }
    setPitchEvalHistory(Array.from(pitchEvalMapRef.current.values()));
  }, [activePitchEval, currentStepIdx, displayMode, isPlaying]);

  // Score Editor v1 XML mutation & touch-drag-release pitch placement
  const applyXmlEdit = useCallback(
    (nextXml: string) => {
      const current = editedXml ?? rawXmlRef.current;
      if (current && current !== nextXml) {
        setEditorUndoStack((prev) => [...prev.slice(-24), current]);
        setEditorRedoStack([]);
      }
      rawXmlRef.current = nextXml;
      setEditedXml(nextXml);
      setEditorDirty(true);
      onDirtyChange?.(true);
    },
    [editedXml, onDirtyChange]
  );

  const handleUndoEditor = () => {
    setEditorUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const prevXml = prev[prev.length - 1];
      const cur = editedXml ?? rawXmlRef.current;
      if (cur) setEditorRedoStack((r) => [...r, cur]);
      rawXmlRef.current = prevXml;
      setEditedXml(prevXml);
      const stillDirty = prev.length > 1;
      setEditorDirty(stillDirty);
      onDirtyChange?.(stillDirty);
      return prev.slice(0, -1);
    });
  };

  const handleRedoEditor = () => {
    setEditorRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const nextXml = prev[prev.length - 1];
      const cur = editedXml ?? rawXmlRef.current;
      if (cur) setEditorUndoStack((u) => [...u, cur]);
      rawXmlRef.current = nextXml;
      setEditedXml(nextXml);
      setEditorDirty(true);
      onDirtyChange?.(true);
      return prev.slice(0, -1);
    });
  };

  const handleSaveEditor = async () => {
    if (!onSaveMusicXml || !rawXmlRef.current) return;
    setEditorSaving(true);
    try {
      await onSaveMusicXml(rawXmlRef.current);
      setEditorDirty(false);
      onDirtyChange?.(false);
      setEditorUndoStack([]);
      setEditorRedoStack([]);
    } finally {
      setEditorSaving(false);
    }
  };

  const handleCloseEditor = () => {
    if (editorDirty && !window.confirm('Ungespeicherte Noten-Änderungen verwerfen?')) {
      return;
    }
    if (editorDirty) {
      setEditedXml(null);
      setEditorDirty(false);
      onDirtyChange?.(false);
      setEditorUndoStack([]);
      setEditorRedoStack([]);
    }
    setSelectedEditNote(null);
    setEditorActive(false);
  };

  const hitTestEditorMeasure = (
    clientX: number,
    clientY: number
  ): { measureNum: number; staff: number; yFrac: number; xFrac: number } | null => {
    const osmd = osmdRef.current;
    const container = containerRef.current;
    if (!osmd || !container) return null;
    const svg = container.querySelector('svg');
    if (!svg) return null;
    const svgRect = svg.getBoundingClientRect();
    const clickX = clientX - svgRect.left;
    const clickY = clientY - svgRect.top;
    const unitPx = 10 * osmd.zoom;
    const measureList = osmd.GraphicSheet?.MeasureList;
    if (!measureList || measureList.length === 0) return null;

    let bestM = -1;
    let bestStaff = editorTargetStaff;
    let bestDist = Infinity;
    let bestYFrac = 0.5;
    let bestXFrac = 0.5;

    for (let mIdx = 0; mIdx < measureList.length; mIdx++) {
      const staffMeasures = measureList[mIdx];
      if (!staffMeasures) continue;
      for (let sIdx = 0; sIdx < staffMeasures.length; sIdx++) {
        const gm = staffMeasures[sIdx];
        const bb = gm?.PositionAndShape;
        if (!bb?.AbsolutePosition || !bb?.Size) continue;
        const x0 = (bb.AbsolutePosition.x + (bb.BorderLeft ?? 0)) * unitPx;
        const x1 = (bb.AbsolutePosition.x + (bb.BorderRight ?? bb.Size.width)) * unitPx;
        const y0 = (bb.AbsolutePosition.y + (bb.BorderTop ?? 0)) * unitPx;
        const y1 = (bb.AbsolutePosition.y + (bb.BorderBottom ?? bb.Size.height)) * unitPx;
        const dx = clickX < x0 ? x0 - clickX : clickX > x1 ? clickX - x1 : 0;
        const dy = clickY < y0 ? y0 - clickY : clickY > y1 ? clickY - y1 : 0;
        const dist = dx + dy * 2;
        if (dist < bestDist) {
          bestDist = dist;
          bestM = mIdx + 1;
          bestStaff = sIdx + 1;
          bestYFrac = Math.max(0, Math.min(1, (clickY - (y0 - 12)) / Math.max(24, y1 - y0 + 24)));
          bestXFrac = computeNoteContentFracX([gm], x0, x1, clickX, unitPx);
        }
      }
    }
    if (bestM < 1) return null;
    return { measureNum: bestM, staff: bestStaff, yFrac: bestYFrac, xFrac: bestXFrac };
  };

  const handleEditorPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!editorActive || editorMode !== 'classic' || displayMode !== 'score') return;
    if ((e.target as HTMLElement)?.closest('button, input, select')) return;
    const hit = hitTestEditorMeasure(e.clientX, e.clientY);
    if (!hit) return;
    setHwMeasureNum(hit.measureNum);

    const curXml = editedXml ?? rawXmlRef.current;
    if (!curXml) return;
    const notesInM = listMeasureNotes(curXml, hit.measureNum);
    const staffNotes = notesInM.filter((n) => n.staff === hit.staff && !n.isChord);

    if (editorSubMode === 'select') {
      if (staffNotes.length > 0) {
        const pick =
          staffNotes[Math.min(staffNotes.length - 1, Math.floor(hit.xFrac * staffNotes.length))];
        setSelectedEditNote(pick);
      } else if (notesInM.length > 0) {
        const pick = notesInM[Math.min(notesInM.length - 1, Math.floor(hit.xFrac * notesInM.length))];
        setSelectedEditNote(pick);
      }
      return;
    }

    // Input mode: release commits; dragging lets the user dial the exact pitch smoothly!
    e.currentTarget.setPointerCapture(e.pointerId);
    const pitch = yRatioToPitch(hit.yFrac, hit.staff);
    const atNote =
      staffNotes.length > 0
        ? staffNotes[Math.min(staffNotes.length - 1, Math.floor(hit.xFrac * staffNotes.length))]
        : undefined;
    const preview = {
      clientX: e.clientX,
      clientY: e.clientY,
      measureNum: hit.measureNum,
      staff: hit.staff,
      step: pitch.step,
      octave: pitch.octave,
      atNoteIndex: editorChordMode || atNote?.isRest ? atNote?.noteIndex : undefined,
    };
    editorDragRef.current = preview;
    setDragPreview(preview);
  };

  const handleEditorPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const active = editorDragRef.current;
    if (!active) return;
    const hit = hitTestEditorMeasure(e.clientX, e.clientY);
    const yFrac = hit && hit.measureNum === active.measureNum ? hit.yFrac : undefined;
    const deltaOctY = (active.clientY - e.clientY) / 140;
    const computedFrac = yFrac ?? Math.max(0, Math.min(1, 0.5 - deltaOctY));
    const pitch = yRatioToPitch(computedFrac, active.staff);
    const next = {
      ...active,
      clientX: e.clientX,
      clientY: e.clientY,
      step: pitch.step,
      octave: pitch.octave,
    };
    editorDragRef.current = next;
    setDragPreview(next);
  };

  const handleEditorPointerUp = () => {
    const active = editorDragRef.current;
    if (!active) return;
    editorDragRef.current = null;
    setDragPreview(null);
    const curXml = editedXml ?? rawXmlRef.current;
    if (!curXml) return;
    const nextXml = insertNoteInMeasure(curXml, active.measureNum, {
      staff: active.staff,
      step: active.step,
      octave: active.octave,
      alter: editorAccidental,
      durationType: editorDur,
      dots: editorDots > 0 ? editorDots : editorDotted ? 1 : 0,
      isRest: editorIsRest,
      isChord: editorChordMode,
      isTriplet: editorTripletMode,
      atNoteIndex: active.atNoteIndex,
    });
    applyXmlEdit(nextXml);
  };

  const drawHwStrokesOnCanvas = () => {
    const canvas = hwCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    // Faint 5 staff guide lines
    ctx.strokeStyle = 'rgba(100, 116, 139, 0.35)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 5; i++) {
      const y = Math.round(h * (0.25 + i * 0.125));
      ctx.beginPath();
      ctx.moveTo(8, y);
      ctx.lineTo(w - 8, y);
      ctx.stroke();
    }
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const st of hwStrokesRef.current) {
      if (st.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(st[0].x, st[0].y);
      for (let i = 1; i < st.length; i++) {
        ctx.lineTo(st[i].x, st[i].y);
      }
      ctx.stroke();
    }
  };

  const clearHwPad = () => {
    hwStrokesRef.current = [];
    setHwHasInk(false);
    drawHwStrokesOnCanvas();
  };

  const commitHwInkToScore = () => {
    const canvas = hwCanvasRef.current;
    const curXml = editedXml ?? rawXmlRef.current;
    if (!canvas || !curXml || hwStrokesRef.current.length === 0) return;
    const res = recognizeHandwrittenStroke(hwStrokesRef.current, canvas.height);
    const pitch = yRatioToPitch(res.yCenterFrac, hwStaff);
    const nextXml = insertNoteInMeasure(curXml, Math.max(1, Math.min(totalMeasures || 999, hwMeasureNum)), {
      staff: hwStaff,
      step: pitch.step,
      octave: pitch.octave,
      alter: editorAccidental,
      durationType: res.durationType,
      dotted: res.dotted,
      isRest: res.isRest,
    });
    applyXmlEdit(nextXml);
    clearHwPad();
  };

  const openLibraryAction = onOpenLibrary ?? onOpenProjectPicker;

  const selectedStampItem =
    selectedAnn?.kind === 'stamp' ? stamps.find((s) => s.id === selectedAnn.id) ?? null : null;
  const selectedStrokeItem =
    selectedAnn?.kind === 'stroke'
      ? annotations.find((s) => s.id === selectedAnn.id) ?? null
      : null;

  const handleTransferAnnotationsBetweenViews = (fromScope: 'scan' | 'score') => {
    const toScope: 'scan' | 'score' = fromScope === 'scan' ? 'score' : 'scan';
    const pageCount = Math.max(1, originalPages.length);
    const mapYToTarget = (y: number, srcPage?: number): number => {
      if (fromScope === 'scan' && toScope === 'score') {
        const pIdx = srcPage ?? scanPageIdx;
        return Math.max(0, Math.min(1000, ((pIdx * 1000 + y) / pageCount)));
      }
      if (fromScope === 'score' && toScope === 'scan') {
        const scaled = y * pageCount;
        const localY = scaled - scanPageIdx * 1000;
        return Math.max(10, Math.min(990, localY));
      }
      return y;
    };

    const srcStrokes = annotations.filter(
      (st) => (st.layer ?? 1) === activeLayer && isStrokeInCurrentView(st, fromScope)
    );
    const srcStamps = stamps.filter(
      (sm) => sm.layer === activeLayer && isStampInCurrentView(sm, fromScope)
    );
    if (srcStrokes.length === 0 && srcStamps.length === 0) return;

    const stamp = Date.now().toString(36);
    const clonedStrokes: AnnotationStroke[] = srcStrokes.map((st, idx) => ({
      ...st,
      id: `st-tr-${stamp}-${idx}`,
      viewScope: toScope,
      ...(toScope === 'scan' ? { pageIdx: scanPageIdx } : { pageIdx: undefined }),
      points: st.points.map(([x, y]) => [x, mapYToTarget(y, st.pageIdx)]),
    }));
    const clonedStamps: AnnotationStamp[] = srcStamps.map((sm, idx) => ({
      ...sm,
      id: `sm-tr-${stamp}-${idx}`,
      viewScope: toScope,
      ...(toScope === 'scan' ? { pageIdx: scanPageIdx } : { pageIdx: undefined }),
      y: mapYToTarget(sm.y, sm.pageIdx),
    }));

    const nextStrokes = [...annotations, ...clonedStrokes];
    const nextStamps = [...stamps, ...clonedStamps];
    setAnnotations(nextStrokes);
    setStamps(nextStamps);
    if (projectId) {
      forscoreStore.saveAnnotations(projectId, nextStrokes);
      forscoreStore.saveStamps(projectId, nextStamps);
    }
    setLayerMenuOpen(false);
    setDisplayMode(toScope);
  };

  const renderResizeFrame = (scope: 'scan' | 'score') => {
    if (drawTool !== 'select' || !selectedAnn) return null;
    if (selectedAnn.kind === 'stamp') {
      const sm = stamps.find(
        (s) => s.id === selectedAnn.id && isLayerVisible(s.layer) && isStampInCurrentView(s, scope)
      );
      if (!sm) return null;
      const sx = sm.scaleX ?? 1;
      const sy = sm.scaleY ?? 1;
      const baseSz = sm.size ?? 26;
      const halfW = Math.max(24, (sm.text.length * baseSz * 0.36 + 12) * sx);
      const halfH = Math.max(18, (baseSz * 0.68 + 8) * sy);
      const x0 = sm.x - halfW;
      const y0 = sm.y - halfH;
      const x1 = sm.x + halfW;
      const y1 = sm.y + halfH;
      const corners: Array<[number, number]> = [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ];
      return (
        <g>
          <rect
            x={x0}
            y={y0}
            width={Math.max(12, x1 - x0)}
            height={Math.max(12, y1 - y0)}
            fill="none"
            stroke="var(--sky)"
            strokeWidth={1.6}
            strokeDasharray="6 4"
            pointerEvents="none"
          />
          {corners.map(([cx, cy], ci) => (
            <rect
              key={ci}
              className="ann-resize-handle"
              x={cx - 8}
              y={cy - 8}
              width={16}
              height={16}
              rx={3}
              fill="var(--surface)"
              stroke="var(--sky)"
              strokeWidth={2}
              onPointerDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                drawingPointerIdRef.current = e.pointerId;
                e.currentTarget.ownerSVGElement?.setPointerCapture(e.pointerId);
                resizeDragRef.current = {
                  kind: 'stamp',
                  id: sm.id,
                  startPt: [cx, cy],
                  origCx: sm.x,
                  origCy: sm.y,
                  origHalfW: Math.max(18, (sm.text.length * baseSz * 0.36 + 12)),
                  origHalfH: Math.max(16, (baseSz * 0.68 + 8)),
                  origPts: [],
                  origScaleX: sx,
                  origScaleY: sy,
                };
              }}
            />
          ))}
        </g>
      );
    }

    const st = annotations.find(
      (a) => a.id === selectedAnn.id && isLayerVisible(a.layer) && isStrokeInCurrentView(a, scope)
    );
    if (!st || st.points.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of st.points) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    const pad = 12;
    const x0 = minX - pad;
    const y0 = minY - pad;
    const x1 = maxX + pad;
    const y1 = maxY + pad;
    const cx0 = (minX + maxX) / 2;
    const cy0 = (minY + maxY) / 2;
    const halfW = Math.max(18, (maxX - minX) / 2);
    const halfH = Math.max(18, (maxY - minY) / 2);
    const corners: Array<[number, number]> = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ];
    return (
      <g>
        <rect
          x={x0}
          y={y0}
          width={Math.max(12, x1 - x0)}
          height={Math.max(12, y1 - y0)}
          fill="none"
          stroke="var(--sky)"
          strokeWidth={1.6}
          strokeDasharray="6 4"
          pointerEvents="none"
        />
        {corners.map(([hx, hy], ci) => (
          <rect
            key={ci}
            className="ann-resize-handle"
            x={hx - 8}
            y={hy - 8}
            width={16}
            height={16}
            rx={3}
            fill="var(--surface)"
            stroke="var(--sky)"
            strokeWidth={2}
            onPointerDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              drawingPointerIdRef.current = e.pointerId;
              e.currentTarget.ownerSVGElement?.setPointerCapture(e.pointerId);
              resizeDragRef.current = {
                kind: 'stroke',
                id: st.id,
                startPt: [hx, hy],
                origCx: cx0,
                origCy: cy0,
                origHalfW: halfW,
                origHalfH: halfH,
                origPts: st.points.map(([px, py]) => [px, py]),
                origScaleX: 1,
                origScaleY: 1,
              };
            }}
          />
        ))}
      </g>
    );
  };

  return (
    <div
      ref={stageRef}
      className={`practice-stage sheet-first-stage ${chromeHidden ? 'stage-chrome-hidden' : ''}`}
    >
      {beatFlash && (
        <div
          className={`metronome-flash-frame ${beatFlash === 'accent' ? 'is-accent' : ''}`}
          style={{ borderColor: metronomeVisualColor }}
          aria-hidden="true"
        />
      )}
      {chromeHidden && (
        <div className="fs-floating-toggle">
          <button
            type="button"
            className="fs-hamburger-btn"
            onClick={() => setChromeHidden(false)}
            title={t(lang, 'top.menu')}
            aria-label={t(lang, 'top.menu')}
          >
            <Menu size={16} />
          </button>
        </div>
      )}

      {/* Minimal Floating Top Pill (Glass Header) */}
      {!chromeHidden && (
        <div className="sheet-top-stack">
          <div className="sheet-top-pill">
            {openLibraryAction ? (
              <button
                type="button"
                className="sheet-title-btn"
                onClick={openLibraryAction}
                title={t(lang, 'dock.library')}
              >
                <span className="truncate">{title}</span>
                <ChevronDown size={14} style={{ flexShrink: 0 }} />
              </button>
            ) : (
              <div className="sheet-title-btn" title={title}>
                <strong className="truncate">{title}</strong>
              </div>
            )}

            <span className="sheet-progress-chip">
              {displayMode === 'scan' && originalPages.length > 0
                ? `${t(lang, 'top.pagePrefix')}${scanPageIdx + 1}/${originalPages.length}`
                : totalMeasures > 0
                  ? `${t(lang, 'top.measurePrefix')}${currentMeasure}/${totalMeasures}`
                  : hasOriginal
                    ? `${originalPages.length} ${t(lang, 'top.pagePrefix')}`
                    : t(lang, 'top.modeNotes')}
            </span>

            {displayMode === 'scan' && originalPages.length > 1 && (
              <div className="inline-scan-pager">
                <button
                  type="button"
                  className="btn-icon"
                  disabled={scanPageIdx === 0 && !halfPageSplit}
                  onClick={goPrevScanPage}
                  title="Vorherige Seite"
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  className="btn-icon"
                  disabled={scanPageIdx >= originalPages.length - 1}
                  onClick={goNextScanPage}
                  title="Nächste Seite"
                >
                  <ChevronRight size={14} />
                </button>
                <button
                  type="button"
                  className={`ab-btn ${halfPageMode ? 'set' : ''}`}
                  onClick={() =>
                    setHalfPageMode((m) => {
                      if (m) setHalfPageSplit(false);
                      return !m;
                    })
                  }
                  title="Halbseitiges Umblättern"
                >
                  ½
                </button>
              </div>
            )}

            <div className="segmented sheet-mode-tabs">
              <button
                type="button"
                className={displayMode === 'score' ? 'active' : ''}
                onClick={() => switchDisplayMode('score')}
                disabled={!musicXmlUrl}
                title={t(lang, 'top.modeNotes')}
              >
                <Music size={13} /> <span className="hide-xs">{t(lang, 'top.modeNotes')}</span>
              </button>
              {hasOriginal && (
                <button
                  type="button"
                  className={displayMode === 'scan' ? 'active' : ''}
                  onClick={() => switchDisplayMode('scan')}
                  title={t(lang, 'top.modeScan')}
                >
                  <FileText size={13} /> <span className="hide-xs">{t(lang, 'top.modeScan')}</span>
                </button>
              )}
              {hasOriginal && musicXmlUrl && (
                <button
                  type="button"
                  className={`hide-sm ${displayMode === 'split' ? 'active' : ''}`}
                  onClick={() => switchDisplayMode('split')}
                  title="Vorlage & Notensatz nebeneinander"
                >
                  <Columns2 size={13} /> <span className="hide-md">Vergleich</span>
                </button>
              )}
            </div>

            {onOpenDetails && (
              <button
                type="button"
                className="sheet-icon-btn"
                onClick={onOpenDetails}
                title={t(lang, 'top.details')}
              >
                <FileCog size={16} />
              </button>
            )}
          </div>

          {noXmlHint && (
            <div className="setlist-practice-bar" role="status">
              <span className="tiny" style={{ flex: 1 }}>
                {t(lang, 'scan.noXmlPrompt')}
              </span>
              <div className="row gap-1">
                {onStartRecognizeCurrent && (
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    onClick={() => {
                      setNoXmlHint(false);
                      onStartRecognizeCurrent();
                    }}
                  >
                    {t(lang, 'scan.goScan')}
                  </button>
                )}
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => setNoXmlHint(false)}
                  title="Schließen"
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          )}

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

          {(micActive || practiceInputMode === 'midi') && (
            <div className="pitch-tracker-bar">
              <div className="row gap-2">
                {practiceInputMode === 'midi' ? (
                  <>
                    <Piano size={13} className="text-sky" />
                    <strong style={{ minWidth: 36 }}>
                      {activeMidiInNotes.length > 0 ? `#${activeMidiInNotes[0]}` : 'MIDI'}
                    </strong>
                    <span className="tiny muted">
                      {practiceVoiceLabel ? `Übe ${practiceVoiceLabel}…` : 'MIDI-Taste anspielen…'}
                    </span>
                    {midiInMatchesPlayback && <span className="badge badge-done">Treffer!</span>}
                  </>
                ) : (
                  <>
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
                  </>
                )}
              </div>
              {micActive && (
                <>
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
                </>
              )}
              {pitchEvalHistory.length > 0 && (
                <button
                  type="button"
                  className="ab-btn"
                  onClick={() => {
                    pitchEvalMapRef.current.clear();
                    setPitchEvalHistory([]);
                  }}
                  title="SingStar-Bewertungsbalken löschen"
                >
                  <RotateCcw size={11} /> Verlauf
                </button>
              )}
            </div>
          )}

          {/* Collapsible Score Editor v1 Toolbar (Classic MuseScore Input/Select + Handwriting) */}
          {editorActive && displayMode === 'score' && musicXmlUrl && (
            <div className="editor-dock-bar">
              <div className="editor-bar-row">
                <div className="editor-tool-group">
                  <div className="segmented">
                    <button
                      type="button"
                      className={editorMode === 'classic' ? 'active' : ''}
                      onClick={() => setEditorMode('classic')}
                    >
                      Klassisch
                    </button>
                    <button
                      type="button"
                      className={editorMode === 'handwriting' ? 'active' : ''}
                      onClick={() => setEditorMode('handwriting')}
                    >
                      Handschrift
                    </button>
                  </div>
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={() => setEditorToolbarCollapsed((c) => !c)}
                    title={editorToolbarCollapsed ? 'Werkzeuge aufklappen' : 'Werkzeuge einklappen'}
                  >
                    <ChevronDown
                      size={14}
                      style={{
                        transform: editorToolbarCollapsed ? 'rotate(180deg)' : 'none',
                        transition: 'transform 0.15s ease',
                      }}
                    />
                  </button>
                </div>

                <div className="editor-tool-group">
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    disabled={editorUndoStack.length === 0}
                    onClick={handleUndoEditor}
                    title="Rückgängig"
                  >
                    <Undo2 size={13} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    disabled={editorRedoStack.length === 0}
                    onClick={handleRedoEditor}
                    title="Wiederholen"
                  >
                    ↷
                  </button>
                  {onSaveMusicXml && (
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      disabled={!editorDirty || editorSaving}
                      onClick={() => void handleSaveEditor()}
                      title="Änderungen speichern"
                    >
                      {editorSaving ? <Loader2 size={13} className="spin" /> : <Save size={13} />}{' '}
                      <span className="hide-xs">Speichern</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={handleCloseEditor}
                    title="Editor schließen"
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>

              {!editorToolbarCollapsed && editorMode === 'classic' && (
                <>
                  <div className="editor-bar-row">
                    <div className="editor-tool-group">
                      <div className="segmented">
                        <button
                          type="button"
                          className={editorSubMode === 'input' ? 'active' : ''}
                          onClick={() => {
                            setEditorSubMode('input');
                            setSelectedEditNote(null);
                          }}
                        >
                          <PenTool size={12} /> Eingabe
                        </button>
                        <button
                          type="button"
                          className={editorSubMode === 'select' ? 'active' : ''}
                          onClick={() => setEditorSubMode('select')}
                        >
                          <MousePointer2 size={12} /> Auswählen
                        </button>
                      </div>
                      <button
                        type="button"
                        className={`ab-btn ${editorIsRest ? 'set' : ''}`}
                        onClick={() => setEditorIsRest((v) => !v)}
                        title="Zwischen Note & Pause umschalten"
                      >
                        {editorIsRest ? 'Pause' : '♩ Note'}
                      </button>
                      <button
                        type="button"
                        className={`ab-btn ${editorDotted ? 'set' : ''}`}
                        onClick={() => {
                          const next = !editorDotted;
                          setEditorDotted(next);
                          setEditorDots(next ? 1 : 0);
                        }}
                        title="Punktiert"
                      >
                        • Punkt
                      </button>
                      <button
                        type="button"
                        className={`ab-btn ${editorChordMode ? 'set' : ''}`}
                        onClick={() => setEditorChordMode((v) => !v)}
                        title="Akkord-Ton hinzufügen"
                      >
                        + Akkord
                      </button>
                      <button
                        type="button"
                        className={`ab-btn ${editorTripletMode ? 'set' : ''}`}
                        onClick={() => setEditorTripletMode((v) => !v)}
                        title="Triole (3:2)"
                      >
                        ³ Triole
                      </button>
                    </div>

                    <div className="editor-tool-group">
                      {(
                        [
                          { id: 'whole', label: '𝅝', title: 'Ganze Note / Pause' },
                          { id: 'half', label: '𝅗𝅥', title: 'Halbe Note / Pause' },
                          { id: 'quarter', label: '𝅘𝅥', title: 'Viertelnote / Pause' },
                          { id: 'eighth', label: '𝅘𝅥𝅮', title: 'Achtelnote / Pause' },
                          { id: '16th', label: '𝅘𝅥𝅯', title: 'Sechzehntelnote / Pause' },
                          { id: '32nd', label: '𝅘𝅥𝅰', title: 'Zweiunddreißigstel' },
                          { id: '64th', label: '𝅘𝅥𝅱', title: 'Vierundsechzigstel' },
                        ] as const
                      ).map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          className={`ab-btn editor-sym-btn ${editorDur === d.id ? 'loop-on' : ''}`}
                          onClick={() => setEditorDur(d.id)}
                          title={d.title}
                        >
                          {d.label}
                        </button>
                      ))}
                    </div>

                    {/* MuseScore-Style Collapsible Category Palettes Ribbon */}
                    <div className="editor-palette-strip">
                      {(
                        [
                          { id: 'notes', label: '♪ Noten & Werte' },
                          { id: 'articulation', label: '⌒ Vorzeichen & Bögen' },
                          { id: 'dynamics', label: '𝑓 Dynamik' },
                          { id: 'meter', label: '𝄞 Takt & Schlüssel' },
                          { id: 'repeats', label: '𝄇 Wiederh. & Ablauf' },
                        ] as const
                      ).map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          className={`ab-btn ${editorCategory === cat.id ? 'loop-on' : ''}`}
                          onClick={() => setEditorCategory((c) => (c === cat.id ? null : cat.id))}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {editorSubMode === 'select' && selectedEditNote && (
                    <div className="editor-bar-row" style={{ paddingTop: '0.2rem', borderTop: '1px solid var(--border)' }}>
                      <span className="tiny">
                        Auswahl T.{selectedEditNote.measureNumber}:{' '}
                        <strong>
                          {selectedEditNote.isRest
                            ? `Pause (${selectedEditNote.durationType})`
                            : `${selectedEditNote.step ?? ''}${
                                selectedEditNote.alter === 1 ? '♯' : selectedEditNote.alter === -1 ? '♭' : ''
                              }${selectedEditNote.octave ?? ''} · ${selectedEditNote.durationType}${
                                selectedEditNote.dots === 2 ? '..' : selectedEditNote.dotted ? '.' : ''
                              }`}
                        </strong>
                      </span>
                      <div className="editor-tool-group">
                        {!selectedEditNote.isRest && (
                          <>
                            <button
                              type="button"
                              className="ab-btn set"
                              onClick={() => {
                                const cur = editedXml ?? rawXmlRef.current;
                                if (!cur) return;
                                const next = modifyNoteInMeasure(
                                  cur,
                                  selectedEditNote.measureNumber,
                                  selectedEditNote.noteIndex,
                                  { stepDelta: 1 }
                                );
                                applyXmlEdit(next);
                              }}
                              title="Tonhöhe erhöhen"
                            >
                              <ArrowUp size={13} />
                            </button>
                            <button
                              type="button"
                              className="ab-btn set"
                              onClick={() => {
                                const cur = editedXml ?? rawXmlRef.current;
                                if (!cur) return;
                                const next = modifyNoteInMeasure(
                                  cur,
                                  selectedEditNote.measureNumber,
                                  selectedEditNote.noteIndex,
                                  { stepDelta: -1 }
                                );
                                applyXmlEdit(next);
                              }}
                              title="Tonhöhe verringern"
                            >
                              <ArrowDown size={13} />
                            </button>
                            <button
                              type="button"
                              className={`ab-btn ${selectedEditNote.hasTieStart ? 'loop-on' : ''}`}
                              onClick={() => {
                                const cur = editedXml ?? rawXmlRef.current;
                                if (!cur) return;
                                applyXmlEdit(
                                  toggleNoteTie(cur, selectedEditNote.measureNumber, selectedEditNote.noteIndex)
                                );
                              }}
                              title="Haltebogen umschalten"
                            >
                              ⌒ Tie
                            </button>
                            <button
                              type="button"
                              className={`ab-btn ${selectedEditNote.hasSlurStart ? 'loop-on' : ''}`}
                              onClick={() => {
                                const cur = editedXml ?? rawXmlRef.current;
                                if (!cur) return;
                                applyXmlEdit(
                                  toggleNoteSlur(cur, selectedEditNote.measureNumber, selectedEditNote.noteIndex)
                                );
                              }}
                              title="Bindebogen umschalten"
                            >
                              ⌢ Slur
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="ab-btn"
                          onClick={() => {
                            const cur = editedXml ?? rawXmlRef.current;
                            if (!cur) return;
                            const nextDots: EditorDots = ((selectedEditNote.dots + 1) % 3) as EditorDots;
                            applyXmlEdit(
                              modifyNoteInMeasure(
                                cur,
                                selectedEditNote.measureNumber,
                                selectedEditNote.noteIndex,
                                { durationType: editorDur, dots: nextDots }
                              )
                            );
                          }}
                          title="Punktierung zyklisch wechseln (. / ..)"
                        >
                          • Punkt
                        </button>
                        <button
                          type="button"
                          className="ab-btn"
                          style={{ color: 'var(--red)' }}
                          onClick={() => {
                            const cur = editedXml ?? rawXmlRef.current;
                            if (!cur) return;
                            const next = deleteNoteFromMeasure(
                              cur,
                              selectedEditNote.measureNumber,
                              selectedEditNote.noteIndex
                            );
                            applyXmlEdit(next);
                            setSelectedEditNote(null);
                          }}
                          title="Note in Pause wandeln / löschen"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  )}

                  {editorSubMode === 'input' && (
                    <span className="tiny muted">
                      Tippen &amp; vertikal ziehen platziert Note beim Loslassen · Paletten-Kategorien für Takte, Dynamik, Haltebögen &amp; Ablauf öffnen.
                    </span>
                  )}
                </>
              )}

              {!editorToolbarCollapsed && editorMode === 'handwriting' && (
                <div className="editor-hw-pad-wrap">
                  <div className="editor-bar-row">
                    <div className="editor-tool-group">
                      <span className="tiny muted">Ziel-Takt:</span>
                      <button
                        type="button"
                        className="ab-btn"
                        onClick={() => setHwMeasureNum((m) => Math.max(1, m - 1))}
                      >
                        −
                      </button>
                      <strong className="tiny">T.{hwMeasureNum}</strong>
                      <button
                        type="button"
                        className="ab-btn"
                        onClick={() => setHwMeasureNum((m) => Math.min(totalMeasures || 999, m + 1))}
                      >
                        +
                      </button>
                      {staffTracks.length >= 2 && (
                        <button
                          type="button"
                          className="ab-btn set"
                          onClick={() => setHwStaff((s) => (s === 1 ? 2 : 1))}
                        >
                          System {hwStaff}
                        </button>
                      )}
                    </div>
                    <div className="editor-tool-group">
                      <button type="button" className="ab-btn" onClick={clearHwPad}>
                        Leeren
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-xs"
                        disabled={!hwHasInk}
                        onClick={commitHwInkToScore}
                      >
                        <Check size={12} /> Übernehmen
                      </button>
                    </div>
                  </div>
                  <canvas
                    ref={hwCanvasRef}
                    className="editor-hw-canvas"
                    width={520}
                    height={112}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.currentTarget.setPointerCapture(e.pointerId);
                      const r = e.currentTarget.getBoundingClientRect();
                      const x = ((e.clientX - r.left) / r.width) * e.currentTarget.width;
                      const y = ((e.clientY - r.top) / r.height) * e.currentTarget.height;
                      hwDrawingRef.current = true;
                      hwStrokesRef.current.push([{ x, y }]);
                      setHwHasInk(true);
                      drawHwStrokesOnCanvas();
                    }}
                    onPointerMove={(e) => {
                      if (!hwDrawingRef.current) return;
                      const r = e.currentTarget.getBoundingClientRect();
                      const x = ((e.clientX - r.left) / r.width) * e.currentTarget.width;
                      const y = ((e.clientY - r.top) / r.height) * e.currentTarget.height;
                      const cur = hwStrokesRef.current[hwStrokesRef.current.length - 1];
                      if (cur) cur.push({ x, y });
                      drawHwStrokesOnCanvas();
                    }}
                    onPointerUp={() => {
                      hwDrawingRef.current = false;
                    }}
                    onPointerCancel={() => {
                      hwDrawingRef.current = false;
                    }}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {dragPreview && (
        <div
          className="editor-pitch-preview"
          style={{ left: dragPreview.clientX, top: dragPreview.clientY }}
        >
          {editorIsRest ? 'Pause' : `${dragPreview.step}${dragPreview.octave}`} · {editorDur}
          {editorDotted ? '.' : ''}
        </div>
      )}

      {/* Main Sheet / Original Canvas */}
      <div
        className={`stage-body ${displayMode === 'split' ? 'is-split' : ''}`}
        onClick={(e) => {
          if (drawTool !== 'off' || editorActive) return;
          const el = e.target as HTMLElement | null;
          if (!el) return;
          if (el.closest('button, input, select, a, .jump-link-pill')) return;
          if (activePopup !== null) {
            setActivePopup(null);
            return;
          }
          const stageEl = stageRef.current;
          if (displayMode === 'scan' && stageEl) {
            const rect = stageEl.getBoundingClientRect();
            const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
            const ry = (e.clientY - rect.top) / Math.max(1, rect.height);
            if (rx <= 0.25) {
              if (originalPages.length > 1) {
                goPrevScanPage();
              } else {
                setChromeHidden((v) => !v);
              }
              return;
            }
            if (rx >= 0.75) {
              if (originalPages.length > 1) {
                goNextScanPage();
              } else {
                setChromeHidden((v) => !v);
              }
              return;
            }
            // Center 50% divided vertically into thirds (Top: prev song, Middle: toggle chrome, Bottom: next song)
            if (ry <= 0.333) {
              if (setlistNav && setlistNav.index > 0) {
                setlistNav.onPrev();
              } else {
                setChromeHidden((v) => !v);
              }
              return;
            }
            if (ry >= 0.667) {
              if (setlistNav && setlistNav.index < setlistNav.total - 1) {
                setlistNav.onNext();
              } else {
                setChromeHidden((v) => !v);
              }
              return;
            }
            setChromeHidden((v) => !v);
            return;
          }
          if (!el.closest('.clickable-score')) {
            setChromeHidden((v) => !v);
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
            className={`scan-canvas-wrap ${
              displayMode === 'scan' && Math.abs(scanZoom - 1) <= 0.02
                ? 'scan-fit'
                : displayMode === 'scan'
                  ? 'is-zoomed'
                  : ''
            }`}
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
                className={`score-surface-box ${
                  displayMode === 'scan' && Math.abs(scanZoom - 1) <= 0.02
                    ? 'scan-fit-box'
                    : 'scan-zoom-surface'
                }`}
                style={
                  displayMode === 'scan' && Math.abs(scanZoom - 1) <= 0.02
                    ? undefined
                    : { width: `${Math.round((displayMode === 'scan' ? scanZoom : zoom) * 100)}%` }
                }
              >
                <img
                  src={currentOriginalPage.url}
                  alt={currentOriginalPage.filename}
                  className={`scan-zoom-img ${
                    displayMode === 'scan' && Math.abs(scanZoom - 1) <= 0.02 ? 'fit-full' : ''
                  }`}
                />
                {displayMode === 'scan' &&
                  (isPlaying || isPaused) &&
                  activeScanMeasureBox &&
                  activeScanMeasureBox.pageIdx === scanPageIdx &&
                  activeScanPlayhead && (
                    <>
                      <div
                        className="scan-system-glow"
                        style={{
                          left: `${activeScanMeasureBox.x0 * 100}%`,
                          top: `${activeScanMeasureBox.y0 * 100}%`,
                          width: `${Math.max(4, (activeScanMeasureBox.x1 - activeScanMeasureBox.x0) * 100)}%`,
                          height: `${Math.max(4, (activeScanMeasureBox.y1 - activeScanMeasureBox.y0) * 100)}%`,
                        }}
                      />
                      <div
                        className="scan-playhead-line"
                        style={{
                          left: `${activeScanPlayhead.xPct}%`,
                          top: `${activeScanPlayhead.yPct}%`,
                          height: `${activeScanPlayhead.hPct}%`,
                        }}
                      />
                      {activePitchEval && (
                        <div
                          className={`pitch-eval-bar ${activePitchEval}`}
                          style={{
                            left: `${activeScanPlayhead.xPct}%`,
                            top: `${Math.max(1, activeScanPlayhead.yPct - 1.4)}%`,
                          }}
                          title={
                            activePitchEval === 'in-tune'
                              ? 'Sauber getroffen'
                              : activePitchEval === 'near'
                                ? 'Knapp daneben'
                                : 'Tonabweichung'
                          }
                        />
                      )}
                    </>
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
                  (annotations.some((st) => isStrokeInCurrentView(st, 'scan')) ||
                    stamps.some((sm) => isStampInCurrentView(sm, 'scan')) ||
                    drawTool !== 'off') && (
                    <svg
                      className={`annotation-overlay ${drawTool !== 'off' ? 'drawing' : ''}`}
                      viewBox="0 0 1000 1000"
                      preserveAspectRatio="none"
                      onPointerDown={(e) => handleDrawPointerDown(e, 'scan')}
                      onPointerMove={(e) => handleDrawPointerMove(e, 'scan')}
                      onPointerUp={handleDrawPointerUp}
                      onPointerCancel={handleDrawPointerUp}
                    >
                      {[...annotations, ...(activeStroke ? [activeStroke] : [])]
                        .filter((st) => isLayerVisible(st.layer) && isStrokeInCurrentView(st, 'scan'))
                        .map((st) => {
                          const isSel = selectedAnn?.kind === 'stroke' && selectedAnn.id === st.id;
                          return (
                            <polyline
                              key={st.id}
                              fill="none"
                              stroke={st.color}
                              strokeWidth={st.width}
                              strokeOpacity={st.opacity}
                              strokeDasharray={isSel ? '8 4' : undefined}
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              points={st.points.map(([x, y]) => `${x},${y}`).join(' ')}
                            />
                          );
                        })}
                      {stamps
                        .filter((sm) => isLayerVisible(sm.layer) && isStampInCurrentView(sm, 'scan'))
                        .map((sm) => {
                          const isSel = selectedAnn?.kind === 'stamp' && selectedAnn.id === sm.id;
                          const sx = sm.scaleX ?? 1;
                          const sy = sm.scaleY ?? 1;
                          const tf =
                            sx !== 1 || sy !== 1
                              ? `translate(${sm.x} ${sm.y}) scale(${sx} ${sy}) translate(${-sm.x} ${-sm.y})`
                              : undefined;
                          return (
                            <text
                              key={sm.id}
                              x={sm.x}
                              y={sm.y}
                              transform={tf}
                              fill={sm.color}
                              fontSize={sm.size ?? 26}
                              fontWeight={sm.bold === false ? '400' : '700'}
                              fontStyle={sm.italic ? 'italic' : 'normal'}
                              className="ann-stamp-musicfont"
                              dominantBaseline="middle"
                              textAnchor="middle"
                              stroke={isSel ? 'var(--sky)' : undefined}
                              strokeWidth={isSel ? 1.4 : undefined}
                            >
                              {sm.text}
                            </text>
                          );
                        })}
                      {renderResizeFrame('scan')}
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
                onClick={(e) => {
                  if (!editorActive) handleScoreClick(e);
                }}
                onPointerDown={handleEditorPointerDown}
                onPointerMove={handleEditorPointerMove}
                onPointerUp={handleEditorPointerUp}
                onPointerCancel={handleEditorPointerUp}
                style={editorActive && editorMode === 'classic' ? { touchAction: 'none' } : undefined}
                title={
                  editorActive
                    ? 'Tippen & vertikal ziehen zum Platzieren von Noten (Loslassen bestätigt)'
                    : 'Auf eine beliebige Note / Takt tippen, um den Abspielbalken dorthin zu setzen'
                }
              />
              {pitchEvalHistory.length > 0 && (
                <div className="singstar-overlay-layer" aria-hidden="true">
                  {pitchEvalHistory.map((ev) => (
                    <div
                      key={ev.stepIndex}
                      className={`singstar-timeline-bar is-${ev.status}`}
                      style={{
                        left: `${ev.xPx}px`,
                        top: `${ev.yPx}px`,
                        width: `${ev.widthPx}px`,
                      }}
                    />
                  ))}
                </div>
              )}
              {activePitchEval &&
                osmdRef.current?.cursor?.cursorElement &&
                (isPlaying || isPaused) && (
                  <div
                    className={`pitch-eval-bar ${activePitchEval}`}
                    style={{
                      left: `${(osmdRef.current.cursor.cursorElement.offsetLeft || 0) + 6}px`,
                      top: `${Math.max(4, (osmdRef.current.cursor.cursorElement.offsetTop || 12) - 10)}px`,
                    }}
                  />
                )}
              {(annotations.some((st) => isStrokeInCurrentView(st, 'score')) ||
                stamps.some((sm) => isStampInCurrentView(sm, 'score')) ||
                drawTool !== 'off') && (
                <svg
                  className={`annotation-overlay ${drawTool !== 'off' ? 'drawing' : ''}`}
                  viewBox="0 0 1000 1000"
                  preserveAspectRatio="none"
                  onPointerDown={(e) => handleDrawPointerDown(e, 'score')}
                  onPointerMove={(e) => handleDrawPointerMove(e, 'score')}
                  onPointerUp={handleDrawPointerUp}
                  onPointerCancel={handleDrawPointerUp}
                >
                  {[...annotations, ...(activeStroke ? [activeStroke] : [])]
                    .filter((st) => isLayerVisible(st.layer) && isStrokeInCurrentView(st, 'score'))
                    .map((st) => {
                      const isSel = selectedAnn?.kind === 'stroke' && selectedAnn.id === st.id;
                      return (
                        <polyline
                          key={st.id}
                          fill="none"
                          stroke={st.color}
                          strokeWidth={st.width}
                          strokeOpacity={st.opacity}
                          strokeDasharray={isSel ? '8 4' : undefined}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          points={st.points.map(([x, y]) => `${x},${y}`).join(' ')}
                        />
                      );
                    })}
                  {stamps
                    .filter((sm) => isLayerVisible(sm.layer) && isStampInCurrentView(sm, 'score'))
                    .map((sm) => {
                      const isSel = selectedAnn?.kind === 'stamp' && selectedAnn.id === sm.id;
                      const sx = sm.scaleX ?? 1;
                      const sy = sm.scaleY ?? 1;
                      const tf =
                        sx !== 1 || sy !== 1
                          ? `translate(${sm.x} ${sm.y}) scale(${sx} ${sy}) translate(${-sm.x} ${-sm.y})`
                          : undefined;
                      return (
                        <text
                          key={sm.id}
                          x={sm.x}
                          y={sm.y}
                          transform={tf}
                          fill={sm.color}
                          fontSize={sm.size ?? 26}
                          fontWeight={sm.bold === false ? '400' : '700'}
                          fontStyle={sm.italic ? 'italic' : 'normal'}
                          className="ann-stamp-musicfont"
                          dominantBaseline="middle"
                          textAnchor="middle"
                          stroke={isSel ? 'var(--sky)' : undefined}
                          strokeWidth={isSel ? 1.4 : undefined}
                        >
                          {sm.text}
                        </text>
                      );
                    })}
                  {renderResizeFrame('score')}
                </svg>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Consistent Blurred Studio Overlay Modal for Playback & Metronome */}
      {!chromeHidden && (activePopup === 'player' || activePopup === 'metro') && (
        <div
          className="studio-sheet-backdrop"
          onClick={() => setActivePopup(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Studio Werkzeug"
        >
          <div className="studio-sheet-modal studio-scan-popup" onClick={(e) => e.stopPropagation()}>
            {activePopup === 'player' && (
              <>
                <div className="studio-sheet-header">
                  <strong className="row gap-2">
                    <SlidersHorizontal size={17} className="text-sky" />{' '}
                    {playerSubTab === 'mixer'
                      ? t(lang, 'playback.tabVoices')
                      : t(lang, 'playback.tabPlayback')}
                  </strong>
                  <div className="row gap-1">
                    <div className="zoom-group">
                      <button
                        type="button"
                        className="btn-icon"
                        onClick={() => nudgeZoom(-0.1)}
                        title="Verkleinern"
                      >
                        <ZoomOut size={14} />
                      </button>
                      <select
                        className="zoom-select"
                        value={
                          displayMode === 'scan'
                            ? Math.abs(scanZoom - 1) <= 0.02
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
                      <button
                        type="button"
                        className="btn-icon"
                        onClick={() => nudgeZoom(0.1)}
                        title="Vergrößern"
                      >
                        <ZoomIn size={14} />
                      </button>
                    </div>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => setActivePopup(null)}
                      title="Schließen"
                    >
                      <X size={16} />
                    </button>
                  </div>
                </div>

                <div className="studio-sheet-body">
                  <div className="segmented" style={{ width: '100%', justifyContent: 'space-between' }}>
                    <button
                      type="button"
                      className={playerSubTab === 'playback' ? 'active' : ''}
                      onClick={() => setPlayerSubTab('playback')}
                    >
                      <Play size={13} /> {t(lang, 'playback.tabPlayback')}
                    </button>
                    <button
                      type="button"
                      className={playerSubTab === 'mixer' ? 'active' : ''}
                      onClick={() => setPlayerSubTab('mixer')}
                      disabled={staffTracks.length < 1}
                    >
                      <SlidersHorizontal size={13} /> {t(lang, 'playback.tabVoices')} ({staffTracks.length})
                    </button>
                  </div>

                  {playerSubTab === 'playback' && (
                    <div className="studio-popup-section" style={{ gap: '0.85rem' }}>
                      {musicXmlUrl ? (
                        <>
                          <div className="row gap-2">
                            <button
                              type="button"
                              className={`btn ${isPlaying || countInBeat !== null ? 'btn-secondary' : 'btn-primary'} btn-sm`}
                              onClick={() => void handlePlayPause()}
                              disabled={audioLoading || loading || stepCount === 0}
                            >
                              {audioLoading ? (
                                <Loader2 size={15} className="spin" />
                              ) : isPlaying || countInBeat !== null ? (
                                <Pause size={15} />
                              ) : (
                                <Play size={15} />
                              )}
                              <span>
                                {countInBeat !== null
                                  ? `Vorz. ${countInBeat}`
                                  : isPlaying
                                    ? t(lang, 'playback.pause')
                                    : t(lang, 'playback.play')}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="btn-icon"
                              onClick={() => stopPlayback(true)}
                              disabled={stepCount === 0}
                              title={t(lang, 'playback.reset')}
                            >
                              <RotateCcw size={15} />
                            </button>
                            <div className="scrubber-wrap" style={{ flex: 1 }}>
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
                                  {t(lang, 'top.measurePrefix')}
                                  {currentMeasure}
                                  {totalMeasures > 0 ? `/${totalMeasures}` : ''} · {formatTime(elapsedSec)}/
                                  {totalSec > 0 ? formatTime(totalSec) : '--:--'}
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="bpm-control-slim">
                            <span className="tiny muted" style={{ fontWeight: 700 }}>
                              BPM
                            </span>
                            <button
                              type="button"
                              className="ab-btn"
                              onClick={() => setBpm((b) => Math.max(40, b - 2))}
                            >
                              −
                            </button>
                            <input
                              type="range"
                              className="bpm-slider-slim"
                              min={40}
                              max={220}
                              step={1}
                              value={bpm}
                              onChange={(e) => setBpm(parseInt(e.target.value, 10))}
                            />
                            <button
                              type="button"
                              className="ab-btn"
                              onClick={() => setBpm((b) => Math.min(220, b + 2))}
                            >
                              +
                            </button>
                            <span className="bpm-value-badge">{bpm}</span>
                            <button
                              type="button"
                              className="tap-btn-lg"
                              onClick={handleTapTempo}
                            >
                              TAP
                            </button>
                          </div>

                          <div className="row gap-2 wrap">
                            <select
                              className="audio-select"
                              style={{ flex: '1 1 170px' }}
                              value={instrument}
                              onChange={(e) =>
                                void handleInstrumentChange(e.target.value as InstrumentId)
                              }
                              title={t(lang, 'playback.sound')}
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
                            {displayMode !== 'scan' && (
                              <div className="transpose-group">
                                <span className="tiny muted">{t(lang, 'practice.transpose')}:</span>
                                <button
                                  type="button"
                                  className="ab-btn"
                                  onClick={() => applyTranspose(transposeSemitones - 1)}
                                >
                                  −
                                </button>
                                <span className="tiny" style={{ minWidth: 28, textAlign: 'center', fontWeight: 700 }}>
                                  {transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones}
                                </span>
                                <button
                                  type="button"
                                  className="ab-btn"
                                  onClick={() => applyTranspose(transposeSemitones + 1)}
                                >
                                  +
                                </button>
                              </div>
                            )}
                          </div>
                        </>
                      ) : (
                        <div className="row gap-2 wrap">
                          <span className="tiny muted">{t(lang, 'scan.noXmlPrompt')}</span>
                          {onStartRecognizeCurrent && (
                            <button
                              type="button"
                              className="btn btn-primary btn-xs"
                              onClick={onStartRecognizeCurrent}
                            >
                              {t(lang, 'scan.goScan')}
                            </button>
                          )}
                        </div>
                      )}

                      <div className="row gap-2 wrap">
                        {onToggleInvertSheet && (
                          <button
                            type="button"
                            className={`btn btn-secondary btn-xs ${invertSheet ? 'active-chip' : ''}`}
                            onClick={onToggleInvertSheet}
                          >
                            {invertSheet ? <Sun size={14} /> : <Moon size={14} />}{' '}
                            {t(lang, 'sys.invertSheet')}
                          </button>
                        )}
                        {musicXmlUrl && (
                          <button
                            type="button"
                            className={`btn btn-secondary btn-xs ${showKeyboardRoll ? 'active-chip' : ''}`}
                            onClick={() => setShowKeyboardRoll((v) => !v)}
                          >
                            <Piano size={14} />{' '}
                            {showKeyboardRoll
                              ? t(lang, 'playback.keyboardHide')
                              : t(lang, 'playback.keyboard')}
                          </button>
                        )}
                        <button
                          type="button"
                          className={`btn btn-secondary btn-xs ${showPitchPipe || tunerActive ? 'active-chip' : ''}`}
                          onClick={() => setShowPitchPipe((v) => !v)}
                        >
                          <Radio size={14} /> {t(lang, 'practice.pitchPipe')}
                        </button>
                      </div>

                      {staffTracks.length > 0 && (
                        <div style={{ borderTop: '1px solid var(--border)', paddingTop: '0.45rem' }}>
                          <button
                            type="button"
                            className="collapsible-section-toggle"
                            onClick={() => setShowPlaybackTracks((v) => !v)}
                          >
                            <span className="row gap-1">
                              <Volume2 size={14} className="text-sky" /> Spurlautstärken ({staffTracks.length})
                            </span>
                            {showPlaybackTracks ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                          </button>
                          {showPlaybackTracks && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.42rem', marginTop: '0.4rem' }}>
                              {staffTracks.map((tr) => (
                                <div key={tr.staffKey} className="row gap-2" style={{ alignItems: 'center' }}>
                                  <button
                                    type="button"
                                    className={`voice-pill-btn ${tr.visible && !tr.muted ? 'on' : ''}`}
                                    disabled={!tr.visible}
                                    onClick={() => handleToggleTrackMute(tr.staffKey)}
                                    title={tr.muted ? `${tr.label} einschalten` : `${tr.label} stummschalten`}
                                  >
                                    {tr.visible && !tr.muted ? <Volume2 size={13} /> : <VolumeX size={13} />}
                                  </button>
                                  <span className="tiny truncate" style={{ minWidth: 74, maxWidth: 112, fontWeight: 600 }}>
                                    {tr.label}
                                  </span>
                                  <input
                                    type="range"
                                    className="voice-vol-slider"
                                    style={{ flex: 1 }}
                                    min={0}
                                    max={100}
                                    value={Math.round(tr.volume * 100)}
                                    disabled={!tr.visible || tr.muted}
                                    onChange={(e) =>
                                      handleSetTrackVolume(tr.staffKey, parseInt(e.target.value, 10) / 100)
                                    }
                                  />
                                  <span className="tiny muted" style={{ minWidth: 32, textAlign: 'right' }}>
                                    {Math.round(tr.volume * 100)}%
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {showPitchPipe && (
                        <div className="pitch-pipe-card">
                          <div className="row between wrap gap-1">
                            <span className="popup-section-label">
                              {t(lang, 'practice.pitchPipe')}
                            </span>
                            <div className="row gap-1">
                              <button
                                type="button"
                                className={`btn btn-secondary btn-xs ${tunerActive ? 'active-chip' : ''}`}
                                onClick={() => toggleTuner()}
                              >
                                <Radio size={13} /> {tunerActive ? 'Pfeife AUS' : 'Ton starten'}
                              </button>
                              {([440, 442, 443] as const).map((hz) => (
                                <button
                                  key={hz}
                                  type="button"
                                  className={`ab-btn ${tunerHz === hz ? 'set' : ''}`}
                                  onClick={() => toggleTuner(hz)}
                                >
                                  {hz} Hz
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="pitch-pipe-keys-pretty">
                            {PITCH_PIPE_NOTES.map((pn) => (
                              <button
                                key={pn.midi}
                                type="button"
                                className={`pitch-pipe-key-pretty ${pn.sharp ? 'is-sharp' : ''} ${
                                  tunerActive && pitchPipeNote === pn.midi ? 'active' : ''
                                }`}
                                onClick={() => toggleTuner(undefined, pn.midi)}
                              >
                                {pn.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {playerSubTab === 'mixer' && (
                    <div className="studio-popup-section">
                      <p className="tiny muted">
                        Tipp: Der Stern (<Star size={11} style={{ verticalAlign: 'middle' }} />) hebt eine
                        Stimme als Hauptstimme hervor und regelt Begleitstimmen automatisch leiser.
                      </p>
                      <div className="voice-list-responsive">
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
                              className={`voice-pill voice-pill-card ${!tr.visible ? 'is-hidden' : tr.muted ? 'is-muted' : ''}`}
                            >
                              <div className="voice-pill-top-row">
                                <span className="voice-pill-name">{tr.label}</span>
                                <div className="row" style={{ gap: '0.25rem' }}>
                                  <button
                                    type="button"
                                    className={`voice-pill-btn ${tr.visible ? 'on' : ''}`}
                                    disabled={isLastVisible}
                                    onClick={() => handleToggleTrackVisible(tr.staffKey)}
                                    title={tr.visible ? `${tr.label} ausblenden` : `${tr.label} einblenden`}
                                  >
                                    {tr.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                                  </button>
                                  <button
                                    type="button"
                                    className={`voice-pill-btn ${tr.visible && !tr.muted ? 'on' : ''}`}
                                    disabled={!tr.visible}
                                    onClick={() => handleToggleTrackMute(tr.staffKey)}
                                    title={tr.muted ? `${tr.label} einschalten` : `${tr.label} stummschalten`}
                                  >
                                    {tr.visible && !tr.muted ? <Volume2 size={13} /> : <VolumeX size={13} />}
                                  </button>
                                  <button
                                    type="button"
                                    className={`voice-pill-btn ${isPracticeMic ? 'solo-on' : ''}`}
                                    onClick={() => handleTogglePracticeVoice(tr.staffKey)}
                                    title={`Stimme „${tr.label}“ stummschalten & mit Mikro üben`}
                                  >
                                    <Mic size={12} />
                                  </button>
                                  <button
                                    type="button"
                                    className={`voice-pill-btn solo ${isSolo ? 'solo-on' : ''}`}
                                    onClick={() => handleSoloTrack(tr.staffKey)}
                                    title={isSolo ? 'Solo aufheben' : `Solo: ${tr.label}`}
                                  >
                                    S
                                  </button>
                                  <button
                                    type="button"
                                    className={`voice-pill-btn ${isEmph ? 'emph-on' : ''}`}
                                    onClick={() => handleEmphasizeTrack(tr.staffKey)}
                                    title={`Hervorheben: ${tr.label}`}
                                  >
                                    <Star size={12} fill={isEmph ? 'currentColor' : 'none'} />
                                  </button>
                                </div>
                              </div>
                              <div className="voice-pill-ctrl-row">
                                <select
                                  className="voice-inst-select"
                                  style={{ flex: '1 1 130px' }}
                                  value={tr.instrument}
                                  onChange={(e) =>
                                    handleSetTrackInstrument(tr.staffKey, e.target.value as InstrumentId)
                                  }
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
                                />
                                {midiSupported && (selectedMidiOutId || midiOutputs.length > 0) && (
                                  <>
                                    {midiOutputs.length > 0 && (
                                      <select
                                        className="voice-midi-out-select"
                                        value={tr.midiOutputId}
                                        onChange={(e) =>
                                          handleSetTrackMidiOutput(tr.staffKey, e.target.value)
                                        }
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
                                        handleSetTrackMidiChannel(
                                          tr.staffKey,
                                          parseInt(e.target.value, 10)
                                        )
                                      }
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
                            </div>
                          );
                        })}
                      </div>
                      {(staffTracks.some((t) => !t.visible || t.muted) || emphasizedStaffKey !== null) && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          onClick={() => {
                            setEmphasizedStaffKey(null);
                            handleResetTracks();
                          }}
                        >
                          Alle Stimmen an
                        </button>
                      )}
                    </div>
                  )}

                </div>
              </>
            )}

            {activePopup === 'metro' && (
              <>
                <div className="studio-sheet-header">
                  <strong className="row gap-2">
                    <MetronomeSvg size={18} /> {t(lang, 'metro.title')}
                  </strong>
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={() => setActivePopup(null)}
                    title="Schließen"
                  >
                    <X size={16} />
                  </button>
                </div>
                <div className="studio-sheet-body">
                  {/* Circular BPM Dial (-135deg .. +135deg) with Centered Large TAP Button */}
                  <div className="metro-rotary-wrap">
                    <div className="metro-dial-box">
                      {(() => {
                        const minBpm = 40;
                        const maxBpm = 220;
                        const norm = (Math.max(minBpm, Math.min(maxBpm, bpm)) - minBpm) / (maxBpm - minBpm);
                        const startAngle = 135;
                        const sweepDeg = 270;
                        const curAngle = startAngle + norm * sweepDeg;
                        const rad = (deg: number) => (deg * Math.PI) / 180;
                        const r = 74;
                        const cx = 87;
                        const cy = 87;
                        const arcPt = (deg: number) => ({
                          x: cx + r * Math.cos(rad(deg)),
                          y: cy + r * Math.sin(rad(deg)),
                        });
                        const p0 = arcPt(startAngle);
                        const pEnd = arcPt(startAngle + sweepDeg);
                        const pCur = arcPt(curAngle);
                        const updateFromPointer = (clientX: number, clientY: number, el: SVGSVGElement) => {
                          const rect = el.getBoundingClientRect();
                          const dx = clientX - (rect.left + rect.width / 2);
                          const dy = clientY - (rect.top + rect.height / 2);
                          let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
                          if (deg < 0) deg += 360;
                          // Map bottom-left gap [45..135] away: clockwise from 135deg through 360 -> 0..45
                          let rel = deg - startAngle;
                          if (rel < 0) rel += 360;
                          if (rel > sweepDeg) {
                            rel = rel < sweepDeg + 45 ? sweepDeg : 0;
                          }
                          const nextVal = Math.round(minBpm + (rel / sweepDeg) * (maxBpm - minBpm));
                          setBpm(Math.max(minBpm, Math.min(maxBpm, nextVal)));
                        };
                        return (
                          <svg
                            viewBox="0 0 174 174"
                            className="metro-dial-svg"
                            onPointerDown={(e) => {
                              e.preventDefault();
                              e.currentTarget.setPointerCapture(e.pointerId);
                              updateFromPointer(e.clientX, e.clientY, e.currentTarget);
                            }}
                            onPointerMove={(e) => {
                              if (e.buttons === 0 && e.pointerType === 'mouse') return;
                              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                                updateFromPointer(e.clientX, e.clientY, e.currentTarget);
                              }
                            }}
                          >
                            <path
                              d={`M ${p0.x} ${p0.y} A ${r} ${r} 0 1 1 ${pEnd.x} ${pEnd.y}`}
                              fill="none"
                              stroke="var(--border)"
                              strokeWidth="12"
                              strokeLinecap="round"
                            />
                            <path
                              d={`M ${p0.x} ${p0.y} A ${r} ${r} 0 ${norm * sweepDeg > 180 ? 1 : 0} 1 ${pCur.x} ${pCur.y}`}
                              fill="none"
                              stroke="var(--sky)"
                              strokeWidth="12"
                              strokeLinecap="round"
                            />
                            <circle
                              cx={pCur.x}
                              cy={pCur.y}
                              r="9"
                              fill="#ffffff"
                              stroke="var(--sky)"
                              strokeWidth="3"
                            />
                          </svg>
                        );
                      })()}
                      <button
                        type="button"
                        className="metro-tap-center"
                        onClick={handleTapTempo}
                        title="Tempo antippen (TAP)"
                      >
                        <span className="metro-tap-bpm">{bpm}</span>
                        <span className="metro-tap-sub">TAP · BPM</span>
                      </button>
                    </div>

                    <div className="metro-tempo-meta">
                      <span className="popup-section-label">Tempo &amp; Charakter</span>
                      <span className="metro-tempo-term">{classicalTempoLabel(bpm)}</span>
                      <div className="row gap-1">
                        <button type="button" className="ab-btn" onClick={() => setBpm((b) => Math.max(40, b - 5))}>
                          −5
                        </button>
                        <button type="button" className="ab-btn" onClick={() => setBpm((b) => Math.max(40, b - 1))}>
                          −1
                        </button>
                        <button type="button" className="ab-btn" onClick={() => setBpm((b) => Math.min(220, b + 1))}>
                          +1
                        </button>
                        <button type="button" className="ab-btn" onClick={() => setBpm((b) => Math.min(220, b + 5))}>
                          +5
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="studio-popup-section">
                    <span className="popup-section-label">Metronom-Modus &amp; Takt-1</span>
                    <div className="segmented" style={{ width: '100%' }}>
                      {(
                        [
                          { id: 'off', label: 'Aus' },
                          { id: 'visual', label: 'Visuell' },
                          { id: 'click', label: 'Klick' },
                          { id: 'combo', label: 'Kombo' },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className={metronomeMode === m.id ? 'active' : ''}
                          onClick={() => setMetronomeMode(m.id)}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>

                    <div className="studio-popup-row-spaced">
                      <button
                        type="button"
                        className={`btn btn-secondary btn-xs ${metronomeOnlyRunning ? 'active-chip' : ''}`}
                        onClick={toggleMetronomeOnly}
                      >
                        <MetronomeSvg size={14} /> {metronomeOnlyRunning ? 'Ein' : 'Aus'}
                      </button>
                      <button
                        type="button"
                        className={`btn btn-secondary btn-xs ${metronomeOn ? 'active-chip' : ''}`}
                        onClick={() => setMetronomeOn((v) => !v)}
                      >
                        <MetronomeSvg size={14} /> {t(lang, 'metro.onPlay')}
                      </button>
                      <button
                        type="button"
                        className={`btn btn-secondary btn-xs ${metronomeAccentOn ? 'active-chip' : ''}`}
                        onClick={() => setMetronomeAccentOn((v) => !v)}
                      >
                        Akzent auf 1
                      </button>
                      {metronomeOn && (
                        <>
                          <button
                            type="button"
                            className={`btn btn-secondary btn-xs ${countInOn ? 'active-chip' : ''}`}
                            onClick={() => setCountInOn((v) => !v)}
                          >
                            {t(lang, 'metro.countIn')}
                          </button>
                          {countInOn && (
                            <button
                              type="button"
                              className="ab-btn set"
                              onClick={() => setCountInBars((b) => (b === 1 ? 2 : 1))}
                            >
                              {countInBars}T
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {(metronomeMode === 'visual' || metronomeMode === 'combo') && (
                    <div className="studio-popup-section">
                      <ColorDotPickerButton
                        label="Blitzfarbe:"
                        wheelSize={148}
                        value={metronomeVisualColor}
                        onChange={(hex) => setMetronomeVisualColor(hex)}
                        presets={[...METRONOME_COLORS]}
                        title="Blitzfarbe per Farbrad wählen"
                      />
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Movable Floating Practice Overlay (keeps score in background clickable to set A/B markers!) */}
      {!chromeHidden && activePopup === 'practice' && (
        <div
          className="floating-practice-overlay"
          style={{
            transform: `translate3d(${practiceDragPos.x}px, ${practiceDragPos.y}px, 0)`,
          }}
          role="dialog"
          aria-label={t(lang, 'practice.title')}
        >
          <div
            className="floating-drag-handle"
            onPointerDown={(e) => {
              if ((e.target as HTMLElement)?.closest('button')) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              practiceDragRef.current = {
                startClientX: e.clientX,
                startClientY: e.clientY,
                origX: practiceDragPos.x,
                origY: practiceDragPos.y,
              };
            }}
            onPointerMove={(e) => {
              const d = practiceDragRef.current;
              if (!d) return;
              setPracticeDragPos({
                x: Math.max(-window.innerWidth + 180, Math.min(40, d.origX + (e.clientX - d.startClientX))),
                y: Math.max(-window.innerHeight + 180, Math.min(80, d.origY + (e.clientY - d.startClientY))),
              });
            }}
            onPointerUp={() => {
              practiceDragRef.current = null;
            }}
            onPointerCancel={() => {
              practiceDragRef.current = null;
            }}
          >
            <strong className="row gap-1 tiny">
              <GripHorizontal size={15} className="text-sky" /> <GraduationCap size={14} className="text-sky" /> {t(lang, 'practice.title')}
            </strong>
            <button
              type="button"
              className="btn-icon"
              onClick={() => setActivePopup(null)}
              title="Schließen"
            >
              <X size={15} />
            </button>
          </div>

          <div className="floating-marker-body">
            <div className="studio-popup-section" style={{ padding: '0.5rem 0.6rem', gap: '0.4rem' }}>
              <div className="bpm-control-slim">
                <span className="tiny muted" style={{ fontWeight: 700 }}>
                  BPM
                </span>
                <button
                  type="button"
                  className="ab-btn"
                  onClick={() => setBpm((b) => Math.max(40, b - 2))}
                >
                  −
                </button>
                <input
                  type="range"
                  className="bpm-slider-slim"
                  min={40}
                  max={220}
                  step={1}
                  value={bpm}
                  onChange={(e) => setBpm(parseInt(e.target.value, 10))}
                />
                <button
                  type="button"
                  className="ab-btn"
                  onClick={() => setBpm((b) => Math.min(220, b + 2))}
                >
                  +
                </button>
                <span className="bpm-value-badge">{bpm}</span>
                <button
                  type="button"
                  className="tap-btn-lg"
                  onClick={handleTapTempo}
                >
                  TAP
                </button>
              </div>
            </div>

            {musicXmlUrl && (
              <div className="studio-popup-section">
                <button
                  type="button"
                  className="collapsible-section-toggle"
                  onClick={() => setOpenPracticeLoop((v) => !v)}
                >
                  <span className="row gap-1">
                    <Repeat size={13} className="text-sky" /> {t(lang, 'practice.loop')}
                  </span>
                  {openPracticeLoop ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </button>
                {openPracticeLoop && (
                  <>
                    <span className="tiny muted">Tippe auf Note/Takt für A/B</span>
                    <div className="ab-loop-group" title="Übe-Bereich mit A/B-Markern">
                      <button
                        type="button"
                        className={`ab-btn ${loopStartIdx !== null ? 'set' : ''}`}
                        onClick={handleSetLoopStart}
                        disabled={stepCount === 0}
                      >
                        A{loopStartMeasure ? `:${loopStartMeasure}` : ''}
                      </button>
                      <button
                        type="button"
                        className={`ab-btn ${loopEndIdx !== null ? 'set' : ''}`}
                        onClick={handleSetLoopEnd}
                        disabled={stepCount === 0}
                      >
                        B{loopEndMeasure ? `:${loopEndMeasure}` : ''}
                      </button>
                      {(loopStartIdx !== null || loopEndIdx !== null) && (
                        <>
                          <button
                            type="button"
                            className={`ab-btn ${loopEnabled ? 'loop-on' : ''}`}
                            onClick={() => setLoopEnabled((v) => !v)}
                            title="A-B Schleife aktivieren"
                          >
                            <Repeat size={12} /> Loop
                          </button>
                          <button
                            type="button"
                            className="ab-btn"
                            onClick={() => {
                              loopCycleCountRef.current = 0;
                              setLoopPassCount(0);
                              handleClearLoop();
                            }}
                            title="A/B löschen"
                          >
                            <X size={12} />
                          </button>
                        </>
                      )}
                    </div>

                    {/* Configurable Auto-BPM Increase with Repeat Count */}
                    <div className="row gap-1 wrap" style={{ marginTop: '0.15rem' }}>
                      <button
                        type="button"
                        className={`ab-btn ${tempoRampOn ? 'loop-on' : ''}`}
                        onClick={() => setTempoRampOn((v) => !v)}
                        title="Automatisches Tempo-Steigern aktivieren"
                      >
                        <TrendingUp size={12} /> Tempo +
                      </button>
                      {tempoRampOn && (
                        <>
                          <select
                            className="compact-tool-select"
                            value={tempoRampStep}
                            onChange={(e) => setTempoRampStep(parseInt(e.target.value, 10))}
                            title="BPM-Schrittweite"
                          >
                            <option value={2}>+2 BPM</option>
                            <option value={3}>+3 BPM</option>
                            <option value={5}>+5 BPM</option>
                            <option value={8}>+8 BPM</option>
                            <option value={10}>+10 BPM</option>
                          </select>
                          <select
                            className="compact-tool-select"
                            value={tempoRampEvery}
                            onChange={(e) => setTempoRampEvery(parseInt(e.target.value, 10))}
                            title="Wiederholungen bis Erhöhung"
                          >
                            <option value={1}>jede Wdh.</option>
                            <option value={2}>alle 2 Wdh.</option>
                            <option value={3}>alle 3 Wdh.</option>
                            <option value={4}>alle 4 Wdh.</option>
                          </select>
                          <span className="tiny muted">Runde {(loopPassCount % Math.max(1, tempoRampEvery)) + 1}/{tempoRampEvery}</span>
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            <div className="studio-popup-section">
              <button
                type="button"
                className="collapsible-section-toggle"
                onClick={() => setOpenPracticeInput((v) => !v)}
              >
                <span className="row gap-1">
                  <Mic size={13} className="text-sky" /> {t(lang, 'practice.inputLabel')}
                  {practiceInputMode !== 'off' && (
                    <span className="mini-tag">{practiceInputMode === 'mic' ? 'Mikro' : 'MIDI'}</span>
                  )}
                </span>
                {openPracticeInput ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>
              {openPracticeInput && (
                <>
                  <div className="segmented" style={{ width: '100%' }}>
                    <button
                      type="button"
                      className={practiceInputMode === 'off' ? 'active' : ''}
                      onClick={() => void switchPracticeInput('off')}
                    >
                      {t(lang, 'practice.inputOff')}
                    </button>
                    <button
                      type="button"
                      className={practiceInputMode === 'mic' ? 'active' : ''}
                      onClick={() => void switchPracticeInput('mic')}
                    >
                      {practiceInputMode === 'mic' ? <Mic size={12} /> : <MicOff size={12} />}{' '}
                      {t(lang, 'practice.inputMic')}
                    </button>
                    <button
                      type="button"
                      className={practiceInputMode === 'midi' ? 'active' : ''}
                      onClick={() => void switchPracticeInput('midi')}
                    >
                      <Piano size={12} /> {t(lang, 'practice.inputMidi')}
                    </button>
                  </div>

                  {micActive && (
                    <div className="row gap-2">
                      <span className="tiny muted">Pegel:</span>
                      <div className="mic-level-track">
                        <div
                          className="mic-level-fill"
                          style={{ width: `${Math.min(100, Math.round(micLevel * 100))}%` }}
                        />
                      </div>
                      <span className="tiny">{micReading?.noteName ?? '—'}</span>
                    </div>
                  )}

                  {staffTracks.length >= 2 && (
                    <div className="row gap-1 wrap">
                      <span className="tiny muted">{t(lang, 'practice.voicesQuick')}:</span>
                      {staffTracks.map((tr) => {
                        const isPracticeTarget = practiceTargetStaffKey === tr.staffKey;
                        return (
                          <button
                            key={tr.staffKey}
                            type="button"
                            className={`ab-btn ${isPracticeTarget ? 'loop-on' : tr.muted ? '' : 'set'}`}
                            onClick={() => handleTogglePracticeVoice(tr.staffKey)}
                          >
                            <Mic size={11} /> {tr.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Movable MuseScore-Style Floating Notation Category Palette */}
      {!chromeHidden && editorActive && editorCategory && displayMode === 'score' && (
        <div
          className="editor-floating-palette"
          style={{
            transform: `translate3d(${editorPalettePos.x}px, ${editorPalettePos.y}px, 0)`,
          }}
          role="dialog"
          aria-label="Noten-Palette"
        >
          <div
            className="floating-drag-handle"
            onPointerDown={(e) => {
              if ((e.target as HTMLElement)?.closest('button')) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              editorPaletteDragRef.current = {
                startClientX: e.clientX,
                startClientY: e.clientY,
                origX: editorPalettePos.x,
                origY: editorPalettePos.y,
              };
            }}
            onPointerMove={(e) => {
              const d = editorPaletteDragRef.current;
              if (!d) return;
              setEditorPalettePos({
                x: Math.max(-40, Math.min(window.innerWidth - 180, d.origX + (e.clientX - d.startClientX))),
                y: Math.max(-80, Math.min(window.innerHeight - 160, d.origY + (e.clientY - d.startClientY))),
              });
            }}
            onPointerUp={() => {
              editorPaletteDragRef.current = null;
            }}
            onPointerCancel={() => {
              editorPaletteDragRef.current = null;
            }}
          >
            <strong className="row gap-1 tiny">
              <GripHorizontal size={15} className="text-sky" /> Palette · Ziel T.{hwMeasureNum}
            </strong>
            <button
              type="button"
              className="btn-icon"
              onClick={() => setEditorCategory(null)}
              title="Palette schließen"
            >
              <X size={14} />
            </button>
          </div>

          <div className="editor-palette-grid">
            {editorCategory === 'notes' && (
              <>
                <span className="popup-section-label">Notenwerte &amp; Punktierung</span>
                <div className="palette-chip-grid">
                  {(
                    [
                      { id: 'whole', sym: '𝅝', title: 'Ganze Note' },
                      { id: 'half', sym: '𝅗𝅥', title: 'Halbe Note' },
                      { id: 'quarter', sym: '𝅘𝅥', title: 'Viertelnote' },
                      { id: 'eighth', sym: '𝅘𝅥𝅮', title: 'Achtelnote' },
                      { id: '16th', sym: '𝅘𝅥𝅯', title: 'Sechzehntelnote' },
                      { id: '32nd', sym: '𝅘𝅥𝅰', title: 'Zweiunddreißigstel' },
                      { id: '64th', sym: '𝅘𝅥𝅱', title: 'Vierundsechzigstel' },
                    ] as const
                  ).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className={`ab-btn editor-sym-btn ${editorDur === d.id ? 'loop-on' : ''}`}
                      onClick={() => setEditorDur(d.id)}
                      title={d.title}
                    >
                      {d.sym}
                    </button>
                  ))}
                  {([0, 1, 2] as const).map((dt) => (
                    <button
                      key={dt}
                      type="button"
                      className={`ab-btn ${editorDots === dt ? 'set' : ''}`}
                      onClick={() => {
                        setEditorDots(dt);
                        setEditorDotted(dt > 0);
                      }}
                    >
                      {dt === 0 ? 'Ohne .' : dt === 1 ? '1 Punkt .' : '2 Punkte ..'}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`ab-btn ${editorChordMode ? 'loop-on' : ''}`}
                    onClick={() => setEditorChordMode((v) => !v)}
                  >
                    + Akkord
                  </button>
                  <button
                    type="button"
                    className={`ab-btn ${editorTripletMode ? 'loop-on' : ''}`}
                    onClick={() => setEditorTripletMode((v) => !v)}
                  >
                    ³ Triole (3:2)
                  </button>
                </div>
              </>
            )}

            {editorCategory === 'articulation' && (
              <>
                <span className="popup-section-label">Vorzeichen</span>
                <div className="palette-chip-grid">
                  {(
                    [
                      { id: null, label: 'Auto' },
                      { id: 1, label: '♯' },
                      { id: -1, label: '♭' },
                      { id: 0, label: '♮' },
                      { id: 2, label: '𝄪' },
                      { id: -2, label: '𝄫' },
                    ] as const
                  ).map((acc) => (
                    <button
                      key={String(acc.id)}
                      type="button"
                      className={`ab-btn ${editorAccidental === acc.id ? 'loop-on' : ''}`}
                      onClick={() => setEditorAccidental(acc.id)}
                    >
                      {acc.label}
                    </button>
                  ))}
                </div>
                <span className="popup-section-label">Bögen &amp; Artikulation (auf gewählte Note)</span>
                <div className="palette-chip-grid">
                  <button
                    type="button"
                    className="ab-btn set"
                    disabled={!selectedEditNote}
                    onClick={() => {
                      const cur = editedXml ?? rawXmlRef.current;
                      if (!cur || !selectedEditNote) return;
                      applyXmlEdit(toggleNoteTie(cur, selectedEditNote.measureNumber, selectedEditNote.noteIndex));
                    }}
                  >
                    ⌒ Haltebogen
                  </button>
                  <button
                    type="button"
                    className="ab-btn set"
                    disabled={!selectedEditNote}
                    onClick={() => {
                      const cur = editedXml ?? rawXmlRef.current;
                      if (!cur || !selectedEditNote) return;
                      applyXmlEdit(toggleNoteSlur(cur, selectedEditNote.measureNumber, selectedEditNote.noteIndex));
                    }}
                  >
                    ⌢ Bindebogen
                  </button>
                  {(['staccato', 'accent', 'tenuto', 'fermata'] as const).map((art) => (
                    <button
                      key={art}
                      type="button"
                      className="ab-btn"
                      disabled={!selectedEditNote}
                      onClick={() => {
                        const cur = editedXml ?? rawXmlRef.current;
                        if (!cur || !selectedEditNote) return;
                        applyXmlEdit(
                          toggleNoteArticulation(cur, selectedEditNote.measureNumber, selectedEditNote.noteIndex, art)
                        );
                      }}
                    >
                      {art === 'staccato' ? '• Stacc.' : art === 'accent' ? '> Akzent' : art === 'tenuto' ? '− Tenuto' : '𝄐 Fermate'}
                    </button>
                  ))}
                </div>
              </>
            )}

            {editorCategory === 'dynamics' && (
              <>
                <span className="popup-section-label">Dynamik &amp; Tempo in Takt {hwMeasureNum}</span>
                <div className="palette-chip-grid">
                  {['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'sfz', 'fp'].map((dyn) => (
                    <button
                      key={dyn}
                      type="button"
                      className="ab-btn set"
                      onClick={() => {
                        const cur = editedXml ?? rawXmlRef.current;
                        if (cur) applyXmlEdit(insertMeasureDirection(cur, hwMeasureNum, { kind: 'dynamic', value: dyn }));
                      }}
                    >
                      {dyn}
                    </button>
                  ))}
                  {([1, 2, 3, 4] as const).map((sp) => (
                    <button
                      key={`span-${sp}`}
                      type="button"
                      className={`ab-btn ${hairpinSpan === sp ? 'loop-on' : ''}`}
                      onClick={() => setHairpinSpan(sp)}
                      title={`Gabel über ${sp} Takt(e)`}
                    >
                      {sp}T
                    </button>
                  ))}
                  {(['crescendo', 'diminuendo'] as const).map((w) => (
                    <button
                      key={w}
                      type="button"
                      className="ab-btn set"
                      onClick={() => {
                        const cur = editedXml ?? rawXmlRef.current;
                        if (cur) {
                          applyXmlEdit(insertMultiMeasureHairpin(cur, hwMeasureNum, hairpinSpan, w));
                        }
                      }}
                      title={`${w === 'crescendo' ? 'Crescendo' : 'Decrescendo'} über ${hairpinSpan} Takt(e)`}
                    >
                      {w === 'crescendo' ? `‹ cresc. (${hairpinSpan}T)` : `› dim. (${hairpinSpan}T)`}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="ab-btn"
                    onClick={() => {
                      const cur = editedXml ?? rawXmlRef.current;
                      if (cur) applyXmlEdit(insertMeasureDirection(cur, hwMeasureNum, { kind: 'wedge', value: 'stop' }));
                    }}
                  >
                    Gabel Ende
                  </button>
                  {['Andante', 'Moderato', 'Allegro', 'rit.', 'a tempo'].map((txt) => (
                    <button
                      key={txt}
                      type="button"
                      className="ab-btn"
                      onClick={() => {
                        const cur = editedXml ?? rawXmlRef.current;
                        if (cur) applyXmlEdit(insertMeasureDirection(cur, hwMeasureNum, { kind: 'words', value: txt }));
                      }}
                    >
                      {txt}
                    </button>
                  ))}
                </div>
                <div className="row gap-1">
                  <input
                    type="number"
                    min={30}
                    max={240}
                    value={editorTempoVal}
                    onChange={(e) => setEditorTempoVal(parseInt(e.target.value, 10) || 120)}
                    className="compact-tool-select"
                    style={{ width: 64 }}
                  />
                  <button
                    type="button"
                    className="ab-btn set"
                    onClick={() => {
                      const cur = editedXml ?? rawXmlRef.current;
                      if (cur) applyXmlEdit(insertMeasureDirection(cur, hwMeasureNum, { kind: 'metronome', bpm: editorTempoVal }));
                    }}
                  >
                    ♩ = {editorTempoVal} setzen
                  </button>
                </div>
              </>
            )}

            {editorCategory === 'meter' && (
              <>
                <span className="popup-section-label">Taktart in T.{hwMeasureNum}</span>
                <div className="palette-chip-grid">
                  {[
                    [2, 4],
                    [3, 4],
                    [4, 4],
                    [2, 2],
                    [3, 8],
                    [6, 8],
                    [9, 8],
                    [12, 8],
                    [5, 4],
                  ].map(([b, bt]) => (
                    <button
                      key={`${b}/${bt}`}
                      type="button"
                      className="ab-btn set"
                      onClick={() => {
                        const cur = editedXml ?? rawXmlRef.current;
                        if (cur) applyXmlEdit(setMeasureTimeSignature(cur, hwMeasureNum, b, bt));
                      }}
                    >
                      {b}/{bt}
                    </button>
                  ))}
                </div>
                <span className="popup-section-label">Schlüssel &amp; Tonart</span>
                <div className="palette-chip-grid">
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
                      className="ab-btn"
                      onClick={() => {
                        const cur = editedXml ?? rawXmlRef.current;
                        if (cur) applyXmlEdit(setMeasureClef(cur, hwMeasureNum, editorTargetStaff, cl.sign, cl.line));
                      }}
                    >
                      {cl.label}
                    </button>
                  ))}
                  {staffTracks.length >= 2 && (
                    <button
                      type="button"
                      className="ab-btn set"
                      onClick={() => setEditorTargetStaff((s) => (s === 1 ? 2 : 1))}
                    >
                      Sys {editorTargetStaff}
                    </button>
                  )}
                </div>
                <div className="row gap-1 wrap">
                  <button
                    type="button"
                    className="ab-btn"
                    onClick={() => {
                      const nextF = Math.max(-7, editorKeyFifths - 1);
                      setEditorKeyFifths(nextF);
                      const cur = editedXml ?? rawXmlRef.current;
                      if (cur) applyXmlEdit(setMeasureKeySignature(cur, hwMeasureNum, nextF));
                    }}
                  >
                    ♭−
                  </button>
                  <span className="tiny">Tonart: {editorKeyFifths > 0 ? `${editorKeyFifths}♯` : editorKeyFifths < 0 ? `${Math.abs(editorKeyFifths)}♭` : 'C/a'}</span>
                  <button
                    type="button"
                    className="ab-btn"
                    onClick={() => {
                      const nextF = Math.min(7, editorKeyFifths + 1);
                      setEditorKeyFifths(nextF);
                      const cur = editedXml ?? rawXmlRef.current;
                      if (cur) applyXmlEdit(setMeasureKeySignature(cur, hwMeasureNum, nextF));
                    }}
                  >
                    ♯+
                  </button>
                  <button
                    type="button"
                    className="ab-btn set"
                    onClick={() => {
                      const cur = editedXml ?? rawXmlRef.current;
                      if (cur) applyXmlEdit(insertBlankMeasureAfter(cur, hwMeasureNum));
                    }}
                  >
                    + Takt
                  </button>
                  <button
                    type="button"
                    className="ab-btn"
                    style={{ color: 'var(--red)' }}
                    onClick={() => {
                      const cur = editedXml ?? rawXmlRef.current;
                      if (cur) applyXmlEdit(deleteMeasureFromScore(cur, hwMeasureNum));
                    }}
                  >
                    − Takt
                  </button>
                </div>
              </>
            )}

            {editorCategory === 'repeats' && (
              <>
                <span className="popup-section-label">Wiederholungen &amp; Ablauf in T.{hwMeasureNum}</span>
                <div className="palette-chip-grid">
                  {(
                    [
                      { k: 'forward', label: '|: Start' },
                      { k: 'backward', label: ':| Ende' },
                      { k: 'double', label: '|| Doppel' },
                      { k: 'final', label: '|| Schluss' },
                      { k: 'volta1', label: '1. Klammer' },
                      { k: 'volta2', label: '2. Klammer' },
                      { k: 'clear', label: 'Taktstrich Reset' },
                    ] as const
                  ).map((rep) => (
                    <button
                      key={rep.k}
                      type="button"
                      className="ab-btn set"
                      onClick={() => {
                        const cur = editedXml ?? rawXmlRef.current;
                        if (cur) applyXmlEdit(setMeasureBarlineRepeat(cur, hwMeasureNum, rep.k));
                      }}
                    >
                      {rep.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="ab-btn"
                    onClick={() => {
                      const cur = editedXml ?? rawXmlRef.current;
                      if (cur) applyXmlEdit(insertMeasureDirection(cur, hwMeasureNum, { kind: 'marker', value: 'segno' }));
                    }}
                  >
                    𝄋 Segno
                  </button>
                  <button
                    type="button"
                    className="ab-btn"
                    onClick={() => {
                      const cur = editedXml ?? rawXmlRef.current;
                      if (cur) applyXmlEdit(insertMeasureDirection(cur, hwMeasureNum, { kind: 'marker', value: 'coda' }));
                    }}
                  >
                    𝄌 Coda
                  </button>
                  {['D.C.', 'D.C. al Fine', 'D.C. al Coda', 'D.S.', 'D.S. al Coda', 'Fine'].map((w) => (
                    <button
                      key={w}
                      type="button"
                      className="ab-btn"
                      onClick={() => {
                        const cur = editedXml ?? rawXmlRef.current;
                        if (cur) applyXmlEdit(insertMeasureDirection(cur, hwMeasureNum, { kind: 'words', value: w }));
                      }}
                    >
                      {w}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Freely Draggable Compact Floating Marker & Notes Overlay (non-blocking while annotating) */}
      {!chromeHidden && activePopup === 'pen' && projectId && (
        <div
          className="floating-marker-overlay"
          style={{
            transform: `translate3d(${markerDragPos.x}px, ${markerDragPos.y}px, 0)`,
          }}
          role="dialog"
          aria-label="Marker & Notizen"
        >
          <div
            className="floating-drag-handle"
            onPointerDown={(e) => {
              if ((e.target as HTMLElement)?.closest('button')) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              markerDragRef.current = {
                startClientX: e.clientX,
                startClientY: e.clientY,
                origX: markerDragPos.x,
                origY: markerDragPos.y,
              };
            }}
            onPointerMove={(e) => {
              const d = markerDragRef.current;
              if (!d) return;
              const dx = e.clientX - d.startClientX;
              const dy = e.clientY - d.startClientY;
              setMarkerDragPos({
                x: Math.max(-40, Math.min(window.innerWidth - 180, d.origX + dx)),
                y: Math.max(-window.innerHeight + 180, Math.min(80, d.origY + dy)),
              });
            }}
            onPointerUp={() => {
              markerDragRef.current = null;
            }}
            onPointerCancel={() => {
              markerDragRef.current = null;
            }}
          >
            <strong className="row gap-1 tiny">
              <GripHorizontal size={15} className="text-sky" /> Marker ({activeLayerName})
            </strong>
            <button
              type="button"
              className="btn-icon"
              onClick={() => {
                setDrawTool('off');
                setSelectedAnn(null);
                setActivePopup(null);
              }}
              title="Schließen"
            >
              <X size={15} />
            </button>
          </div>
          <div className="floating-marker-body">
            {/* Compact Row 1: Tool Dropdown + dedicated Select & Eraser buttons */}
            <div className="row gap-1 wrap" style={{ justifyContent: 'space-between' }}>
              <select
                className="compact-tool-select"
                style={{ flex: '1 1 115px' }}
                value={
                  drawTool === 'select' || drawTool === 'eraser' || drawTool === 'off'
                    ? 'pen'
                    : drawTool
                }
                onChange={(e) =>
                  setDrawTool(
                    e.target.value as 'pen' | 'highlight' | 'stamp' | 'text' | 'link'
                  )
                }
                aria-label="Zeichenwerkzeug"
              >
                <option value="pen">✏️ Stift</option>
                <option value="highlight">🖍️ Marker</option>
                <option value="stamp">🎵 Stempel</option>
                <option value="text">🔤 Text</option>
                {originalPages.length > 1 && displayMode === 'scan' && (
                  <option value="link">🔗 Link</option>
                )}
              </select>
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${drawTool === 'select' ? 'active-chip' : ''}`}
                onClick={() => setDrawTool('select')}
                title="Element auswählen / bearbeiten"
              >
                <MousePointer2 size={13} /> Ausw.
              </button>
              <button
                type="button"
                className={`btn btn-secondary btn-xs ${drawTool === 'eraser' ? 'active-chip' : ''}`}
                onClick={() => setDrawTool('eraser')}
                title="Radierer"
              >
                <Eraser size={13} />
              </button>
            </div>

            {/* Compact Row 2: Active Size/Width Dropdown + Quick +/- */}
            {(() => {
              const mode =
                drawTool === 'highlight'
                  ? 'highlight'
                  : drawTool === 'text'
                    ? 'text'
                    : drawTool === 'stamp'
                      ? 'stamp'
                      : 'pen';
              const curVal =
                mode === 'pen'
                  ? penWidth
                  : mode === 'highlight'
                    ? highlightWidth
                    : mode === 'text'
                      ? textSize
                      : stampSize;
              const options =
                mode === 'pen'
                  ? [1.5, 2.5, 4, 6, 8, 10]
                  : mode === 'highlight'
                    ? [8, 12, 16, 20, 24, 28]
                    : mode === 'text'
                      ? [14, 18, 22, 26, 32, 40, 48]
                      : [16, 22, 28, 34, 42, 50, 56];
              const step = mode === 'pen' ? 0.5 : 2;
              const minV = options[0];
              const maxV = options[options.length - 1];
              const applySize = (nextV: number) => {
                const clamped = Math.max(minV, Math.min(maxV, nextV));
                if (mode === 'pen') setPenWidth(clamped);
                else if (mode === 'highlight') setHighlightWidth(clamped);
                else if (mode === 'text') setTextSize(clamped);
                else setStampSize(clamped);
              };
              const labelPrefix =
                mode === 'pen'
                  ? 'Stift'
                  : mode === 'highlight'
                    ? 'Marker'
                    : mode === 'text'
                      ? 'Schrift'
                      : 'Stempel';
              return (
                <div className="row gap-1" style={{ alignItems: 'center' }}>
                  <span className="tiny muted" style={{ minWidth: 46 }}>
                    {labelPrefix}:
                  </span>
                  <button
                    type="button"
                    className="ab-btn"
                    onClick={() => applySize(curVal - step)}
                    title="Kleiner"
                  >
                    −
                  </button>
                  <select
                    className="compact-tool-select"
                    style={{ flex: 1 }}
                    value={String(curVal)}
                    onChange={(e) => applySize(parseFloat(e.target.value))}
                    aria-label="Werkzeuggröße"
                  >
                    {!options.includes(curVal) && (
                      <option value={String(curVal)}>{curVal} px</option>
                    )}
                    {options.map((v) => (
                      <option key={v} value={String(v)}>
                        {v} px
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="ab-btn"
                    onClick={() => applySize(curVal + step)}
                    title="Größer"
                  >
                    +
                  </button>
                  {mode === 'text' && (
                    <>
                      <button
                        type="button"
                        className={`ab-btn ${textBold ? 'set' : ''}`}
                        onClick={() => setTextBold((v) => !v)}
                        title="Fett"
                      >
                        <Bold size={12} />
                      </button>
                      <button
                        type="button"
                        className={`ab-btn ${textItalic ? 'set' : ''}`}
                        onClick={() => setTextItalic((v) => !v)}
                        title="Kursiv"
                      >
                        <Italic size={12} />
                      </button>
                    </>
                  )}
                  <ColorDotPickerButton
                    wheelSize={148}
                    value={drawColor}
                    onChange={(hex) => {
                      setDrawColor(hex);
                      if (selectedAnn?.kind === 'stamp') updateSelectedStamp({ color: hex });
                      if (selectedAnn?.kind === 'stroke') updateSelectedStroke({ color: hex });
                    }}
                    presets={['#ef4444', '#38bdf8', '#22c55e', '#facc15', '#a855f7', '#0f172a']}
                    title="Zeichenfarbe per Farbrad wählen"
                  />
                </div>
              );
            })()}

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
              <input
                type="text"
                className="stamp-text-input"
                value={customTextInput}
                onChange={(e) => setCustomTextInput(e.target.value)}
                placeholder="Text eingeben…"
                maxLength={32}
              />
            )}

                  {drawTool === 'select' && (selectedStampItem || selectedStrokeItem) && (
                    <div className="layer-panel" style={{ padding: '0.55rem' }}>
                      <div className="row between gap-1 wrap">
                        <span className="tiny">
                          <strong>Ausgewählt:</strong>{' '}
                          {selectedStampItem ? selectedStampItem.text : 'Freihand-Strich'} (im Blatt ziehen
                          zum Verschieben)
                        </span>
                        <div className="row gap-1">
                          {selectedStampItem && (
                            <>
                              <button
                                type="button"
                                className="ab-btn"
                                onClick={() =>
                                  updateSelectedStamp({
                                    size: Math.max(12, (selectedStampItem.size ?? 24) - 4),
                                  })
                                }
                              >
                                A−
                              </button>
                              <button
                                type="button"
                                className="ab-btn"
                                onClick={() =>
                                  updateSelectedStamp({
                                    size: Math.min(72, (selectedStampItem.size ?? 24) + 4),
                                  })
                                }
                              >
                                A+
                              </button>
                              <button
                                type="button"
                                className={`ab-btn ${selectedStampItem.bold !== false ? 'set' : ''}`}
                                onClick={() =>
                                  updateSelectedStamp({ bold: selectedStampItem.bold === false })
                                }
                              >
                                <Bold size={12} />
                              </button>
                              <button
                                type="button"
                                className={`ab-btn ${selectedStampItem.italic ? 'set' : ''}`}
                                onClick={() => updateSelectedStamp({ italic: !selectedStampItem.italic })}
                              >
                                <Italic size={12} />
                              </button>
                            </>
                          )}
                          {selectedStrokeItem && (
                            <>
                              <button
                                type="button"
                                className="ab-btn"
                                onClick={() =>
                                  updateSelectedStroke({
                                    width: Math.max(1.5, selectedStrokeItem.width - 1),
                                  })
                                }
                              >
                                −
                              </button>
                              <button
                                type="button"
                                className="ab-btn"
                                onClick={() =>
                                  updateSelectedStroke({
                                    width: Math.min(32, selectedStrokeItem.width + 1),
                                  })
                                }
                              >
                                +
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className="btn-icon danger-hover"
                            onClick={deleteSelectedAnnotation}
                            title="Element löschen"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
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
                    </div>
                  )}

                  {/* Ultra-Compact Row 3: Visibility + Layer Menu Dropdown (all actions inside Portal) + Undo + Fertig */}
                  <div className="row gap-1" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                    <button
                      type="button"
                      className={`voice-pill-btn ${activeLayerObj?.visible ? 'on' : ''}`}
                      onClick={() => handleToggleLayerVisible(activeLayer)}
                      title={activeLayerObj?.visible ? 'Ebene ausblenden' : 'Ebene einblenden'}
                    >
                      {activeLayerObj?.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                    </button>
                    <button
                      ref={layerMenuBtnRef}
                      type="button"
                      className="btn btn-secondary btn-xs"
                      style={{ flex: 1, justifyContent: 'space-between', minWidth: 0 }}
                      onClick={() => {
                        if (layerMenuBtnRef.current) {
                          const r = layerMenuBtnRef.current.getBoundingClientRect();
                          const menuW = 215;
                          const menuH = 260;
                          const left = Math.max(10, Math.min(window.innerWidth - menuW - 10, r.left));
                          const preferAbove = r.bottom + menuH > window.innerHeight - 12;
                          const top = preferAbove ? Math.max(12, r.top - menuH - 6) : r.bottom + 6;
                          setLayerMenuPos({ left, top });
                        }
                        setLayerMenuOpen((v) => !v);
                      }}
                    >
                      <span className="truncate">{activeLayerName}</span>
                      <ChevronDown size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      disabled={
                        annotations.length === 0 && stamps.length === 0 && jumpLinks.length === 0
                      }
                      onClick={() => {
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
                      }}
                      title="Rückgängig"
                    >
                      <Undo2 size={12} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      onClick={() => {
                        setLayerMenuOpen(false);
                        setDrawTool('off');
                        setSelectedAnn(null);
                        setActivePopup(null);
                      }}
                    >
                      <Check size={12} /> Fertig
                    </button>
                  </div>

                  {layerMenuOpen &&
                    typeof document !== 'undefined' &&
                    createPortal(
                      <>
                        <div
                          className="color-wheel-popover-backdrop"
                          onClick={() => setLayerMenuOpen(false)}
                        />
                        <div
                          className="layer-menu-list"
                          style={{ left: layerMenuPos.left, top: layerMenuPos.top }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {layers.map((l) => {
                            const cnt =
                              annotations.filter((a) => (a.layer ?? 1) === l.id).length +
                              stamps.filter((s) => s.layer === l.id).length;
                            const isAct = l.id === activeLayer;
                            return (
                              <div key={l.id} className="row gap-1" style={{ alignItems: 'center' }}>
                                <button
                                  type="button"
                                  className={`voice-pill-btn ${l.visible ? 'on' : ''}`}
                                  style={{ width: 24, height: 24 }}
                                  onClick={() => handleToggleLayerVisible(l.id)}
                                  title={l.visible ? 'Ausblenden' : 'Einblenden'}
                                >
                                  {l.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                                </button>
                                <button
                                  type="button"
                                  className={`ab-btn ${isAct ? 'loop-on' : ''}`}
                                  style={{ flex: 1, justifyContent: 'space-between', textAlign: 'left' }}
                                  onClick={() => {
                                    setActiveLayer(l.id);
                                    setPendingDeleteLayerId(null);
                                  }}
                                >
                                  <span className="truncate">{l.name}</span>
                                  <span className="tiny muted">{cnt}</span>
                                </button>
                              </div>
                            );
                          })}
                          <div style={{ borderTop: '1px solid var(--border)', margin: '0.2rem 0' }} />
                          <button
                            type="button"
                            className="ab-btn set"
                            style={{ width: '100%', justifyContent: 'flex-start' }}
                            disabled={layers.length >= MAX_ANNOTATION_LAYERS}
                            onClick={handleAddLayer}
                          >
                            <Plus size={12} /> Neue Ebene
                          </button>
                          {musicXmlUrl && originalPages.length > 0 && (
                            <button
                              type="button"
                              className="ab-btn"
                              style={{ width: '100%', justifyContent: 'flex-start' }}
                              onClick={() =>
                                handleTransferAnnotationsBetweenViews(
                                  displayMode === 'scan' ? 'scan' : 'score'
                                )
                              }
                            >
                              <ArrowLeftRight size={12} />{' '}
                              {displayMode === 'scan' ? 'Auf Noten (XML) übertragen' : 'Auf Vorlage übertragen'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="ab-btn"
                            style={{ width: '100%', justifyContent: 'flex-start' }}
                            disabled={
                              !annotations.some((a) => (a.layer ?? 1) === activeLayer) &&
                              !stamps.some((s) => s.layer === activeLayer)
                            }
                            onClick={() => {
                              const nextStrokes = annotations.filter(
                                (a) => (a.layer ?? 1) !== activeLayer
                              );
                              const nextStamps = stamps.filter((s) => s.layer !== activeLayer);
                              setAnnotations(nextStrokes);
                              setStamps(nextStamps);
                              forscoreStore.saveAnnotations(projectId, nextStrokes);
                              forscoreStore.saveStamps(projectId, nextStamps);
                              setLayerMenuOpen(false);
                            }}
                          >
                            <Eraser size={12} /> Aktive Ebene leeren
                          </button>
                          {layers.length > 1 && (
                            <button
                              type="button"
                              className="ab-btn"
                              style={{ width: '100%', justifyContent: 'flex-start', color: 'var(--red)' }}
                              onClick={() => handleDeleteLayer(activeLayer)}
                            >
                              <Trash2 size={12} />{' '}
                              {pendingDeleteLayerId === activeLayer
                                ? 'Wirklich löschen?'
                                : 'Aktive Ebene löschen'}
                            </button>
                          )}
                        </div>
                      </>,
                      document.body
                    )}
                </div>
        </div>
      )}

      {showKeyboardRoll && musicXmlUrl && (
        <KeyboardRoll
          playbackNotes={activePlaybackNotes}
          midiInNotes={activeMidiInNotes}
          onKeyPress={playPreviewMidiKey}
          onClose={() => setShowKeyboardRoll(false)}
        />
      )}

      {!chromeHidden && (
        <div className="studio-dock-wrap">
          <button
            type="button"
            className="dock-collapse-handle"
            onClick={() => {
              setActivePopup(null);
              setChromeHidden(true);
            }}
            title={t(lang, 'dock.collapse')}
            aria-label={t(lang, 'dock.collapse')}
          >
            <ChevronDown size={14} />
          </button>
          <div className="studio-floating-dock is-symmetrical" role="toolbar" aria-label="Studio Navigation">
            <div className="dock-side-group is-left">
              {openLibraryAction && (
                <button
                  type="button"
                  className="dock-btn"
                  onClick={openLibraryAction}
                  title={t(lang, 'dock.library')}
                >
                  <Library size={17} />
                </button>
              )}
              {onOpenScanMenu && (
                <button
                  type="button"
                  className="dock-btn"
                  onClick={onOpenScanMenu}
                  title={t(lang, 'dock.scan')}
                >
                  <ScanBracketCameraSvg size={18} />
                </button>
              )}
              {musicXmlUrl && (
                <button
                  type="button"
                  className={`dock-btn ${editorActive ? 'active' : ''}`}
                  onClick={() => {
                    setActivePopup(null);
                    setDrawTool('off');
                    setDisplayMode('score');
                    setEditorActive((v) => !v);
                  }}
                  title="Noten-Editor (Klassisch & Handschrift)"
                >
                  <Edit3 size={17} />
                </button>
              )}
              <button
                type="button"
                className={`dock-btn ${
                  activePopup === 'metro' || metronomeOn || metronomeOnlyRunning ? 'active' : ''
                }`}
                onClick={() => toggleStudioPopup('metro')}
                title={t(lang, 'dock.metronome')}
              >
                <MetronomeSvg size={18} />
              </button>
            </div>

            <button
              type="button"
              className={`dock-btn dock-play ${isPlaying || countInBeat !== null ? 'active' : ''}`}
              onClick={() => void handlePlayPause()}
              disabled={audioLoading || loading}
              title={isPlaying ? t(lang, 'dock.pause') : t(lang, 'dock.play')}
            >
              {isPlaying || countInBeat !== null ? <Pause size={20} /> : <Play size={20} />}
            </button>

            <div className="dock-side-group is-right">
              <button
                type="button"
                className={`dock-btn ${activePopup === 'player' ? 'active' : ''}`}
                onClick={() => toggleStudioPopup('player')}
                title={t(lang, 'dock.playback')}
              >
                <SlidersHorizontal size={17} />
              </button>
              <button
                type="button"
                className={`dock-btn ${
                  activePopup === 'practice' || micActive || practiceInputMode === 'midi'
                    ? 'active'
                    : ''
                }`}
                onClick={() => toggleStudioPopup('practice')}
                title={t(lang, 'practice.title')}
              >
                <GraduationCap size={17} />
              </button>
              {projectId && (
                <button
                  type="button"
                  className={`dock-btn ${activePopup === 'pen' || drawTool !== 'off' ? 'active' : ''}`}
                  onClick={() => {
                    setEditorActive(false);
                    toggleStudioPopup('pen');
                  }}
                  title={t(lang, 'dock.pen')}
                >
                  <PenTool size={17} />
                </button>
              )}
              {onOpenThemeMenu ? (
                <button
                  type="button"
                  className="dock-btn"
                  onClick={onOpenThemeMenu}
                  title={t(lang, 'dock.settings')}
                >
                  <Settings size={17} />
                </button>
              ) : (
                onToggleInvertSheet && (
                  <button
                    type="button"
                    className={`dock-btn ${invertSheet ? 'active' : ''}`}
                    onClick={onToggleInvertSheet}
                    title={t(lang, 'sys.invertSheet')}
                  >
                    {invertSheet ? <Sun size={17} /> : <Moon size={17} />}
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
