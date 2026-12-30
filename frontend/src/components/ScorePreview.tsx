import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { OpenSheetMusicDisplay, TransposeCalculator } from 'opensheetmusicdisplay';
import { Soundfont } from 'smplr';
import * as Tone from 'tone';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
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
} from 'lucide-react';
import { api } from '../api';
import { DEFAULT_ANNOTATION_LAYERS, MAX_ANNOTATION_LAYERS, scoreLibraryStore } from '../browser/scoreLibraryStore';
import { t } from '../utils/i18n';
import { detectVisualMeasureBoxesFromImage } from '../utils/scanMeasureBoxes';
import {
  composeChordSymbol,
  copyMeasureXml,
  deleteHarmonyInMeasure,
  deleteMeasureFromScore,
  deleteScoreDynamic,
  deleteScoreHairpin,
  duplicateMeasureAfter,
  findAdjacentSingableNote,
  flipStemForTargets,
  getAllScoreHarmonies,
  getMeasureHarmonies,
  getNoteLyric,
  groupNotesIntoSubdivision,
  insertBlankMeasureAfter,
  insertMeasureDirection,
  insertMultiMeasureHairpin,
  insertNoteSmart,
  insertOctaveShiftInMeasure,
  insertPedalMarkInMeasure,
  listScoreDynamics,
  listScoreHairpins,
  moveScoreDynamic,
  parseChordSymbolText,
  pasteMeasureAt,
  repairBrokenMusicXml,
  repairBrokenMusicXmlDoc,
  resizeScoreHairpin,
  setMeasureBarlineRepeat,
  setMeasureClef,
  setMeasureKeySignature,
  setMeasureRehearsalMark,
  setMeasureTimeSignature,
  setNoteLyric,
  toggleBeamBreakForTarget,
  toggleGraceNoteForTargets,
  toggleOrnamentForTargets,
  updateScoreHairpin,
  upsertHarmonyInMeasure,
  batchApplyArticulation,
  toggleNoteSlur,
  toggleNoteTie,
  applyClassicalHeaderToXml,
  extractScoreHeaderMetadata,
  stripOpeningMetronomeForDisplay,
  type ChordBuilderParts,
  type ChordPlacementMode,
  type EditorAccidental,
  type EditorDots,
  type EditorDuration,
  type NotationInputMode,
  type NoteTarget,
} from '../utils/musicXmlEditor';
import { renderChordDiagramSvg } from '../utils/guitarChords';
import type { UiLanguage } from '../utils/uiTheme';
import { KeyboardRoll, type PlaybackKeyHighlight } from './KeyboardRoll';
import { ColorDotPickerButton } from './ChromaticWheel';
import { NotationEditorBar } from './NotationEditorBar';
import { ScoreEditorCanvasOverlay, type EditorCursorTarget } from './ScoreEditorCanvasOverlay';
import {
  resolveDragSnap,
  setToolbarChromeHidden,
  ToolbarSnapPreview,
  useToolbarDock,
  type SnapTarget,
} from '../utils/toolbarDockRegistry';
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
      { id: 'drawbar_organ', label: 'Zugriegelorgel' },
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

const ZOOM_PRESETS = [0.4, 0.55, 0.72, 0.9, 1.1, 1.35, 1.7, 2.1, 2.6, 3.2, 4.0, 5.0];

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
  onPrev: (openLastPage?: boolean) => void;
  onNext: () => void;
  onExit: () => void;
}

interface ScorePreviewProps {
  projectId?: string;
  title: string;
  projectName?: string;
  projectComposer?: string;
  projectSubtitle?: string;
  musicXmlUrl: string | null;
  midiUrl: string | null;
  isProjectLoading?: boolean;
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
  initialTranspose?: number;
  initialBpm?: number;
  initialCapo?: number;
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
    const cleaned = xmlText.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
    const doc = new DOMParser().parseFromString(cleaned, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) return xmlText;
    let modified = cleaned !== xmlText || repairBrokenMusicXmlDoc(doc);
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
      let currentBeats = 4;
      let currentBeatType = 4;
      let hasActiveTimeSig = false;

      for (let mIdx = 0; mIdx < measures.length; mIdx++) {
        const m = measures[mIdx];
        const mNum = mIdx + 1;
        const divNode = m.getElementsByTagName('divisions')[0];
        if (divNode?.textContent) {
          const d = parseInt(divNode.textContent.trim(), 10);
          if (d > 0) divisions = d;
        }
        const attrTimeNode = m.getElementsByTagName('time')[0];
        if (attrTimeNode) {
          const tb = parseInt(attrTimeNode.getElementsByTagName('beats')[0]?.textContent?.trim() || '', 10);
          const tbt = parseInt(attrTimeNode.getElementsByTagName('beat-type')[0]?.textContent?.trim() || '', 10);
          if (tb > 0 && tbt > 0) {
            currentBeats = tb;
            currentBeatType = tbt;
            hasActiveTimeSig = true;
          }
        }
        const expectedMeasureBeats = currentBeats * (4 / Math.max(1, currentBeatType));
        const measureEventStartIdx = rawEvents.length;
        let cursorDiv = 0;
        let maxCursorDivInMeasure = 0;
        let prevChordBeat = measureStartBeat;
        const measureHarmonies: Array<{ beat: number; midis: number[] }> = [];

        for (const child of Array.from(m.children)) {
          const tag = child.tagName.toLowerCase();
          if (tag === 'harmony' && pIdx === 0) {
            const rStep = child.getElementsByTagName('root-step')[0]?.textContent?.trim().toUpperCase() || '';
            const rAlt = parseInt(child.getElementsByTagName('root-alter')[0]?.textContent || '0', 10) || 0;
            const kind = child.getElementsByTagName('kind')[0]?.textContent?.trim() || 'major';
            const bStep = child.getElementsByTagName('bass-step')[0]?.textContent?.trim().toUpperCase() || '';
            const bAlt = parseInt(child.getElementsByTagName('bass-alter')[0]?.textContent || '0', 10) || 0;
            const rSemi = STEP_TO_SEMITONE[rStep];
            if (rSemi !== undefined) {
              const rootMidi = 48 + ((rSemi + rAlt + 12) % 12); // C3..B3
              let intervals = [0, 4, 7];
              if (kind === 'minor') intervals = [0, 3, 7];
              else if (kind === 'dominant') intervals = [0, 4, 7, 10];
              else if (kind === 'major-seventh') intervals = [0, 4, 7, 11];
              else if (kind === 'minor-seventh') intervals = [0, 3, 7, 10];
              else if (kind === 'diminished') intervals = [0, 3, 6];
              else if (kind === 'diminished-seventh') intervals = [0, 3, 6, 9];
              else if (kind === 'half-diminished') intervals = [0, 3, 6, 10];
              else if (kind === 'augmented') intervals = [0, 4, 8];
              else if (kind === 'suspended-fourth') intervals = [0, 5, 7];
              else if (kind === 'suspended-second') intervals = [0, 2, 7];
              else if (kind === 'major-sixth') intervals = [0, 4, 7, 9];
              else if (kind === 'minor-sixth') intervals = [0, 3, 7, 9];
              else if (kind === 'dominant-ninth') intervals = [0, 4, 7, 10, 14];
              else if (kind === 'major-ninth') intervals = [0, 4, 7, 11, 14];
              else if (kind === 'minor-ninth') intervals = [0, 3, 7, 10, 14];
              else if (kind === 'power') intervals = [0, 7];
              const midis = intervals.map((iv) => rootMidi + iv).filter((mVal) => mVal >= 21 && mVal <= 108);
              if (bStep && STEP_TO_SEMITONE[bStep] !== undefined) {
                const bMidi = 36 + ((STEP_TO_SEMITONE[bStep] + bAlt + 12) % 12);
                midis.unshift(bMidi);
              }
              const offDiv = parseInt(child.getElementsByTagName('offset')[0]?.textContent || '0', 10) || 0;
              measureHarmonies.push({
                beat: measureStartBeat + (cursorDiv + offDiv) / Math.max(1, divisions),
                midis,
              });
            }
          } else if (tag === 'note') {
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
        let mDurBeats = maxCursorDivInMeasure > 0 ? maxCursorDivInMeasure / Math.max(1, divisions) : expectedMeasureBeats;
        // Guard against imperfect polyphonic scan measures (e.g. RH 8th + 16th bars) dragging subsequent measures off-beat
        if (
          hasActiveTimeSig &&
          mIdx > 0 &&
          expectedMeasureBeats > 0 &&
          mDurBeats > expectedMeasureBeats &&
          mDurBeats <= expectedMeasureBeats * 1.45
        ) {
          mDurBeats = expectedMeasureBeats;
          const barEndBeat = measureStartBeat + mDurBeats;
          for (let ei = measureEventStartIdx; ei < rawEvents.length; ei++) {
            const ev = rawEvents[ei];
            if (ev.beat >= barEndBeat) {
              ev.beat = Math.max(measureStartBeat, barEndBeat - 0.125);
            }
            if (ev.note && ev.beat + ev.note.durationBeats > barEndBeat) {
              ev.note.durationBeats = Math.max(0.125, barEndBeat - ev.beat);
            }
          }
        }
        if (measureHarmonies.length > 0) {
          const accKey = 999;
          if (!tracks.some((tr) => tr.staffKey === accKey)) {
            tracks.push({
              staffKey: accKey,
              instrumentIdx: parts.length,
              staffIdx: 0,
              label: 'Akkord-Begleitung',
            });
          }
          measureHarmonies.sort((a, b) => a.beat - b.beat);
          measureHarmonies.forEach((hm, hIdx) => {
            const nextBeat =
              hIdx + 1 < measureHarmonies.length
                ? measureHarmonies[hIdx + 1].beat
                : measureStartBeat + mDurBeats;
            const dur = Math.max(0.5, nextBeat - hm.beat);
            if (hm.beat + dur > maxBeats) maxBeats = hm.beat + dur;
            hm.midis.forEach((midi) => {
              rawEvents.push({
                beat: hm.beat,
                measureNumber: mNum,
                note: { midi, durationBeats: dur, velocity: 52, staffKey: accKey },
              });
            });
          });
        }
        measureStartBeat += mDurBeats;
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
  projectName,
  projectComposer,
  projectSubtitle,
  musicXmlUrl,
  midiUrl: _midiUrl,
  isProjectLoading = false,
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
  initialTranspose,
  initialBpm,
  initialCapo,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scoreScrollRef = useRef<HTMLDivElement | null>(null);
  const scanScrollRef = useRef<HTMLDivElement | null>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const stepsRef = useRef<PlaybackStep[]>([]);
  const totalBeatsRef = useRef<number>(0);
  const rawXmlRef = useRef<string | null>(null);
  const musicXmlUrlRef = useRef<string | null>(musicXmlUrl);
  musicXmlUrlRef.current = musicXmlUrl;
  const xmlSystemBreaksRef = useRef<number[]>([]);
  const prevMusicXmlByProjectRef = useRef<{ projectId?: string; url: string | null }>({
    projectId: undefined,
    url: null,
  });
  const renderSeqRef = useRef<number>(0);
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
  const [playerSubTab, setPlayerSubTab] = useState<'playback' | 'mixer'>('playback');
  const [showPitchPipe, setShowPitchPipe] = useState(false);

  // Persistent note pitch evaluation bars on MusicXML notes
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

  // Dockable Notation Editor states (Manual + Direct Handwriting + Select/Marquee)
  const [editorActive, setEditorActive] = useState(initialOpenEditor);
  const [scoreRenderVersion, setScoreRenderVersion] = useState(0);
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
  const [editorMode, setEditorMode] = useState<NotationInputMode>('manual');
  const [editorLinearMode, setEditorLinearMode] = useState<boolean>(true);
  const editorLinearModeRef = useRef<boolean>(true);
  editorLinearModeRef.current = editorLinearMode;
  const pendingUndoHandlerRef = useRef<(() => boolean) | null>(null);
  const [editorChordMode, setEditorChordMode] = useState<ChordPlacementMode>('auto');
  const [editorVoiceLayer, setEditorVoiceLayer] = useState<1 | 2>(1);
  const [copiedMeasureXml, setCopiedMeasureXml] = useState<string | null>(null);
  const [chordStripOpen, setChordStripOpen] = useState(false);
  const {
    dockState: chordDockState,
    style: chordDockStyle,
    observeElement: observeChordStrip,
    setFloatingPos: setChordFloatingPos,
    commitSnap: commitChordSnap,
    setSnapPreview: setChordSnapPreview,
  } = useToolbarDock('editor-chord', editorActive && chordStripOpen);
  const chordStripRef = useRef<HTMLDivElement | null>(null);
  const chordStripDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    pendingSnap: SnapTarget | null;
  } | null>(null);
  const [chordBeatOffset, setChordBeatOffset] = useState(0);
  const [chordRoot, setChordRoot] = useState('C');
  const [chordAcc, setChordAcc] = useState<'' | '#' | 'b'>('');
  const [chordTriad, setChordTriad] = useState<ChordBuilderParts['triad']>('');
  const [chordExt, setChordExt] = useState<ChordBuilderParts['ext']>('');
  const [chordAlts, setChordAlts] = useState<string[]>([]);
  const [chordBassRoot, setChordBassRoot] = useState('');
  const [chordBassAcc, setChordBassAcc] = useState<'' | '#' | 'b'>('');
  const [chordDraft, setChordDraft] = useState('C');
  const [lyricStripOpen, setLyricStripOpen] = useState(false);
  const {
    dockState: lyricDockState,
    style: lyricDockStyle,
    observeElement: observeLyricStrip,
    setFloatingPos: setLyricFloatingPos,
    commitSnap: commitLyricSnap,
    setSnapPreview: setLyricSnapPreview,
  } = useToolbarDock('editor-lyric', editorActive && lyricStripOpen);
  const lyricStripRef = useRef<HTMLDivElement | null>(null);
  const lyricStripDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    pendingSnap: SnapTarget | null;
  } | null>(null);
  const [lyricVerse, setLyricVerse] = useState(1);

  useEffect(() => {
    setToolbarChromeHidden(chromeHidden);
  }, [chromeHidden]);

  useEffect(() => {
    const el = chordStripRef.current;
    if (!el || !editorActive || !chordStripOpen) return;
    observeChordStrip(el);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => observeChordStrip(el));
    ro.observe(el);
    return () => ro.disconnect();
  }, [chordStripOpen, editorActive, observeChordStrip]);

  useEffect(() => {
    const el = lyricStripRef.current;
    if (!el || !editorActive || !lyricStripOpen) return;
    observeLyricStrip(el);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => observeLyricStrip(el));
    ro.observe(el);
    return () => ro.disconnect();
  }, [editorActive, lyricStripOpen, observeLyricStrip]);
  const [lyricDraft, setLyricDraft] = useState('');
  const [showGuitarDiagrams, setShowGuitarDiagrams] = useState(false);
  const [guitarCapo, setGuitarCapo] = useState(initialCapo ?? 0);
  const [midiStepInput, setMidiStepInput] = useState(false);
  const [midiLiveRecord, setMidiLiveRecord] = useState(false);
  const midiChordBufRef = useRef<number[]>([]);
  const midiChordTimerRef = useRef<number | null>(null);
  const midiRecStartMsRef = useRef<number>(0);
  const midiRecNotesRef = useRef<Array<{ midi: number; startMs: number; endMs?: number }>>([]);
  const [editorDur, setEditorDur] = useState<EditorDuration>('quarter');
  const [editorDots, setEditorDots] = useState<EditorDots>(0);
  const [editorIsRest, setEditorIsRest] = useState(false);
  const [editorTripletMode, setEditorTripletMode] = useState(false);
  const [editorAccidental, setEditorAccidental] = useState<EditorAccidental>(null);
  const [editorAccidentalPinned, setEditorAccidentalPinned] = useState(false);
  const [editorDrawingActive, setEditorDrawingActive] = useState(false);
  const [writingFocusActive, setWritingFocusActive] = useState(false);
  const writingFocusPrevZoomRef = useRef<number | null>(null);
  const [keyboardStepInput, setKeyboardStepInput] = useState(false);
  const [practiceExactOctave, setPracticeExactOctave] = useState(false);
  const pendingScrollRestoreRef = useRef<{ top: number; left: number } | null>(null);
  const editorTargetMeasureRef = useRef<number>(1);
  const pendingEditorAnchorRef = useRef<{ measure: number; beatOffset?: number; stepIdx: number } | null>(null);
  const lastLoadedProjectIdRef = useRef<string | undefined>(undefined);
  const osmdNeedsDeferredRenderRef = useRef<boolean>(false);
  const displayModeRef = useRef<DisplayMode>(displayMode);
  displayModeRef.current = displayMode;
  const editorActiveRef = useRef(editorActive);
  useEffect(() => {
    editorActiveRef.current = editorActive;
    const osmd = osmdRef.current;
    if (!osmd) return;
    const shouldFollow = !editorActive && displayModeRef.current !== 'scan';
    osmd.FollowCursor = shouldFollow;
    if (osmd.cursor?.CursorOptions) {
      osmd.cursor.CursorOptions.follow = shouldFollow;
    }
  }, [editorActive]);
  const [editorTargetStaff, setEditorTargetStaff] = useState<number>(1);
  const [editorTargetMeasure, setEditorTargetMeasure] = useState<number>(1);
  useEffect(() => {
    editorTargetMeasureRef.current = editorTargetMeasure;
  }, [editorTargetMeasure]);
  const [editorKeyFifths, setEditorKeyFifths] = useState<number>(0);
  const [editorTempoVal, setEditorTempoVal] = useState<number>(120);
  const [editedXml, setEditedXml] = useState<string | null>(null);
  const [editorUndoStack, setEditorUndoStack] = useState<string[]>([]);
  const [editorRedoStack, setEditorRedoStack] = useState<string[]>([]);
  const [editorDirty, setEditorDirty] = useState(false);
  const [editorSaving, setEditorSaving] = useState(false);
  const [selectedNoteTargets, setSelectedNoteTargets] = useState<NoteTarget[]>([]);
  const [practiceInputMode, setPracticeInputMode] = useState<'off' | 'mic' | 'midi'>('off');
  const [showKeyboardRoll, setShowKeyboardRoll] = useState(false);
  const [staffTracks, setStaffTracks] = useState<StaffTrackInfo[]>([]);
  const audibleStaffKeysRef = useRef<Set<number>>(new Set());
  const [zoomMode, setZoomMode] = useState<'auto' | 'manual'>('auto');
  const [zoom, setZoom] = useState(() => computeSmartZoom(window.innerWidth));
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const [scanZoom, setScanZoom] = useState(1.0);
  const [liveScoreScale, setLiveScoreScale] = useState(1);

  // Transposition & Rehearsal studio states
  const [transposeSemitones, setTransposeSemitones] = useState(initialTranspose ?? 0);
  useEffect(() => {
    if (typeof initialTranspose === 'number') setTransposeSemitones(initialTranspose);
    if (typeof initialCapo === 'number') setGuitarCapo(initialCapo);
    if (typeof initialBpm === 'number' && initialBpm >= 40 && initialBpm <= 240) setBpm(initialBpm);
  }, [projectId, initialTranspose, initialBpm, initialCapo]);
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

  // Measure Boxes for scan-mode synchronized playhead
  const [measureBoxes, setMeasureBoxes] = useState<ScoreMeasureBox[]>(() =>
    projectId ? scoreLibraryStore.getMeasureBoxes(projectId) : []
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
      ? scoreLibraryStore.getLayers(projectId)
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
    max: 5.0,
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
    max: 4.0,
    enabled: (displayMode === 'scan' || displayMode === 'split') && drawTool === 'off',
    commitOnEnd: false,
    onZoomChange: setScanZoom,
    rebindKey: `${displayMode}-${hasOriginal}-${scanPageIdx}`,
  });
  const [annotations, setAnnotations] = useState<AnnotationStroke[]>(() =>
    projectId ? scoreLibraryStore.getAnnotations(projectId) : []
  );
  const [stamps, setStamps] = useState<AnnotationStamp[]>(() =>
    projectId ? scoreLibraryStore.getStamps(projectId) : []
  );
  const [jumpLinks, setJumpLinks] = useState<ScoreJumpLink[]>(() =>
    projectId ? scoreLibraryStore.getJumpLinks(projectId) : []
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
    setMeasureBoxes(projectId ? scoreLibraryStore.getMeasureBoxes(projectId) : []);
  }, [projectId, cacheKey]);

  // Lazy per-page visual barline measureBox detection (ONLY in scan/split mode, never during editing)
  useEffect(() => {
    if (
      displayMode === 'score' ||
      editorActive ||
      isProjectLoading ||
      totalMeasures <= 0 ||
      originalPages.length === 0 ||
      !rawXmlRef.current
    ) {
      return;
    }
    const pIdx = Math.max(0, Math.min(originalPages.length - 1, scanPageIdx));
    const pageAsset = originalPages[pIdx];
    if (!pageAsset?.url) return;

    const xmlStr = rawXmlRef.current;
    const sysBreaks = xmlSystemBreaksRef.current;
    const mWeights: number[] = [];
    const measureRegex = /<measure\b[^>]*number="(\d+)"[^>]*>([\s\S]*?)(?=<\/measure>)/gi;
    let mMatch: RegExpExecArray | null;
    while ((mMatch = measureRegex.exec(xmlStr)) !== null) {
      const body = mMatch[2];
      const durMatches = Array.from(body.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)).filter(
        (nm) => !/<chord\b/i.test(nm[1])
      );
      const durSum = durMatches.reduce((acc, nm) => {
        const dm = nm[1].match(/<duration>\s*(\d+)\s*<\/duration>/i);
        return acc + (dm ? parseInt(dm[1], 10) : 6);
      }, 0);
      mWeights.push(Math.max(0.35, Math.min(2.2, Math.sqrt(Math.max(4, durSum) / 24))));
    }

    const isPageBoxesValid = (boxes: ScoreMeasureBox[], expectedCount: number): boolean => {
      if (boxes.length === 0) return false;
      if (expectedCount >= 3) {
        for (const b of boxes) {
          if (b.x1 - b.x0 > 0.72 || b.y1 - b.y0 > 0.45) return false;
        }
      }
      return true;
    };

    const pageCount = originalPages.length;
    const perPage = Math.ceil(totalMeasures / pageCount);
    const mStart = pIdx * perPage + 1;
    const mEnd = Math.min(totalMeasures, (pIdx + 1) * perPage);
    const countForPage = Math.max(0, mEnd - mStart + 1);
    if (countForPage === 0) return;

    const existingForPage = measureBoxes.filter((b) => b.pageIdx === pIdx);
    // Preserve valid exact boxes (e.g. native Rust OMR measureBoxes) whenever ALL measures 1..totalMeasures are cached
    if (measureBoxes.length === totalMeasures && isPageBoxesValid(existingForPage, existingForPage.length)) {
      if (pIdx === 0 && sysBreaks.length >= 2 && sysBreaks[0] === 1) {
        const expectedRow0 = sysBreaks[1] - 1;
        if (expectedRow0 > 0 && existingForPage.length > expectedRow0) {
          const sameRowAsM1 = existingForPage.filter(
            (b) => Math.abs(b.y0 - existingForPage[0].y0) < 0.045
          ).length;
          if (sameRowAsM1 === expectedRow0) return;
        } else {
          return;
        }
      } else {
        return;
      }
    } else if (existingForPage.length === countForPage && isPageBoxesValid(existingForPage, countForPage)) {
      if (pIdx === 0 && sysBreaks.length >= 2 && sysBreaks[0] === 1) {
        const expectedRow0 = sysBreaks[1] - 1;
        if (expectedRow0 > 0 && existingForPage.length > expectedRow0) {
          const sameRowAsM1 = existingForPage.filter(
            (b) => Math.abs(b.y0 - existingForPage[0].y0) < 0.045
          ).length;
          if (sameRowAsM1 === expectedRow0) return;
        } else {
          return;
        }
      } else {
        return;
      }
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const pageBreaks = sysBreaks
            .filter((b) => b >= mStart && b <= mEnd)
            .map((b) => b - mStart + 1);
          const pageWeights = mWeights.slice(mStart - 1, mEnd);
          const detected = await detectVisualMeasureBoxesFromImage(
            pageAsset.url,
            countForPage,
            pageBreaks.length >= 2 ? pageBreaks : undefined,
            pageWeights.length === countForPage ? pageWeights : undefined
          );
          if (cancelled || detected.length === 0) return;
          const mapped: ScoreMeasureBox[] = detected.map((b) => ({
            pageIdx: pIdx,
            measure: mStart + b.measure - 1,
            x0: b.x0,
            y0: b.y0,
            x1: b.x1,
            y1: b.y1,
          }));
          setMeasureBoxes((prev) => {
            const next = [...prev.filter((b) => b.pageIdx !== pIdx), ...mapped];
            if (projectId) {
              scoreLibraryStore.saveMeasureBoxes(projectId, next);
            }
            return next;
          });
        } catch {
          // graceful fallback handled by activeScanMeasureBox
        }
      })();
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [displayMode, editorActive, isProjectLoading, scanPageIdx, originalPages, projectId, totalMeasures]);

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
    // Clear loop refs first so stopPlayback(true) resets strictly to measure 1 / step 0 on project switch
    loopEnabledRef.current = false;
    loopStartRef.current = null;
    loopEndRef.current = null;
    setLoopEnabled(false);
    setLoopStartIdx(null);
    setLoopEndIdx(null);
    stopPlayback(true);
    stepIndexRef.current = 0;
    cursorStepRef.current = 0;
    setCurrentStepIdx(0);
    setCurrentBeat(0);
    setCurrentMeasure(1);
    setIsPaused(false);
    if (scoreScrollRef.current) {
      scoreScrollRef.current.scrollTop = 0;
      scoreScrollRef.current.scrollLeft = 0;
    }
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
    setEditorTargetMeasure(1);
    editorTargetMeasureRef.current = 1;
    pendingScrollRestoreRef.current = null;
    pendingEditorAnchorRef.current = null;
    osmdNeedsDeferredRenderRef.current = false;
    renderSeqRef.current++;
    rawXmlRef.current = null;
    xmlSystemBreaksRef.current = [];
    setError(null);
    setLoading(false);
    try {
      osmdRef.current?.clear();
    } catch {
      // ignore
    }
    osmdRef.current = null;
    onDirtyChange?.(false);
    setSelectedNoteTargets([]);
    setEditorActive(false);
    pitchEvalMapRef.current.clear();
    stepPosCacheRef.current.clear();
    setPitchEvalHistory([]);
    {
      const nextLayers = projectId
        ? scoreLibraryStore.getLayers(projectId)
        : DEFAULT_ANNOTATION_LAYERS.map((l) => ({ ...l }));
      setLayers(nextLayers);
      setActiveLayer(nextLayers[0]?.id ?? 1);
      setPendingDeleteLayerId(null);
      undoStackRef.current = [];
    }
    setAnnotations(projectId ? scoreLibraryStore.getAnnotations(projectId) : []);
    setStamps(projectId ? scoreLibraryStore.getStamps(projectId) : []);
    setJumpLinks(projectId ? scoreLibraryStore.getJumpLinks(projectId) : []);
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
    if (isProjectLoading) return;
    const prev = prevMusicXmlByProjectRef.current;
    const justGainedXmlOnSameProject =
      prev.projectId === projectId && !prev.url && Boolean(musicXmlUrl);
    prevMusicXmlByProjectRef.current = { projectId, url: musicXmlUrl };
    if (justGainedXmlOnSameProject) {
      setDisplayMode('score');
      return;
    }
    if (!musicXmlUrl && hasOriginal) {
      setDisplayMode('scan');
    } else if (musicXmlUrl && !hasOriginal) {
      setDisplayMode('score');
    }
  }, [musicXmlUrl, hasOriginal, isProjectLoading, projectId]);

  // Single clean debounced resize / orientation handler (replaces OSMD's leaking global autoResize listener)
  useEffect(() => {
    let timerId: number | null = null;
    const handleViewportChange = (immediate = false) => {
      const run = () => {
        const w = stageRef.current?.clientWidth || window.innerWidth;
        const effectiveW = displayMode === 'split' && w > 760 ? w * 0.56 : w;
        if (zoomMode === 'auto') {
          const nextZoom = computeSmartZoom(effectiveW);
          if (Math.abs(nextZoom - zoomRef.current) >= 0.01) {
            setZoom(nextZoom);
            return;
          }
        }
        const osmd = osmdRef.current;
        if (osmd && osmd.Sheet && displayModeRef.current !== 'scan' && containerRef.current) {
          const sTop = scoreScrollRef.current?.scrollTop ?? 0;
          const sLeft = scoreScrollRef.current?.scrollLeft ?? 0;
          try {
            osmd.render();
            setScoreRenderVersion((v) => v + 1);
            moveOsmdCursorToStep(stepIndexRef.current, !editorActiveRef.current);
            if (editorActiveRef.current && scoreScrollRef.current) {
              scoreScrollRef.current.scrollTop = sTop;
              scoreScrollRef.current.scrollLeft = sLeft;
            }
          } catch {
            // ignore
          }
        }
      };
      if (timerId !== null) window.clearTimeout(timerId);
      if (immediate) run();
      else timerId = window.setTimeout(run, 180);
    };

    const onResize = () => handleViewportChange(false);
    handleViewportChange(true);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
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
  const moveOsmdCursorToStep = useCallback((targetIdx: number, allowFollow = true) => {
    const osmd = osmdRef.current;
    const cursor = osmd?.cursor;
    if (!cursor) return;
    const prevFollow = osmd.FollowCursor;
    const prevCursorOptFollow = cursor.CursorOptions?.follow;
    const shouldFollow = allowFollow && !editorActiveRef.current && displayModeRef.current !== 'scan';
    try {
      osmd.FollowCursor = shouldFollow;
      if (cursor.CursorOptions) cursor.CursorOptions.follow = shouldFollow;
      cursor.reset();
      for (let i = 0; i < targetIdx && !cursor.Iterator.EndReached; i++) {
        cursor.next();
      }
      cursor.show();
      cursorStepRef.current = targetIdx;
    } catch {
      // ignore
    } finally {
      osmd.FollowCursor = prevFollow;
      if (cursor.CursorOptions && prevCursorOptFollow !== undefined) {
        cursor.CursorOptions.follow = prevCursorOptFollow;
      }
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
      try {
        osmdRef.current?.clear();
      } catch {
        // ignore
      }
      osmdRef.current = null;
      fallbackSynthRef.current?.dispose();
      audioCtxRef.current?.close().catch(() => {});
    };
  }, [stopPlayback, stopTuner]);

  /** Extract playback steps from OSMD, properly supporting musical repeats & polyphonic 8th+16th voices! */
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
    const triggeredNotes = new Set<unknown>();

    while (!cursor.Iterator.EndReached && guard < 12000) {
      guard++;
      const iter = cursor.Iterator as unknown as {
        currentTimeStamp: { RealValue: number };
        CurrentMeasureIndex?: number;
        JumpOccurred?: boolean;
      };
      const rawBeat = iter.currentTimeStamp.RealValue * 4;
      const measureNumber = (iter.CurrentMeasureIndex ?? 0) + 1;
      if (measureNumber > maxMeasure) maxMeasure = measureNumber;

      let sameSpotNoJump = false;
      if (prevRawBeat !== null) {
        const diff = rawBeat - prevRawBeat;
        const jumped =
          Boolean(iter.JumpOccurred) ||
          diff < -0.0001 ||
          (prevMeasureNumber !== null &&
            (measureNumber < prevMeasureNumber || measureNumber > prevMeasureNumber + 1));
        if (jumped) {
          triggeredNotes.clear();
          cumBeat += Math.max(0.125, lastAdvance);
        } else if (Math.abs(diff) <= 0.0001) {
          sameSpotNoJump = true;
        } else {
          cumBeat += diff;
          lastAdvance = diff;
        }
      }
      prevRawBeat = rawBeat;
      prevMeasureNumber = measureNumber;

      const notesUnder = cursor.NotesUnderCursor();
      const stepNotes: StepNote[] = [];

      for (const n of notesUnder) {
        if (n.isRest()) continue;
        if (n.NoteTie && n.NoteTie.StartNote !== n) continue;
        if (triggeredNotes.has(n)) continue;
        triggeredNotes.add(n);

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

      if (
        sameSpotNoJump &&
        steps.length > 0 &&
        steps[steps.length - 1].measureNumber === measureNumber
      ) {
        steps[steps.length - 1].notes.push(...stepNotes);
      } else {
        steps.push({
          index: steps.length,
          beat: cumBeat,
          measureNumber,
          notes: stepNotes,
        });
      }
      cursor.next();
    }

    cursor.reset();
    cursor.show();
    cursorStepRef.current = 0;
    return { steps, maxBeats, maxMeasure };
  };

  const renderOsmdNowRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    const seq = ++renderSeqRef.current;
    const isSameProjectEdit =
      editedXml !== null && lastLoadedProjectIdRef.current === projectId;
    lastLoadedProjectIdRef.current = projectId;

    if (!isSameProjectEdit) {
      loopEnabledRef.current = false;
      loopStartRef.current = null;
      loopEndRef.current = null;
      setLoopStartIdx(null);
      setLoopEndIdx(null);
      setLoopEnabled(false);
      stopPlayback(true);
      stepsRef.current = [];
      totalBeatsRef.current = 0;
      setTotalBeats(0);
      setStepCount(0);
      setTotalMeasures(0);
      stepIndexRef.current = 0;
      cursorStepRef.current = 0;
      setCurrentStepIdx(0);
      setCurrentBeat(0);
      setCurrentMeasure(1);
      setStaffTracks([]);
      osmdNeedsDeferredRenderRef.current = false;
      if (playerSubTab === 'mixer') {
        setPlayerSubTab('playback');
      }
    } else if (playingRef.current) {
      stopPlayback(false);
    }

    if (!musicXmlUrl) {
      rawXmlRef.current = null;
      xmlSystemBreaksRef.current = [];
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;

    const extractRawSystemBreaks = (xml: string): number[] => {
      const breaks: number[] = [];
      const re = /<measure\b[^>]*number="(\d+)"[^>]*>([\s\S]*?)(?=<\/measure>)/gi;
      let match: RegExpExecArray | null;
      while ((match = re.exec(xml)) !== null) {
        const mNum = parseInt(match[1], 10);
        if (mNum === 1 || /<print\b[^>]*new-system="yes"/i.test(match[2])) {
          breaks.push(mNum);
        }
      }
      return breaks;
    };

    const loadTimelineOnly = async (rawXmlInput?: string) => {
      try {
        const fetchUrl = musicXmlUrl.startsWith('blob:')
          ? musicXmlUrl
          : `${musicXmlUrl}?v=${encodeURIComponent(cacheKey)}`;
        const rawXml = rawXmlInput ?? (await api.fetchText(fetchUrl));
        if (cancelled || seq !== renderSeqRef.current) return;
        xmlSystemBreaksRef.current = extractRawSystemBreaks(rawXml);
        const xmlText = sanitizeScoreXml(rawXml);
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
        osmdNeedsDeferredRenderRef.current = true;
      } catch {
        // scan image remains viewable even without parsed timeline
      }
    };

    const savedScrollTop = scoreScrollRef.current?.scrollTop ?? 0;
    const savedScrollLeft = scoreScrollRef.current?.scrollLeft ?? 0;

    const renderScore = async (preservePlayback = isSameProjectEdit) => {
      if (!containerRef.current) return;
      try {
        if (!preservePlayback) {
          setLoading(true);
          setError(null);
          await new Promise<void>((r) =>
            window.requestAnimationFrame(() => window.setTimeout(r, 0))
          );
          if (cancelled || seq !== renderSeqRef.current || !containerRef.current) return;
        }
        const rawXml =
          isSameProjectEdit && editedXml !== null
            ? editedXml
            : await api.fetchText(
                musicXmlUrl.startsWith('blob:')
                  ? musicXmlUrl
                  : `${musicXmlUrl}?v=${encodeURIComponent(cacheKey)}`
              );
        if (cancelled || seq !== renderSeqRef.current || !containerRef.current) return;
        xmlSystemBreaksRef.current = extractRawSystemBreaks(rawXml);
        const xmlText = sanitizeScoreXml(rawXml);
        rawXmlRef.current = xmlText;
        const beatsMatch = xmlText.match(/<beats>\s*(\d+)\s*<\/beats>/i);
        beatsPerMeasureRef.current = beatsMatch
          ? Math.max(1, Math.min(12, parseInt(beatsMatch[1], 10) || 4))
          : 4;
        if (cancelled || !containerRef.current) return;

        const containerEl = containerRef.current;
        const containerW = containerEl.clientWidth || window.innerWidth;
        const isNarrowMobile = containerW < 560;
        const shouldFollow = !editorActiveRef.current && displayModeRef.current !== 'scan';
        const wantMultiRest = false; // Show measures in the exact same structure as the saved file!
        const wantLinear = editorActiveRef.current && editorLinearModeRef.current;

        if (wantLinear) {
          containerEl.style.minHeight = '';
          containerEl.style.minWidth = '';
        } else if (preservePlayback && containerEl.offsetHeight > 0) {
          containerEl.style.minHeight = `${containerEl.offsetHeight}px`;
          containerEl.style.minWidth = `${containerEl.offsetWidth}px`;
        }

        const applyOsmdSpacingRules = (
          targetOsmd: OpenSheetMusicDisplay,
          isEditor: boolean,
          isLinear: boolean,
          narrow: boolean
        ) => {
          targetOsmd.EngravingRules.AutoGenerateMultipleRestMeasuresFromRestMeasures = wantMultiRest;
          targetOsmd.EngravingRules.RenderMultipleRestMeasures = wantMultiRest;
          targetOsmd.EngravingRules.RenderSingleHorizontalStaffline = isLinear;
          if (isEditor) {
            targetOsmd.EngravingRules.CompactMode = false;
            targetOsmd.EngravingRules.PageTopMargin = narrow ? 1.2 : 1.6;
            targetOsmd.EngravingRules.PageLeftMargin = narrow ? 0.8 : 2.0;
            targetOsmd.EngravingRules.PageRightMargin = narrow ? 0.8 : 2.0;
            targetOsmd.EngravingRules.StaffDistance = narrow ? 7.2 : 8.0;
            targetOsmd.EngravingRules.BetweenStaffDistance = narrow ? 6.0 : 6.8;
            targetOsmd.EngravingRules.MinimumDistanceBetweenSystems = narrow ? 4.8 : 5.5;
            targetOsmd.EngravingRules.MinSkyBottomDistBetweenSystems = narrow ? 3.6 : 4.4;
            targetOsmd.EngravingRules.VoiceSpacingMultiplierVexflow = isLinear
              ? narrow
                ? 1.42
                : 1.58
              : narrow
                ? 1.22
                : 1.36;
            targetOsmd.EngravingRules.VoiceSpacingAddendVexflow = isLinear
              ? narrow
                ? 9.5
                : 12.5
              : narrow
                ? 6.0
                : 8.0;
            targetOsmd.EngravingRules.SoftmaxFactorVexFlow = 12;
            targetOsmd.EngravingRules.MeasureLeftMargin = 1.5;
            targetOsmd.EngravingRules.MeasureRightMargin = 2.2;
            targetOsmd.EngravingRules.StretchLastSystemLine = false;
          } else if (narrow) {
            targetOsmd.EngravingRules.CompactMode = true;
            targetOsmd.EngravingRules.PageTopMargin = 1.1;
            targetOsmd.EngravingRules.PageLeftMargin = 0.6;
            targetOsmd.EngravingRules.PageRightMargin = 0.6;
            targetOsmd.EngravingRules.StaffDistance = 6.2;
            targetOsmd.EngravingRules.BetweenStaffDistance = 5.0;
            targetOsmd.EngravingRules.MinSkyBottomDistBetweenSystems = 3.2;
            targetOsmd.EngravingRules.VoiceSpacingMultiplierVexflow = 0.76;
            targetOsmd.EngravingRules.VoiceSpacingAddendVexflow = 2.0;
            targetOsmd.EngravingRules.SoftmaxFactorVexFlow = 100;
            targetOsmd.EngravingRules.MeasureLeftMargin = 0.8;
            targetOsmd.EngravingRules.MeasureRightMargin = 0.8;
            targetOsmd.EngravingRules.StretchLastSystemLine = false;
          } else {
            targetOsmd.EngravingRules.CompactMode = false;
            targetOsmd.EngravingRules.PageTopMargin = 1.5;
            targetOsmd.EngravingRules.PageLeftMargin = 2.2;
            targetOsmd.EngravingRules.PageRightMargin = 2.2;
            targetOsmd.EngravingRules.StaffDistance = 7.0;
            targetOsmd.EngravingRules.BetweenStaffDistance = 6.0;
            targetOsmd.EngravingRules.MinSkyBottomDistBetweenSystems = 4.2;
            targetOsmd.EngravingRules.VoiceSpacingMultiplierVexflow = 1.0;
            targetOsmd.EngravingRules.VoiceSpacingAddendVexflow = 3.0;
            targetOsmd.EngravingRules.SoftmaxFactorVexFlow = 100;
            targetOsmd.EngravingRules.MeasureLeftMargin = 0.8;
            targetOsmd.EngravingRules.MeasureRightMargin = 0.8;
            targetOsmd.EngravingRules.StretchLastSystemLine = false;
          }
        };

        let osmd = preservePlayback ? osmdRef.current : null;
        if (osmd && Boolean(osmd.EngravingRules.RenderSingleHorizontalStaffline) !== wantLinear) {
          osmd = null;
        }
        if (osmd) {
          osmd.FollowCursor = shouldFollow;
          if (osmd.cursor?.CursorOptions) {
            osmd.cursor.CursorOptions.follow = shouldFollow;
          }
          applyOsmdSpacingRules(osmd, editorActiveRef.current, wantLinear, isNarrowMobile);
          if (wantLinear) {
            try {
              osmd.clear();
            } catch {
              // ignore
            }
          }
        } else {
          try {
            osmdRef.current?.clear();
          } catch {
            // ignore
          }
          osmdRef.current = null;
          containerEl.innerHTML = '';
          osmd = new OpenSheetMusicDisplay(containerEl, {
            autoResize: false,
            drawTitle: false,
            drawSubtitle: false,
            drawComposer: false,
            drawLyricist: false,
            drawCredits: false,
            drawPartNames: !isNarrowMobile && !wantLinear,
            drawMeasureNumbers: true,
            drawMeasureNumbersOnlyAtSystemStart: !wantLinear,
            renderSingleHorizontalStaffline: wantLinear,
            autoGenerateMultipleRestMeasuresFromRestMeasures: wantMultiRest,
            followCursor: shouldFollow,
            cursorsOptions: [
              {
                type: 0,
                color: '#0284c7',
                alpha: 0.42,
                follow: shouldFollow,
              },
            ],
            backend: 'svg',
          });

          osmd.EngravingRules.DefaultFontFamily = 'Georgia, "Times New Roman", serif';
          osmd.EngravingRules.ChordSymbolTextHeight = 2.15;
          osmd.EngravingRules.ChordSymbolRelativeXOffset = -0.3;
          applyOsmdSpacingRules(osmd, editorActiveRef.current, wantLinear, isNarrowMobile);
          osmdRef.current = osmd;
        }

        // Strip redundant Measure-1 opening tempo/metronome ONLY from the OSMD display copy
        // because the classical engraved header owns the opening tempo line above the staves.
        const loadAndRender = async (targetOsmd: OpenSheetMusicDisplay, sourceXml: string) => {
          await targetOsmd.load(stripOpeningMetronomeForDisplay(sourceXml));
          if (cancelled || !containerRef.current) return false;
          if (containerRef.current.clientWidth === 0) {
            await new Promise((r) => requestAnimationFrame(r));
          }
          if (cancelled || !containerRef.current || containerRef.current.clientWidth === 0) return false;
          if (transposeSemitones !== 0 && targetOsmd.Sheet) {
            targetOsmd.TransposeCalculator = new TransposeCalculator();
            targetOsmd.Sheet.Transpose = transposeSemitones;
            targetOsmd.updateGraphic();
          }
          targetOsmd.zoom = zoom;
          targetOsmd.render();
          return true;
        };

        let renderedOk = false;
        try {
          renderedOk = await loadAndRender(osmd, xmlText);
        } catch (firstErr) {
          console.warn('[ScorePreview] First OSMD render failed, retrying with fresh instance + repaired XML:', firstErr);
          const repairedXml = repairBrokenMusicXml(xmlText);
          rawXmlRef.current = repairedXml;
          try {
            osmdRef.current?.clear();
          } catch {
            // ignore
          }
          osmdRef.current = null;
          containerEl.innerHTML = '';
          const freshOsmd = new OpenSheetMusicDisplay(containerEl, {
            autoResize: false,
            drawTitle: false,
            drawSubtitle: false,
            drawComposer: false,
            drawLyricist: false,
            drawCredits: false,
            drawPartNames: !isNarrowMobile,
            drawMeasureNumbers: true,
            drawMeasureNumbersOnlyAtSystemStart: true,
            autoGenerateMultipleRestMeasuresFromRestMeasures: wantMultiRest,
            followCursor: shouldFollow,
            cursorsOptions: [
              {
                type: 0,
                color: '#0284c7',
                alpha: 0.42,
                follow: shouldFollow,
              },
            ],
            backend: 'svg',
          });
          freshOsmd.EngravingRules.DefaultFontFamily = 'Georgia, "Times New Roman", serif';
          freshOsmd.EngravingRules.AutoGenerateMultipleRestMeasuresFromRestMeasures = wantMultiRest;
          freshOsmd.EngravingRules.RenderMultipleRestMeasures = wantMultiRest;
          osmd = freshOsmd;
          osmdRef.current = freshOsmd;
          renderedOk = await loadAndRender(freshOsmd, repairedXml);
        }
        if (!renderedOk) return;
        osmdNeedsDeferredRenderRef.current = false;
        setScoreRenderVersion((v) => v + 1);
        if (preservePlayback && scoreScrollRef.current) {
          const tScroll = pendingScrollRestoreRef.current ?? { top: savedScrollTop, left: savedScrollLeft };
          scoreScrollRef.current.scrollTop = tScroll.top;
          scoreScrollRef.current.scrollLeft = tScroll.left;
        }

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

        let { steps, maxBeats, maxMeasure } = extractStepsFromOsmd(osmd);
        if (steps.length === 0 && xmlText.includes('<note')) {
          const fallbackParsed = parseMusicXmlForPlayback(xmlText, instrument);
          steps = fallbackParsed.steps;
          maxBeats = fallbackParsed.maxBeats;
          maxMeasure = Math.max(maxMeasure, fallbackParsed.maxMeasure);
        }
        stepsRef.current = steps;
        stepPosCacheRef.current.clear();
        totalBeatsRef.current = maxBeats;
        setTotalBeats(maxBeats);
        setStepCount(steps.length);
        setTotalMeasures(maxMeasure);

        if (preservePlayback && steps.length > 0) {
          const anchor = pendingEditorAnchorRef.current;
          pendingEditorAnchorRef.current = null;
          let restoredIdx = Math.max(0, Math.min(steps.length - 1, stepIndexRef.current));
          if (anchor) {
            const matchingIndices: number[] = [];
            for (let si = 0; si < steps.length; si++) {
              if (steps[si].measureNumber === anchor.measure) matchingIndices.push(si);
            }
            if (matchingIndices.length > 0) {
              if (typeof anchor.beatOffset === 'number' && Number.isFinite(anchor.beatOffset)) {
                const baseBeat = steps[matchingIndices[0]].beat;
                let bestIdx = matchingIndices[0];
                let bestDiff = Infinity;
                for (const si of matchingIndices) {
                  const relBeat = steps[si].beat - baseBeat;
                  const diff = Math.abs(relBeat - anchor.beatOffset);
                  if (diff < bestDiff) {
                    bestDiff = diff;
                    bestIdx = si;
                  }
                }
                restoredIdx = bestIdx;
              } else {
                restoredIdx = matchingIndices[matchingIndices.length - 1];
              }
            } else {
              const firstAfter = steps.findIndex((s) => s.measureNumber >= anchor.measure);
              restoredIdx =
                firstAfter >= 0
                  ? firstAfter
                  : Math.max(0, Math.min(steps.length - 1, anchor.stepIdx));
            }
          }
          stepIndexRef.current = restoredIdx;
          setCurrentStepIdx(restoredIdx);
          setCurrentBeat(steps[restoredIdx]?.beat ?? 0);
          setCurrentMeasure(steps[restoredIdx]?.measureNumber ?? 1);
          moveOsmdCursorToStep(restoredIdx, false);
        } else {
          pendingEditorAnchorRef.current = null;
          stepIndexRef.current = 0;
          cursorStepRef.current = 0;
          setCurrentStepIdx(0);
          setCurrentBeat(steps[0]?.beat ?? 0);
          setCurrentMeasure(steps[0]?.measureNumber ?? 1);
          moveOsmdCursorToStep(0, false);
        }

        const targetScroll =
          pendingScrollRestoreRef.current ??
          (preservePlayback ? { top: savedScrollTop, left: savedScrollLeft } : { top: 0, left: 0 });
        pendingScrollRestoreRef.current = null;
        if (scoreScrollRef.current) {
          scoreScrollRef.current.scrollTop = targetScroll.top;
          scoreScrollRef.current.scrollLeft = targetScroll.left;
        }
        window.requestAnimationFrame(() => {
          if (scoreScrollRef.current) {
            scoreScrollRef.current.scrollTop = targetScroll.top;
            scoreScrollRef.current.scrollLeft = targetScroll.left;
          }
          if (containerRef.current) {
            containerRef.current.style.minHeight = '';
            containerRef.current.style.minWidth = '';
          }
          window.requestAnimationFrame(() => {
            if (scoreScrollRef.current) {
              scoreScrollRef.current.scrollTop = targetScroll.top;
              scoreScrollRef.current.scrollLeft = targetScroll.left;
            }
          });
        });
      } catch (err) {
        if (containerRef.current) {
          containerRef.current.style.minHeight = '';
          containerRef.current.style.minWidth = '';
        }
        if (!cancelled && seq === renderSeqRef.current) {
          setError(
            err instanceof Error
              ? `Notenvorschau konnte nicht gerendert werden: ${err.message}`
              : 'Notenvorschau konnte nicht gerendert werden.'
          );
        }
      } finally {
        if (!cancelled && seq === renderSeqRef.current) setLoading(false);
      }
    };

    renderOsmdNowRef.current = () => renderScore(isSameProjectEdit);
    if (displayModeRef.current === 'scan' && (!osmdRef.current || !containerRef.current?.clientWidth)) {
      renderOsmdNowRef.current = () => renderScore(false);
      void loadTimelineOnly(isSameProjectEdit && editedXml !== null ? editedXml : undefined);
      return () => {
        cancelled = true;
      };
    }

    if (!containerRef.current) return;
    if (!isSameProjectEdit || !osmdRef.current) {
      setLoading(true);
    }
    setError(null);
    void renderScore(isSameProjectEdit);
    return () => {
      cancelled = true;
    };
  }, [musicXmlUrl, cacheKey, editedXml, projectId, editorActive, editorLinearMode]);

  // Seamless switch between MusicXML (score/split) and Vorlage (scan) WITHOUT stopping playback!
  useEffect(() => {
    const osmd = osmdRef.current;
    if (displayMode === 'scan') {
      if (osmd) {
        osmd.FollowCursor = false;
      }
      return;
    }
    if (!musicXmlUrl) return;
    if ((osmdNeedsDeferredRenderRef.current || !osmdRef.current) && renderOsmdNowRef.current) {
      window.requestAnimationFrame(() => {
        void renderOsmdNowRef.current?.();
      });
      return;
    }
    if (osmd) {
      osmd.FollowCursor = !editorActiveRef.current;
      moveOsmdCursorToStep(stepIndexRef.current, !editorActiveRef.current);
    }
  }, [displayMode, musicXmlUrl, moveOsmdCursorToStep]);

  useEffect(() => {
    if (osmdRef.current && musicXmlUrl && displayMode !== 'scan' && !loading && !error) {
      try {
        const curIdx = stepIndexRef.current;
        const wasPlaying = playingRef.current;
        if (wasPlaying) stopPlayback(false);
        osmdRef.current.zoom = zoom;
        osmdRef.current.render();
        setScoreRenderVersion((v) => v + 1);
        moveOsmdCursorToStep(curIdx, !editorActiveRef.current);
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
      setScoreRenderVersion((v) => v + 1);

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
      setScoreRenderVersion((v) => v + 1);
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

  /** Immediately jumps the editor visual cursor & measure indicator to the exact beat being written (without scrolling). */
  const seekEditorCursorToMeasureBeat = useCallback(
    (measureNumber: number, beatOffset?: number) => {
      editorTargetMeasureRef.current = measureNumber;
      setEditorTargetMeasure(measureNumber);
      const steps = stepsRef.current;
      if (steps.length === 0) return;
      const matching: number[] = [];
      for (let i = 0; i < steps.length; i++) {
        if (steps[i].measureNumber === measureNumber) matching.push(i);
      }
      if (matching.length === 0) return;
      let targetIdx = matching[0];
      if (typeof beatOffset === 'number' && Number.isFinite(beatOffset)) {
        const baseBeat = steps[matching[0]].beat;
        let bestDiff = Infinity;
        for (const si of matching) {
          const d = Math.abs(steps[si].beat - baseBeat - beatOffset);
          if (d < bestDiff) {
            bestDiff = d;
            targetIdx = si;
          }
        }
      }
      stepIndexRef.current = targetIdx;
      setCurrentStepIdx(targetIdx);
      setCurrentBeat(steps[targetIdx].beat);
      setCurrentMeasure(measureNumber);
      moveOsmdCursorToStep(targetIdx, false);
    },
    [moveOsmdCursorToStep]
  );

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

    const xmlSource = editedXml ?? rawXmlRef.current;
    const hasXmlSource = Boolean(musicXmlUrlRef.current || xmlSource);
    if (stepsRef.current.length === 0 && xmlSource) {
      const parsedNow = parseMusicXmlForPlayback(xmlSource, instrument);
      if (parsedNow.steps.length > 0) {
        stepsRef.current = parsedNow.steps;
        totalBeatsRef.current = parsedNow.maxBeats;
        setTotalBeats(parsedNow.maxBeats);
        setStepCount(parsedNow.steps.length);
        setTotalMeasures(parsedNow.maxMeasure);
      }
    }

    if (!hasXmlSource) {
      if (originalPages.length > 0) {
        setNoXmlHint(true);
      }
      return;
    }
    if (stepsRef.current.length === 0) {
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
    editedXml,
    instrument,
    isPaused,
    isPlaying,
    moveOsmdCursorToStep,
    musicXmlUrl,
    originalPages.length,
    playMetronomeClick,
    scheduleNextStep,
    stopMetronomeOnly,
  ]);

  const goNextScanPage = useCallback(() => {
    if (halfPageMode && !halfPageSplit && scanPageIdx < originalPages.length - 1) {
      setHalfPageSplit(true);
      return;
    }
    if (scanPageIdx < originalPages.length - 1) {
      setScanPageIdx((i) => Math.min(originalPages.length - 1, i + 1));
      setHalfPageSplit(false);
      return;
    }
    if (setlistNav && setlistNav.index < setlistNav.total - 1) {
      setlistNav.onNext();
    }
  }, [halfPageMode, halfPageSplit, originalPages.length, scanPageIdx, setlistNav]);

  const goPrevScanPage = useCallback(() => {
    if (halfPageMode && halfPageSplit) {
      setHalfPageSplit(false);
      return;
    }
    if (scanPageIdx > 0) {
      setScanPageIdx((i) => Math.max(0, i - 1));
      setHalfPageSplit(halfPageMode);
      return;
    }
    if (setlistNav && setlistNav.index > 0) {
      setlistNav.onPrev(true);
    }
  }, [halfPageMode, halfPageSplit, scanPageIdx, setlistNav]);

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
        if (displayMode === 'scan') {
          goNextScanPage();
        } else if (scoreScrollRef.current) {
          const el = scoreScrollRef.current;
          const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
          if (atBottom && setlistNav && setlistNav.index < setlistNav.total - 1) {
            setlistNav.onNext();
          } else {
            el.scrollBy({ top: Math.round(el.clientHeight * 0.78), behavior: 'smooth' });
          }
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        if (displayMode === 'scan') {
          goPrevScanPage();
        } else if (scoreScrollRef.current) {
          const el = scoreScrollRef.current;
          const atTop = el.scrollTop <= 4;
          if (atTop && setlistNav && setlistNav.index > 0) {
            setlistNav.onPrev(true);
          } else {
            el.scrollBy({ top: -Math.round(el.clientHeight * 0.78), behavior: 'smooth' });
          }
        }
      } else if (e.key === ' ' && musicXmlUrl) {
        e.preventDefault();
        void handlePlayPause();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [displayMode, goNextScanPage, goPrevScanPage, handlePlayPause, musicXmlUrl, setlistNav]);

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
      } else if (editorActive && ev.type === 'noteon' && (midiStepInput || midiLiveRecord)) {
        if (midiLiveRecord) {
          midiRecNotesRef.current.push({ midi: ev.data1, startMs: performance.now() - midiRecStartMsRef.current });
        } else {
          midiChordBufRef.current.push(ev.data1);
          if (midiChordTimerRef.current !== null) window.clearTimeout(midiChordTimerRef.current);
          midiChordTimerRef.current = window.setTimeout(() => {
            const notes = Array.from(new Set(midiChordBufRef.current)).sort((a, b) => a - b);
            midiChordBufRef.current = [];
            midiChordTimerRef.current = null;
            const cur = editedXml ?? rawXmlRef.current;
            if (!cur || notes.length === 0) return;
            const pMap: Array<{ step: string; alter: EditorAccidental }> = [
              { step: 'C', alter: 0 }, { step: 'C', alter: 1 }, { step: 'D', alter: 0 }, { step: 'D', alter: 1 },
              { step: 'E', alter: 0 }, { step: 'F', alter: 0 }, { step: 'F', alter: 1 }, { step: 'G', alter: 0 },
              { step: 'G', alter: 1 }, { step: 'A', alter: 0 }, { step: 'A', alter: 1 }, { step: 'B', alter: 0 },
            ];
            let next = cur;
            notes.forEach((mVal, i) => {
              const p = pMap[((mVal % 12) + 12) % 12];
              next = insertNoteSmart(next, editorTargetMeasureRef.current, {
                staff: editorTargetStaff,
                step: p.step,
                octave: Math.floor(mVal / 12) - 1,
                alter: p.alter === 0 ? null : p.alter,
                durationType: editorDur,
                dots: editorDots,
                isRest: false,
                isTriplet: editorTripletMode,
                placementKind: i === 0 ? 'single' : 'chord',
                voiceLayer: editorVoiceLayer,
              });
            });
            if (next !== cur) applyXmlEdit(next, { measureNumber: editorTargetMeasureRef.current });
          }, 45);
        }
      } else if (editorActive && ev.type === 'noteoff' && midiLiveRecord) {
        const nowRel = performance.now() - midiRecStartMsRef.current;
        for (let i = midiRecNotesRef.current.length - 1; i >= 0; i--) {
          if (midiRecNotesRef.current[i].midi === ev.data1 && midiRecNotesRef.current[i].endMs === undefined) {
            midiRecNotesRef.current[i].endMs = nowRel;
            break;
          }
        }
      }
    });
  }, [
    displayMode,
    editedXml,
    editorActive,
    editorDots,
    editorDur,
    editorTargetStaff,
    editorTripletMode,
    editorVoiceLayer,
    goNextScanPage,
    goPrevScanPage,
    handlePlayPause,
    midiBindings,
    midiLiveRecord,
    midiStepInput,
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
    if (projectId) scoreLibraryStore.saveLayers(projectId, next);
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
      scoreLibraryStore.saveAnnotations(projectId, nextStrokes);
      scoreLibraryStore.saveStamps(projectId, nextStamps);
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
      if (projectId) scoreLibraryStore.saveStamps(projectId, next);
      return next;
    });
  };

  const updateSelectedStroke = (patch: Partial<AnnotationStroke>) => {
    if (!selectedAnn || selectedAnn.kind !== 'stroke') return;
    setAnnotations((prev) => {
      const next = prev.map((st) => (st.id === selectedAnn.id ? { ...st, ...patch } : st));
      if (projectId) scoreLibraryStore.saveAnnotations(projectId, next);
      return next;
    });
  };

  const deleteSelectedAnnotation = () => {
    if (!selectedAnn) return;
    if (selectedAnn.kind === 'stamp') {
      setStamps((prev) => {
        const next = prev.filter((s) => s.id !== selectedAnn.id);
        if (projectId) scoreLibraryStore.saveStamps(projectId, next);
        return next;
      });
    } else {
      setAnnotations((prev) => {
        const next = prev.filter((st) => st.id !== selectedAnn.id);
        if (projectId) scoreLibraryStore.saveAnnotations(projectId, next);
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
        scoreLibraryStore.saveAnnotations(projectId, next);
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
        scoreLibraryStore.saveStamps(projectId, next);
      }
      return next;
    });
    if (scope === 'scan') {
      setJumpLinks((prev) => {
        const next = prev.filter(
          (lnk) => lnk.fromPage !== scanPageIdx || Math.hypot(lnk.x - px, lnk.y - py) >= 34
        );
        if (next.length !== prev.length && projectId) {
          scoreLibraryStore.saveJumpLinks(projectId, next);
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
        if (projectId) scoreLibraryStore.saveStamps(projectId, next);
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
        if (projectId) scoreLibraryStore.saveJumpLinks(projectId, next);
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
      scoreLibraryStore.saveStamps(projectId, stamps);
      scoreLibraryStore.saveAnnotations(projectId, annotations);
      return;
    }
    if (activeStroke) {
      const finalized = activeStroke;
      setActiveStroke(null);
      if (finalized.points.length >= 1) {
        undoStackRef.current.push({ kind: 'stroke', id: finalized.id });
        setAnnotations((prev) => {
          const next = [...prev, finalized];
          if (projectId) scoreLibraryStore.saveAnnotations(projectId, next);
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
      setScanZoom(val === 'auto' ? 1.0 : Math.max(0.6, Math.min(4.0, parseFloat(val))));
      return;
    }
    if (val === 'auto') {
      setZoomMode('auto');
      const w = stageRef.current?.clientWidth || window.innerWidth;
      setZoom(computeSmartZoom(w));
    } else {
      setZoomMode('manual');
      setZoom(Math.max(0.4, Math.min(5.0, parseFloat(val))));
    }
  };

  const nudgeZoom = (delta: number) => {
    if (displayMode === 'scan') {
      setScanZoom((z) => Math.max(0.6, Math.min(4.0, +(z + delta).toFixed(2))));
      return;
    }
    setZoomMode('manual');
    setZoom((z) => {
      const step =
        z >= 3.0 || (delta > 0 && z >= 2.8)
          ? Math.sign(delta) * 0.4
          : z >= 1.4 || (delta > 0 && z >= 1.35)
            ? Math.sign(delta) * 0.25
            : delta;
      return Math.max(0.4, Math.min(5.0, +(z + step).toFixed(2)));
    });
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
      pitchCompareSet.some((m) =>
        practiceExactOctave
          ? m === played
          : ((m % 12) + 12) % 12 === ((played % 12) + 12) % 12
      )
    );
  const micMatchesPlayback =
    !!micReading &&
    pitchCompareSet.some((m) =>
      practiceExactOctave
        ? m === micReading.midi
        : ((m % 12) + 12) % 12 === ((micReading.midi % 12) + 12) % 12
    );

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
    const allSteps = stepsRef.current;
    const targetM = activeScanMeasureBox.measure;
    let frac = 0.08;
    if (allSteps.length > 0 && currentStepIdx >= 0 && currentStepIdx < allSteps.length) {
      // Find ONLY the contiguous run containing `currentStepIdx` (handles repeats & uneven rhythms!)
      let runStart = currentStepIdx;
      while (runStart > 0 && allSteps[runStart - 1].measureNumber === targetM) runStart--;
      let runEnd = currentStepIdx;
      while (runEnd + 1 < allSteps.length && allSteps[runEnd + 1].measureNumber === targetM) runEnd++;
      if (allSteps[runStart].measureNumber === targetM) {
        const startBeat = allSteps[runStart].beat;
        const endBeat =
          runEnd + 1 < allSteps.length && allSteps[runEnd + 1].beat > startBeat
            ? allSteps[runEnd + 1].beat
            : startBeat + Math.max(0.5, beatsPerMeasureRef.current - (allSteps[runEnd].beat - startBeat));
        const span = Math.max(0.25, endBeat - startBeat);
        frac = (currentBeat - startBeat) / span;
      }
    }
    const clampedFrac = Math.max(0.02, Math.min(0.98, frac));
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

  // Record persistent note pitch bars above played/sung notes in MusicXML view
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

  // Score Editor XML mutation & undo/redo/save
  const capturePendingScroll = useCallback(() => {
    if (scoreScrollRef.current) {
      pendingScrollRestoreRef.current = {
        top: scoreScrollRef.current.scrollTop,
        left: scoreScrollRef.current.scrollLeft,
      };
    }
  }, []);

  const captureEditorAnchor = useCallback((cursorTarget?: EditorCursorTarget) => {
    if (cursorTarget) {
      pendingEditorAnchorRef.current = {
        measure: cursorTarget.measureNumber,
        beatOffset: cursorTarget.beatOffset,
        stepIdx: stepIndexRef.current,
      };
      return;
    }
    pendingEditorAnchorRef.current = {
      measure: editorTargetMeasureRef.current || currentMeasure || 1,
      stepIdx: stepIndexRef.current,
    };
  }, [currentMeasure]);

  const applyXmlEdit = useCallback(
    (nextXml: string, cursorTarget?: EditorCursorTarget) => {
      capturePendingScroll();
      captureEditorAnchor(cursorTarget);
      const current = editedXml ?? rawXmlRef.current;
      if (current && current !== nextXml) {
        setEditorUndoStack((prev) => [...prev.slice(-59), current]);
        setEditorRedoStack([]);
      }
      rawXmlRef.current = nextXml;
      setEditedXml(nextXml);
      setEditorDirty(true);
      onDirtyChange?.(true);
    },
    [capturePendingScroll, captureEditorAnchor, editedXml, onDirtyChange]
  );

  const applyXmlBatch = useCallback(
    (stepXmls: string[], cursorTarget?: EditorCursorTarget) => {
      if (stepXmls.length === 0) return;
      capturePendingScroll();
      captureEditorAnchor(cursorTarget);
      const current = editedXml ?? rawXmlRef.current;
      const undoEntries: string[] = [];
      if (current && current !== stepXmls[0]) {
        undoEntries.push(current);
      }
      for (let i = 0; i < stepXmls.length - 1; i++) {
        if (stepXmls[i] !== stepXmls[i + 1]) {
          undoEntries.push(stepXmls[i]);
        }
      }
      if (undoEntries.length > 0) {
        setEditorUndoStack((prev) => [...prev, ...undoEntries].slice(-60));
        setEditorRedoStack([]);
      }
      const finalXml = stepXmls[stepXmls.length - 1];
      rawXmlRef.current = finalXml;
      setEditedXml(finalXml);
      setEditorDirty(true);
      onDirtyChange?.(true);
    },
    [capturePendingScroll, captureEditorAnchor, editedXml, onDirtyChange]
  );

  const handleUndoEditor = () => {
    // Unified Undo: if handwriting ink strokes are pending, undo the last stroke first
    if (pendingUndoHandlerRef.current?.()) return;
    capturePendingScroll();
    captureEditorAnchor();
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
    capturePendingScroll();
    captureEditorAnchor();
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

  const scoreHairpins = useMemo(() => {
    const activeXml = editedXml ?? rawXmlRef.current ?? '';
    return activeXml ? listScoreHairpins(activeXml) : [];
  }, [editedXml, scoreRenderVersion]);

  const scoreDynamics = useMemo(() => {
    const activeXml = editedXml ?? rawXmlRef.current ?? '';
    return activeXml ? listScoreDynamics(activeXml) : [];
  }, [editedXml, scoreRenderVersion]);

  const scoreHarmonies = useMemo(() => {
    const activeXml = editedXml ?? rawXmlRef.current ?? '';
    return activeXml ? getAllScoreHarmonies(activeXml) : [];
  }, [editedXml, scoreRenderVersion]);

  const scoreHeader = useMemo(() => {
    const activeXml = editedXml ?? rawXmlRef.current ?? '';
    return extractScoreHeaderMetadata(activeXml, {
      title: projectName || title,
      composer: projectComposer,
      subtitle: projectSubtitle,
      bpm,
    });
  }, [editedXml, scoreRenderVersion, projectName, title, projectComposer, projectSubtitle, bpm]);

  const handleSaveEditor = async () => {
    if (!onSaveMusicXml || !rawXmlRef.current) return;
    setEditorSaving(true);
    try {
      const xmlWithHeader = applyClassicalHeaderToXml(rawXmlRef.current, {
        title: scoreHeader.title || projectName || title,
        subtitle: scoreHeader.subtitle,
        composer: scoreHeader.composer,
        tempoText: scoreHeader.tempoText || classicalTempoLabel(scoreHeader.tempoBpm ?? bpm),
        tempoBpm: scoreHeader.tempoBpm ?? bpm,
      });
      rawXmlRef.current = xmlWithHeader;
      setEditedXml(xmlWithHeader);
      await onSaveMusicXml(xmlWithHeader);
      setEditorDirty(false);
      onDirtyChange?.(false);
      setEditorUndoStack([]);
      setEditorRedoStack([]);
    } finally {
      setEditorSaving(false);
    }
  };

  const handleRequestZoomFocus = useCallback(
    (targetZoom: number | null, centerPoint?: { x: number; y: number }) => {
      if (targetZoom === null) {
        const restore = writingFocusPrevZoomRef.current;
        writingFocusPrevZoomRef.current = null;
        setWritingFocusActive(false);
        if (restore !== null) {
          setZoomMode('manual');
          setZoom(restore);
        }
        return;
      }
      const prevZoom = zoomRef.current;
      if (writingFocusPrevZoomRef.current === null) {
        writingFocusPrevZoomRef.current = prevZoom;
      }
      const nextZoom = Math.max(prevZoom, targetZoom);
      const ratio = prevZoom > 0 ? nextZoom / prevZoom : 1;
      setWritingFocusActive(true);
      setZoomMode('manual');
      setZoom(nextZoom);
      if (centerPoint && scoreScrollRef.current) {
        const sc = scoreScrollRef.current;
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            sc.scrollLeft = Math.max(0, centerPoint.x * ratio - sc.clientWidth / 2);
            sc.scrollTop = Math.max(0, centerPoint.y * ratio - sc.clientHeight / 2);
          });
        });
      }
    },
    []
  );

  const handleKeyboardRollKeyPress = useCallback(
    (midi: number) => {
      playPreviewMidiKey(midi);
      if (!editorActive || displayMode !== 'score' || !keyboardStepInput) return;
      const cur = editedXml ?? rawXmlRef.current;
      if (!cur) return;
      const pitchMap: Array<{ step: string; alter: EditorAccidental }> = [
        { step: 'C', alter: 0 },
        { step: 'C', alter: 1 },
        { step: 'D', alter: 0 },
        { step: 'D', alter: 1 },
        { step: 'E', alter: 0 },
        { step: 'F', alter: 0 },
        { step: 'F', alter: 1 },
        { step: 'G', alter: 0 },
        { step: 'G', alter: 1 },
        { step: 'A', alter: 0 },
        { step: 'A', alter: 1 },
        { step: 'B', alter: 0 },
      ];
      const semi = ((midi % 12) + 12) % 12;
      const octave = Math.floor(midi / 12) - 1;
      const p = pitchMap[semi];
      const nextXml = insertNoteSmart(cur, editorTargetMeasureRef.current, {
        staff: editorTargetStaff,
        step: p.step,
        octave,
        alter: p.alter === 0 ? null : p.alter,
        durationType: editorDur,
        dots: editorDots,
        isRest: false,
        isTriplet: editorTripletMode,
        placementKind: 'single',
        voiceLayer: editorVoiceLayer,
      });
      if (nextXml !== cur) {
        applyXmlEdit(nextXml, { measureNumber: editorTargetMeasureRef.current });
      }
    },
    [
      displayMode,
      editedXml,
      editorActive,
      editorDots,
      editorDur,
      editorTargetStaff,
      editorTripletMode,
      keyboardStepInput,
      playPreviewMidiKey,
    ]
  );

  const handleCloseEditor = () => {
    if (editorDirty && !window.confirm('Ungespeicherte Noten-Änderungen verwerfen?')) {
      return;
    }
    setEditorDrawingActive(false);
    setKeyboardStepInput(false);
    if (writingFocusActive) {
      const restore = writingFocusPrevZoomRef.current;
      writingFocusPrevZoomRef.current = null;
      setWritingFocusActive(false);
      if (restore !== null) {
        setZoomMode('manual');
        setZoom(restore);
      }
    }
    if (editorDirty) {
      setEditedXml(null);
      setEditorDirty(false);
      onDirtyChange?.(false);
      setEditorUndoStack([]);
      setEditorRedoStack([]);
    }
    setSelectedNoteTargets([]);
    setEditorActive(false);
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
      scoreLibraryStore.saveAnnotations(projectId, nextStrokes);
      scoreLibraryStore.saveStamps(projectId, nextStamps);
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
                onClick={() => setlistNav.onPrev(false)}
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
                  title="Bewertungsbalken löschen"
                >
                  <RotateCcw size={11} /> Verlauf
                </button>
              )}
            </div>
          )}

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
              if (originalPages.length > 1 || (setlistNav && setlistNav.index > 0)) {
                goPrevScanPage();
              } else {
                setChromeHidden((v) => !v);
              }
              return;
            }
            if (rx >= 0.75) {
              if (originalPages.length > 1 || (setlistNav && setlistNav.index < setlistNav.total - 1)) {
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

        {musicXmlUrl && (
          <div
            ref={scoreScrollRef}
            className={`score-canvas-wrap noble-paper ${displayMode === 'scan' ? 'is-hidden-stage' : ''}`}
          >
            {(loading || isProjectLoading) && (
              <div className="score-overlay">
                <Loader2 size={28} className="spin" />
                <span>{isProjectLoading ? 'Projekt wird geladen…' : 'Notensatz wird gestochen…'}</span>
              </div>
            )}
            {error && (
              <div className="alert-error" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, justifyContent: 'space-between' }}>
                <span>{error}</span>
                {rawXmlRef.current && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => {
                      const src = rawXmlRef.current;
                      if (!src) return;
                      const repaired = repairBrokenMusicXml(src);
                      rawXmlRef.current = repaired;
                      setError(null);
                      try {
                        osmdRef.current?.clear();
                      } catch {
                        // ignore
                      }
                      osmdRef.current = null;
                      setEditedXml(repaired);
                      if (onSaveMusicXml) {
                        void onSaveMusicXml(repaired);
                      }
                    }}
                  >
                    Notensatz reparieren &amp; neu laden
                  </button>
                )}
              </div>
            )}
            <div
              className="score-surface-box"
              style={
                liveScoreScale !== 1
                  ? { transform: `scale(${liveScoreScale})`, transformOrigin: 'top center' }
                  : undefined
              }
            >
              {scoreHeader.title && (
                <header className="classical-score-header" aria-label="Partiturkopf">
                  <h1 className="classical-score-title">{scoreHeader.title}</h1>
                  {scoreHeader.subtitle && (
                    <p className="classical-score-subtitle">{scoreHeader.subtitle}</p>
                  )}
                  <div className="classical-score-meta-row">
                    <span className="classical-score-tempo">
                      <strong>{scoreHeader.tempoText || classicalTempoLabel(bpm)}</strong>{' '}
                      <span className="classical-score-metronome">
                        (
                        <svg
                          className="classical-score-quarter-svg"
                          viewBox="0 0 12 20"
                          width="9"
                          height="15"
                          aria-hidden="true"
                        >
                          <ellipse
                            cx="4.5"
                            cy="15.5"
                            rx="3.7"
                            ry="2.6"
                            transform="rotate(-22 4.5 15.5)"
                            fill="currentColor"
                          />
                          <rect x="7.1" y="2" width="1.25" height="13.2" fill="currentColor" />
                        </svg>
                        {' = '}
                        {bpm})
                      </span>
                    </span>
                    {scoreHeader.composer ? (
                      <span className="classical-score-composer">{scoreHeader.composer}</span>
                    ) : (
                      <span aria-hidden="true" />
                    )}
                  </div>
                </header>
              )}
              {scoreHarmonies.length > 0 && (
                <div
                  className="row gap-2 wrap"
                  style={{
                    padding: '6px 14px',
                    justifyContent: 'center',
                    borderBottom: '1px solid rgba(148,163,184,0.2)',
                  }}
                >
                  <button
                    type="button"
                    className={`btn btn-xs ${showGuitarDiagrams ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => setShowGuitarDiagrams((v) => !v)}
                  >
                    Gitarren-Griffe ({scoreHarmonies.length})
                  </button>
                  {showGuitarDiagrams && (
                    <label className="row gap-1 tiny">
                      <span>Capo</span>
                      <select
                        className="compact-tool-select"
                        value={guitarCapo}
                        onChange={(e) => setGuitarCapo(parseInt(e.target.value, 10) || 0)}
                      >
                        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((c) => (
                          <option key={c} value={c}>
                            {c === 0 ? 'Off' : `Bund ${c}`}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {showGuitarDiagrams && (
                    <div
                      className="row gap-2"
                      style={{
                        width: '100%',
                        overflowX: 'auto',
                        justifyContent: 'center',
                        color: '#0f172a',
                        paddingTop: 4,
                      }}
                    >
                      {scoreHarmonies.map((ch) => (
                        <span
                          key={`${ch}-${guitarCapo}`}
                          style={{
                            display: 'inline-flex',
                            padding: 3,
                            borderRadius: 6,
                            background: 'rgba(241,245,249,0.9)',
                          }}
                          dangerouslySetInnerHTML={{
                            __html: renderChordDiagramSvg(ch, guitarCapo),
                          }}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
              {editorActive && displayMode === 'score' && (
                <div
                  className="row gap-2"
                  style={{
                    position: 'sticky',
                    left: 0,
                    zIndex: 30,
                    padding: '4px 10px',
                    width: 'fit-content',
                    borderRadius: '0 0 10px 0',
                    background: 'rgba(255,255,255,0.92)',
                    borderBottom: '1px solid rgba(148,163,184,0.28)',
                    borderRight: '1px solid rgba(148,163,184,0.28)',
                  }}
                >
                  <button
                    type="button"
                    className={`btn btn-xs ${editorLinearMode ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => setEditorLinearMode((v) => !v)}
                    title="Zwischen einzeiliger Band-Ansicht und Seiten-Layout umschalten"
                  >
                    {editorLinearMode ? 'Einzeilig (Band)' : 'Seitenansicht'}
                  </button>
                  {editorLinearMode && (
                    <span className="tiny muted" style={{ userSelect: 'none' }}>
                      Doppeltipp + Ziehen ↔
                    </span>
                  )}
                </div>
              )}
              <div className="score-notation-stage" style={editorActive && editorLinearMode ? { position: 'relative' } : undefined}>
              <div
                ref={containerRef}
                className="osmd-container clickable-score"
                onClick={(e) => {
                  if (!editorActive) handleScoreClick(e);
                }}
                title={
                  editorActive
                    ? undefined
                    : 'Auf eine beliebige Note / Takt tippen, um den Abspielbalken dorthin zu setzen'
                }
              />
              {editorActive && displayMode === 'score' && (editedXml ?? rawXmlRef.current) && (
                <ScoreEditorCanvasOverlay
                  lang={lang}
                  containerRef={containerRef}
                  osmdRef={osmdRef}
                  xml={(editedXml ?? rawXmlRef.current) as string}
                  renderVersion={scoreRenderVersion}
                  zoom={zoom}
                  liveScale={liveScoreScale}
                  mode={editorMode}
                  duration={editorDur}
                  dots={editorDots}
                  isRest={editorIsRest}
                  tripletMode={editorTripletMode}
                  accidental={editorAccidental}
                  chordMode={editorChordMode}
                  selectedTargets={selectedNoteTargets}
                  onSelectedTargetsChange={setSelectedNoteTargets}
                  onActiveMeasureChange={(m) => {
                    editorTargetMeasureRef.current = m;
                    setEditorTargetMeasure(m);
                  }}
                  onApplyXml={applyXmlEdit}
                  onApplyXmlBatch={applyXmlBatch}
                  onUndo={handleUndoEditor}
                  onRedo={handleRedoEditor}
                  canUndo={editorUndoStack.length > 0}
                  pendingUndoHandlerRef={pendingUndoHandlerRef}
                  linearMode={editorActive && editorLinearMode}
                  hairpins={scoreHairpins}
                  dynamics={scoreDynamics}
                  onUpdateHairpin={(startMeasure, type, patch) => {
                    const cur = editedXml ?? rawXmlRef.current;
                    if (cur) applyXmlEdit(updateScoreHairpin(cur, startMeasure, type, patch));
                  }}
                  onDeleteHairpin={(startMeasure, type) => {
                    const cur = editedXml ?? rawXmlRef.current;
                    if (cur) applyXmlEdit(deleteScoreHairpin(cur, startMeasure, type));
                  }}
                  onMoveDynamic={(fromM, val, toM, dirIdx, staff, placement) => {
                    const cur = editedXml ?? rawXmlRef.current;
                    if (cur) applyXmlEdit(moveScoreDynamic(cur, fromM, val, toM, staff, dirIdx, placement));
                  }}
                  onDeleteDynamic={(mNum, val, dirIdx) => {
                    const cur = editedXml ?? rawXmlRef.current;
                    if (cur) applyXmlEdit(deleteScoreDynamic(cur, mNum, val, dirIdx));
                  }}
                  scrollContainerRef={scoreScrollRef}
                  onAccidentalConsumed={() => {
                    if (!editorAccidentalPinned) setEditorAccidental(null);
                  }}
                  onSelectNoteSeek={(measureNum, _noteIdx) => {
                    seekEditorCursorToMeasureBeat(measureNum);
                  }}
                  onSeekMeasureBeat={seekEditorCursorToMeasureBeat}
                  onBatchGroupSubdivision={(targets, dur, asTriplet) => {
                    const cur = editedXml ?? rawXmlRef.current;
                    if (cur) applyXmlEdit(groupNotesIntoSubdivision(cur, targets, dur, asTriplet));
                  }}
                  onApplyHairpin={(htype, sm, em) => {
                    const cur = editedXml ?? rawXmlRef.current;
                    if (cur) {
                      const span = Math.max(1, em - sm + 1);
                      applyXmlEdit(insertMultiMeasureHairpin(cur, sm, span, htype));
                    }
                  }}
                  onPreviewMidi={playPreviewMidiKey}
                  onDrawingActiveChange={setEditorDrawingActive}
                  onRequestZoomFocus={handleRequestZoomFocus}
                  writingFocusActive={writingFocusActive}
                />
              )}
              {pitchEvalHistory.length > 0 && (
                <div className="pitch-trace-overlay-layer" aria-hidden="true">
                  {pitchEvalHistory.map((ev) => (
                    <div
                      key={ev.stepIndex}
                      className={`pitch-trace-timeline-bar is-${ev.status}`}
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
                              className="btn-icon"
                              onClick={() => seekToMeasure(Math.max(1, currentMeasure - 1))}
                              disabled={stepCount === 0 || currentMeasure <= 1}
                              title={t(lang, 'playback.prevMeasure')}
                              aria-label={t(lang, 'playback.prevMeasure')}
                            >
                              <SkipBack size={15} />
                            </button>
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
                              onClick={() => seekToMeasure(Math.min(Math.max(1, totalMeasures), currentMeasure + 1))}
                              disabled={stepCount === 0 || (totalMeasures > 0 && currentMeasure >= totalMeasures)}
                              title={t(lang, 'playback.nextMeasure')}
                              aria-label={t(lang, 'playback.nextMeasure')}
                            >
                              <SkipForward size={15} />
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

                  <div className="row gap-1 wrap">
                    <button
                      type="button"
                      className={`ab-btn ${practiceExactOctave ? 'set' : ''}`}
                      onClick={() => setPracticeExactOctave((v) => !v)}
                      title={practiceExactOctave ? t(lang, 'practice.octaveExact') : t(lang, 'practice.octaveAny')}
                    >
                      {practiceExactOctave ? t(lang, 'practice.octaveExact') : t(lang, 'practice.octaveAny')}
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

      {/* Compact Dockable Flyout-Based Notation Editor Rail */}
      {editorActive && displayMode === 'score' && musicXmlUrl && (
        <NotationEditorBar
          lang={lang}
          chromeHidden={chromeHidden}
          dimmed={editorDrawingActive}
          mode={editorMode}
          onModeChange={setEditorMode}
          duration={editorDur}
          onDurationChange={setEditorDur}
          dots={editorDots}
          onDotsChange={setEditorDots}
          isRest={editorIsRest}
          onIsRestChange={setEditorIsRest}
          tripletMode={editorTripletMode}
          onTripletModeChange={setEditorTripletMode}
          accidental={editorAccidental}
          onAccidentalChange={setEditorAccidental}
          accidentalPinned={editorAccidentalPinned}
          onAccidentalPinnedChange={setEditorAccidentalPinned}
          chordMode={editorChordMode}
          onChordModeChange={setEditorChordMode}
          targetMeasure={editorTargetMeasure}
          totalMeasures={totalMeasures}
          onTargetMeasureChange={setEditorTargetMeasure}
          targetStaff={editorTargetStaff}
          staffCount={Math.max(1, staffTracks.length)}
          onTargetStaffChange={setEditorTargetStaff}
          keyFifths={editorKeyFifths}
          onKeyFifthsChange={(nextF) => {
            setEditorKeyFifths(nextF);
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(setMeasureKeySignature(cur, editorTargetMeasure, nextF));
          }}
          tempoVal={editorTempoVal}
          onTempoValChange={setEditorTempoVal}
          hairpinSpan={hairpinSpan}
          onHairpinSpanChange={setHairpinSpan}
          hairpins={scoreHairpins}
          onResizeHairpin={(startMeasure, type, delta) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(resizeScoreHairpin(cur, startMeasure, type, delta));
          }}
          onDeleteHairpin={(startMeasure, type) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(deleteScoreHairpin(cur, startMeasure, type));
          }}
          hasSelection={selectedNoteTargets.length > 0}
          canUndo={editorUndoStack.length > 0}
          canRedo={editorRedoStack.length > 0}
          dirty={editorDirty}
          saving={editorSaving}
          canSave={Boolean(onSaveMusicXml)}
          onUndo={handleUndoEditor}
          onRedo={handleRedoEditor}
          onSave={() => void handleSaveEditor()}
          onClose={handleCloseEditor}
          onToggleTie={() => {
            const cur = editedXml ?? rawXmlRef.current;
            const t0 = selectedNoteTargets[0];
            if (cur && t0) applyXmlEdit(toggleNoteTie(cur, t0.measureNumber, t0.noteIndex));
          }}
          onToggleSlur={() => {
            const cur = editedXml ?? rawXmlRef.current;
            const t0 = selectedNoteTargets[0];
            if (cur && t0) applyXmlEdit(toggleNoteSlur(cur, t0.measureNumber, t0.noteIndex));
          }}
          onToggleArticulation={(art) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur && selectedNoteTargets.length > 0) {
              applyXmlEdit(batchApplyArticulation(cur, selectedNoteTargets, art));
            }
          }}
          onInsertDynamic={(dyn) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(insertMeasureDirection(cur, editorTargetMeasure, { kind: 'dynamic', value: dyn }));
          }}
          onInsertHairpin={(kind) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(insertMultiMeasureHairpin(cur, editorTargetMeasure, hairpinSpan, kind));
          }}
          onStopHairpin={() => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(insertMeasureDirection(cur, editorTargetMeasure, { kind: 'wedge', value: 'stop' }));
          }}
          onInsertTempoWords={(txt) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(insertMeasureDirection(cur, editorTargetMeasure, { kind: 'words', value: txt }));
          }}
          onInsertMetronome={(bpmVal) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(insertMeasureDirection(cur, editorTargetMeasure, { kind: 'metronome', bpm: bpmVal }));
          }}
          onSetClef={(sign, line) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(setMeasureClef(cur, editorTargetMeasure, editorTargetStaff, sign, line));
          }}
          onSetTimeSig={(beats, beatType) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(setMeasureTimeSignature(cur, editorTargetMeasure, beats, beatType));
          }}
          onSetBarlineRepeat={(kind) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(setMeasureBarlineRepeat(cur, editorTargetMeasure, kind));
          }}
          onInsertMarker={(marker) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(insertMeasureDirection(cur, editorTargetMeasure, { kind: 'marker', value: marker }));
          }}
          onAddMeasure={() => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(insertBlankMeasureAfter(cur, editorTargetMeasure));
          }}
          onDeleteMeasure={() => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(deleteMeasureFromScore(cur, editorTargetMeasure));
          }}
          voiceLayer={editorVoiceLayer}
          onVoiceLayerChange={setEditorVoiceLayer}
          onOpenChordStrip={() => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) {
              const hs = getMeasureHarmonies(cur, editorTargetMeasure);
              const existing = hs.find((h) => Math.abs(h.beatOffset - chordBeatOffset) < 0.25);
              if (existing) setChordDraft(existing.displayText);
            }
            setLyricStripOpen(false);
            setChordStripOpen(true);
          }}
          onOpenLyricStrip={() => {
            const cur = editedXml ?? rawXmlRef.current;
            const t0 = selectedNoteTargets[0];
            if (cur && t0) {
              const ex = getNoteLyric(cur, t0.measureNumber, t0.noteIndex, lyricVerse);
              setLyricDraft(ex?.text || '');
            } else if (cur) {
              const first = findAdjacentSingableNote(cur, { measureNumber: editorTargetMeasure, noteIndex: -1 }, 1);
              if (first) setSelectedNoteTargets([first]);
            }
            setChordStripOpen(false);
            setLyricStripOpen(true);
          }}
          onSetRehearsalMark={(label) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(setMeasureRehearsalMark(cur, editorTargetMeasure, label));
          }}
          onCopyMeasure={() => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) setCopiedMeasureXml(copyMeasureXml(cur, editorTargetMeasure));
          }}
          hasCopiedMeasure={Boolean(copiedMeasureXml)}
          onPasteMeasure={() => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur && copiedMeasureXml) {
              applyXmlEdit(pasteMeasureAt(cur, editorTargetMeasure, copiedMeasureXml));
            }
          }}
          onDuplicateMeasure={() => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(duplicateMeasureAfter(cur, editorTargetMeasure));
          }}
          onFlipStem={() => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur && selectedNoteTargets.length > 0) {
              applyXmlEdit(flipStemForTargets(cur, selectedNoteTargets));
            }
          }}
          onToggleBeamBreak={() => {
            const cur = editedXml ?? rawXmlRef.current;
            const t0 = selectedNoteTargets[0];
            if (cur && t0) applyXmlEdit(toggleBeamBreakForTarget(cur, t0));
          }}
          onToggleGraceNote={() => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur && selectedNoteTargets.length > 0) {
              applyXmlEdit(toggleGraceNoteForTargets(cur, selectedNoteTargets));
            }
          }}
          onToggleOrnament={(orn) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur && selectedNoteTargets.length > 0) {
              applyXmlEdit(toggleOrnamentForTargets(cur, selectedNoteTargets, orn));
            }
          }}
          onInsertOctaveShift={(mode) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(insertOctaveShiftInMeasure(cur, editorTargetMeasure, mode, editorTargetStaff));
          }}
          onInsertPedal={(type) => {
            const cur = editedXml ?? rawXmlRef.current;
            if (cur) applyXmlEdit(insertPedalMarkInMeasure(cur, editorTargetMeasure, type, Math.max(1, Math.min(staffTracks.length || 2, 2))));
          }}
        />
      )}

      {/* Floating Chord Symbol Strip (Drag & Snap + 2-tap + beat stepper) */}
      {editorActive && chordStripOpen && createPortal(
        <>
          <ToolbarSnapPreview />
          <div
            ref={chordStripRef}
            className="floating-marker-overlay"
            style={{ ...chordDockStyle, width: 'min(94vw, 480px)', zIndex: 1200, padding: 10 }}
            role="dialog"
            aria-label="Akkordsymbol eingeben"
          >
            <div className="row between" style={{ marginBottom: 6 }}>
              <div className="row gap-1" style={{ alignItems: 'center' }}>
                <button
                  type="button"
                  className="ned-chip"
                  style={{ cursor: 'grab', touchAction: 'none', padding: '2px 5px' }}
                  title="Ziehen & an Rand / andere Leiste andocken"
                  onPointerDown={(ev) => {
                    ev.stopPropagation();
                    ev.currentTarget.setPointerCapture(ev.pointerId);
                    const rect = chordStripRef.current?.getBoundingClientRect();
                    const origX = rect ? rect.left : chordDockState.floatX;
                    const origY = rect ? rect.top : chordDockState.floatY;
                    if (chordDockState.zone !== 'floating') setChordFloatingPos(origX, origY);
                    chordStripDragRef.current = {
                      pointerId: ev.pointerId,
                      startX: ev.clientX,
                      startY: ev.clientY,
                      origX,
                      origY,
                      pendingSnap: null,
                    };
                  }}
                  onPointerMove={(ev) => {
                    const st = chordStripDragRef.current;
                    if (!st || st.pointerId !== ev.pointerId) return;
                    const rect = chordStripRef.current?.getBoundingClientRect();
                    setChordFloatingPos(st.origX + (ev.clientX - st.startX), st.origY + (ev.clientY - st.startY));
                    const target = resolveDragSnap('editor-chord', ev.clientX, ev.clientY, rect?.width ?? 440, rect?.height ?? 260);
                    st.pendingSnap = target;
                    setChordSnapPreview(target.zone === 'floating' ? null : target);
                  }}
                  onPointerUp={(ev) => {
                    const st = chordStripDragRef.current;
                    if (!st || st.pointerId !== ev.pointerId) return;
                    chordStripDragRef.current = null;
                    try { ev.currentTarget.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
                    setChordSnapPreview(null);
                    if (st.pendingSnap) commitChordSnap(st.pendingSnap);
                  }}
                >
                  <GripHorizontal size={13} />
                </button>
                <strong className="small">
                  Akkord · T.{editorTargetMeasure} · Schlag {chordBeatOffset + 1}
                </strong>
              </div>
            <div className="row gap-1">
              <button
                type="button"
                className="ned-chip"
                onClick={() => {
                  if (chordBeatOffset > 0) setChordBeatOffset((b) => Math.max(0, b - 1));
                  else if (editorTargetMeasure > 1) {
                    setEditorTargetMeasure((m) => Math.max(1, m - 1));
                    setChordBeatOffset(Math.max(0, beatsPerMeasureRef.current - 1));
                  }
                }}
              >
                <ChevronLeft size={13} />
              </button>
              <button
                type="button"
                className="ned-chip"
                onClick={() => {
                  if (chordBeatOffset + 1 < beatsPerMeasureRef.current) {
                    setChordBeatOffset((b) => b + 1);
                  } else {
                    setEditorTargetMeasure((m) => Math.min(Math.max(1, totalMeasures), m + 1));
                    setChordBeatOffset(0);
                  }
                }}
              >
                <ChevronRight size={13} />
              </button>
              {selectedMidiInId && (
                <>
                  <button
                    type="button"
                    className={`ned-chip ${midiStepInput ? 'is-active' : ''}`}
                    onClick={() => {
                      setMidiLiveRecord(false);
                      setMidiStepInput((v) => !v);
                    }}
                    title="MIDI-Step-Input"
                  >
                    MIDI Step
                  </button>
                  <button
                    type="button"
                    className={`ned-chip ${midiLiveRecord ? 'is-danger' : ''}`}
                    onClick={() => {
                      if (!midiLiveRecord) {
                        setMidiStepInput(false);
                        midiRecNotesRef.current = [];
                        midiRecStartMsRef.current = performance.now();
                        setMidiLiveRecord(true);
                      } else {
                        setMidiLiveRecord(false);
                        const cur = editedXml ?? rawXmlRef.current;
                        const rec = midiRecNotesRef.current;
                        if (cur && rec.length > 0) {
                          const pMap: Array<{ step: string; alter: EditorAccidental }> = [
                            { step: 'C', alter: 0 }, { step: 'C', alter: 1 }, { step: 'D', alter: 0 }, { step: 'D', alter: 1 },
                            { step: 'E', alter: 0 }, { step: 'F', alter: 0 }, { step: 'F', alter: 1 }, { step: 'G', alter: 0 },
                            { step: 'G', alter: 1 }, { step: 'A', alter: 0 }, { step: 'A', alter: 1 }, { step: 'B', alter: 0 },
                          ];
                          const msPerBeat = 60000 / Math.max(40, bpm);
                          let next = cur;
                          rec.forEach((rn) => {
                            const durBeats = Math.max(0.25, ((rn.endMs ?? rn.startMs + msPerBeat) - rn.startMs) / msPerBeat);
                            const durType: EditorDuration = durBeats >= 3 ? 'whole' : durBeats >= 1.5 ? 'half' : durBeats >= 0.75 ? 'quarter' : durBeats >= 0.375 ? 'eighth' : '16th';
                            const p = pMap[((rn.midi % 12) + 12) % 12];
                            next = insertNoteSmart(next, editorTargetMeasureRef.current, {
                              staff: editorTargetStaff,
                              step: p.step,
                              octave: Math.floor(rn.midi / 12) - 1,
                              alter: p.alter === 0 ? null : p.alter,
                              durationType: durType,
                              isRest: false,
                              placementKind: 'single',
                              voiceLayer: editorVoiceLayer,
                            });
                          });
                          if (next !== cur) applyXmlEdit(next, { measureNumber: editorTargetMeasureRef.current });
                        }
                      }
                    }}
                    title="MIDI-Live-Aufnahme"
                  >
                    {midiLiveRecord ? '● Stop' : '● Rec'}
                  </button>
                </>
              )}
              <button type="button" className="btn-icon" onClick={() => setChordStripOpen(false)}>
                <X size={14} />
              </button>
            </div>
          </div>
          {/* Classic Engraved Preview */}
          {(() => {
            const parsedPrev = parseChordSymbolText(chordDraft);
            return (
              <div
                style={{
                  textAlign: 'center',
                  fontFamily: 'Georgia, "Times New Roman", serif',
                  fontSize: 22,
                  fontWeight: 700,
                  padding: '4px 8px',
                  marginBottom: 6,
                  borderRadius: 8,
                  background: 'rgba(15,23,42,0.06)',
                  color: parsedPrev ? '#0f172a' : '#ef4444',
                  letterSpacing: '0.02em',
                }}
              >
                {parsedPrev ? parsedPrev.displayText : `${chordDraft || '—'} ?`}
              </div>
            );
          })()}

          {/* 1. Grundton */}
          <div className="ned-chip-row" style={{ marginBottom: 4 }}>
            <span className="tiny muted" style={{ minWidth: 38 }}>Root</span>
            {['C', 'D', 'E', 'F', 'G', 'A', 'B'].map((r) => (
              <button
                key={r}
                type="button"
                className={`ned-chip ${chordRoot === r ? 'is-active' : ''}`}
                onClick={() => {
                  setChordRoot(r);
                  setChordDraft(composeChordSymbol({ root: r, acc: chordAcc, triad: chordTriad, ext: chordExt, alts: chordAlts, bassRoot: chordBassRoot, bassAcc: chordBassAcc }));
                }}
              >
                {r}
              </button>
            ))}
            {(['', '#', 'b'] as const).map((ac) => (
              <button
                key={ac || 'nat'}
                type="button"
                className={`ned-chip ${chordAcc === ac ? 'is-active' : ''}`}
                onClick={() => {
                  setChordAcc(ac);
                  setChordDraft(composeChordSymbol({ root: chordRoot, acc: ac, triad: chordTriad, ext: chordExt, alts: chordAlts, bassRoot: chordBassRoot, bassAcc: chordBassAcc }));
                }}
              >
                {ac === '' ? '♮' : ac === '#' ? '♯' : '♭'}
              </button>
            ))}
          </div>

          {/* 2. Dreiklang / Charakter */}
          <div className="ned-chip-row" style={{ marginBottom: 4 }}>
            <span className="tiny muted" style={{ minWidth: 38 }}>Typ</span>
            {(
              [
                ['', 'Dur'],
                ['m', 'm'],
                ['dim', '°'],
                ['aug', '+'],
                ['sus2', 'sus2'],
                ['sus4', 'sus4'],
                ['5', '5'],
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val || 'dur'}
                type="button"
                className={`ned-chip ${chordTriad === val ? 'is-active' : ''}`}
                onClick={() => {
                  setChordTriad(val);
                  setChordDraft(composeChordSymbol({ root: chordRoot, acc: chordAcc, triad: val, ext: chordExt, alts: chordAlts, bassRoot: chordBassRoot, bassAcc: chordBassAcc }));
                }}
              >
                {lbl}
              </button>
            ))}
          </div>

          {/* 3. Erweiterung (inkl. 11, Δ9, Δ11, Δ13, 6/9, add11) */}
          <div className="ned-chip-row" style={{ marginBottom: 4 }}>
            <span className="tiny muted" style={{ minWidth: 38 }}>Erw.</span>
            {(
              [
                ['', '—'],
                ['6', '6'],
                ['6/9', '6/9'],
                ['7', '7'],
                ['maj7', 'Δ7'],
                ['9', '9'],
                ['maj9', 'Δ9'],
                ['11', '11'],
                ['maj11', 'Δ11'],
                ['13', '13'],
                ['maj13', 'Δ13'],
                ['add9', 'add9'],
                ['add11', 'add11'],
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val || 'none'}
                type="button"
                className={`ned-chip ${chordExt === val ? 'is-active' : ''}`}
                onClick={() => {
                  setChordExt(val);
                  setChordDraft(composeChordSymbol({ root: chordRoot, acc: chordAcc, triad: chordTriad, ext: val, alts: chordAlts, bassRoot: chordBassRoot, bassAcc: chordBassAcc }));
                }}
              >
                {lbl}
              </button>
            ))}
          </div>

          {/* 4. Alterationen (frei kombinierbar) */}
          <div className="ned-chip-row" style={{ marginBottom: 4 }}>
            <span className="tiny muted" style={{ minWidth: 38 }}>Alt.</span>
            {['b5', '#5', 'b9', '#9', '#11', 'b13', 'alt'].map((alt) => {
              const active = chordAlts.includes(alt);
              return (
                <button
                  key={alt}
                  type="button"
                  className={`ned-chip ${active ? 'is-active' : ''}`}
                  onClick={() => {
                    const nextAlts = active
                      ? chordAlts.filter((a) => a !== alt)
                      : [...chordAlts, alt];
                    setChordAlts(nextAlts);
                    setChordDraft(composeChordSymbol({ root: chordRoot, acc: chordAcc, triad: chordTriad, ext: chordExt, alts: nextAlts, bassRoot: chordBassRoot, bassAcc: chordBassAcc }));
                  }}
                >
                  {alt.replace('#', '♯').replace('b', '♭')}
                </button>
              );
            })}
          </div>

          {/* 5. Slash-Bass */}
          <div className="ned-chip-row" style={{ marginBottom: 6 }}>
            <span className="tiny muted" style={{ minWidth: 38 }}>Bass</span>
            <button
              type="button"
              className={`ned-chip ${chordBassRoot === '' ? 'is-active' : ''}`}
              onClick={() => {
                setChordBassRoot('');
                setChordDraft(composeChordSymbol({ root: chordRoot, acc: chordAcc, triad: chordTriad, ext: chordExt, alts: chordAlts, bassRoot: '', bassAcc: chordBassAcc }));
              }}
            >
              —
            </button>
            {['C', 'D', 'E', 'F', 'G', 'A', 'B'].map((br) => (
              <button
                key={br}
                type="button"
                className={`ned-chip ${chordBassRoot === br ? 'is-active' : ''}`}
                onClick={() => {
                  setChordBassRoot(br);
                  setChordDraft(composeChordSymbol({ root: chordRoot, acc: chordAcc, triad: chordTriad, ext: chordExt, alts: chordAlts, bassRoot: br, bassAcc: chordBassAcc }));
                }}
              >
                {br}
              </button>
            ))}
            {(['', '#', 'b'] as const).map((bac) => (
              <button
                key={`b-${bac || 'nat'}`}
                type="button"
                className={`ned-chip ${chordBassAcc === bac ? 'is-active' : ''}`}
                onClick={() => {
                  setChordBassAcc(bac);
                  setChordDraft(composeChordSymbol({ root: chordRoot, acc: chordAcc, triad: chordTriad, ext: chordExt, alts: chordAlts, bassRoot: chordBassRoot, bassAcc: bac }));
                }}
              >
                {bac === '' ? '♮' : bac === '#' ? '♯' : '♭'}
              </button>
            ))}
          </div>

          <div className="row gap-1">
            <input
              type="text"
              value={chordDraft}
              onChange={(e) => setChordDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const cur = editedXml ?? rawXmlRef.current;
                  if (cur && parseChordSymbolText(chordDraft)) {
                    applyXmlEdit(upsertHarmonyInMeasure(cur, editorTargetMeasure, chordBeatOffset, chordDraft));
                  }
                }
              }}
              placeholder="z. B. F♯m11(♭5)/C"
              className="compact-tool-select"
              style={{ flex: 1, fontSize: 13, fontFamily: 'Georgia, serif' }}
            />
            <button
              type="button"
              className="ned-chip is-active"
              disabled={!parseChordSymbolText(chordDraft)}
              onClick={() => {
                const cur = editedXml ?? rawXmlRef.current;
                if (cur && parseChordSymbolText(chordDraft)) {
                  applyXmlEdit(upsertHarmonyInMeasure(cur, editorTargetMeasure, chordBeatOffset, chordDraft));
                }
              }}
            >
              <Check size={13} /> Setzen
            </button>
            <button
              type="button"
              className="ned-chip is-danger"
              onClick={() => {
                const cur = editedXml ?? rawXmlRef.current;
                if (cur) applyXmlEdit(deleteHarmonyInMeasure(cur, editorTargetMeasure, chordBeatOffset));
              }}
              title="Akkord löschen"
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>
        </>,
        document.body
      )}

      {/* Floating Lyric Entry Strip (Drag & Snap + Space / - / _ auto-advance) */}
      {editorActive && lyricStripOpen && createPortal(
        <>
          <ToolbarSnapPreview />
          <div
            ref={lyricStripRef}
            className="floating-marker-overlay"
            style={{ ...lyricDockStyle, width: 'min(94vw, 440px)', zIndex: 1200, padding: 10 }}
            role="dialog"
            aria-label="Liedtext eingeben"
          >
            <div className="row between" style={{ marginBottom: 6 }}>
              <div className="row gap-1" style={{ alignItems: 'center' }}>
                <button
                  type="button"
                  className="ned-chip"
                  style={{ cursor: 'grab', touchAction: 'none', padding: '2px 5px' }}
                  title="Ziehen & an Rand / andere Leiste andocken"
                  onPointerDown={(ev) => {
                    ev.stopPropagation();
                    ev.currentTarget.setPointerCapture(ev.pointerId);
                    const rect = lyricStripRef.current?.getBoundingClientRect();
                    const origX = rect ? rect.left : lyricDockState.floatX;
                    const origY = rect ? rect.top : lyricDockState.floatY;
                    if (lyricDockState.zone !== 'floating') setLyricFloatingPos(origX, origY);
                    lyricStripDragRef.current = {
                      pointerId: ev.pointerId,
                      startX: ev.clientX,
                      startY: ev.clientY,
                      origX,
                      origY,
                      pendingSnap: null,
                    };
                  }}
                  onPointerMove={(ev) => {
                    const st = lyricStripDragRef.current;
                    if (!st || st.pointerId !== ev.pointerId) return;
                    const rect = lyricStripRef.current?.getBoundingClientRect();
                    setLyricFloatingPos(st.origX + (ev.clientX - st.startX), st.origY + (ev.clientY - st.startY));
                    const target = resolveDragSnap('editor-lyric', ev.clientX, ev.clientY, rect?.width ?? 420, rect?.height ?? 110);
                    st.pendingSnap = target;
                    setLyricSnapPreview(target.zone === 'floating' ? null : target);
                  }}
                  onPointerUp={(ev) => {
                    const st = lyricStripDragRef.current;
                    if (!st || st.pointerId !== ev.pointerId) return;
                    lyricStripDragRef.current = null;
                    try { ev.currentTarget.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
                    setLyricSnapPreview(null);
                    if (st.pendingSnap) commitLyricSnap(st.pendingSnap);
                  }}
                >
                  <GripHorizontal size={13} />
                </button>
                <strong className="small">
                  Liedtext · Strophe {lyricVerse}
                  {selectedNoteTargets[0] ? ` · T.${selectedNoteTargets[0].measureNumber}` : ''}
                </strong>
              </div>
            <div className="row gap-1">
              {[1, 2, 3, 4].map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`ned-chip ${lyricVerse === v ? 'is-active' : ''}`}
                  onClick={() => {
                    setLyricVerse(v);
                    const cur = editedXml ?? rawXmlRef.current;
                    const t0 = selectedNoteTargets[0];
                    if (cur && t0) {
                      setLyricDraft(getNoteLyric(cur, t0.measureNumber, t0.noteIndex, v)?.text || '');
                    }
                  }}
                >
                  {v}
                </button>
              ))}
              <button type="button" className="btn-icon" onClick={() => setLyricStripOpen(false)}>
                <X size={14} />
              </button>
            </div>
          </div>
          <div className="row gap-1">
            <button
              type="button"
              className="ned-chip"
              onClick={() => {
                const cur = editedXml ?? rawXmlRef.current;
                const t0 = selectedNoteTargets[0];
                if (!cur || !t0) return;
                const prev = findAdjacentSingableNote(cur, t0, -1);
                if (prev) {
                  setSelectedNoteTargets([prev]);
                  setEditorTargetMeasure(prev.measureNumber);
                  setLyricDraft(getNoteLyric(cur, prev.measureNumber, prev.noteIndex, lyricVerse)?.text || '');
                }
              }}
            >
              <ChevronLeft size={13} />
            </button>
            <input
              type="text"
              value={lyricDraft}
              onChange={(e) => {
                const val = e.target.value;
                const lastCh = val.slice(-1);
                const cur = editedXml ?? rawXmlRef.current;
                const t0 = selectedNoteTargets[0];
                if ((lastCh === ' ' || lastCh === '-' || lastCh === '_') && cur && t0) {
                  const word = val.slice(0, -1).trim();
                  const prevNote = findAdjacentSingableNote(cur, t0, -1);
                  const prevLyr = prevNote
                    ? getNoteLyric(cur, prevNote.measureNumber, prevNote.noteIndex, lyricVerse)
                    : null;
                  const continuesWord = prevLyr?.syllabic === 'begin' || prevLyr?.syllabic === 'middle';
                  const syl =
                    lastCh === '-'
                      ? continuesWord
                        ? 'middle'
                        : 'begin'
                      : continuesWord
                        ? 'end'
                        : 'single';
                  const nextXml = setNoteLyric(
                    cur,
                    t0.measureNumber,
                    t0.noteIndex,
                    lyricVerse,
                    word,
                    syl,
                    lastCh === '_'
                  );
                  applyXmlEdit(nextXml);
                  const nextTgt = findAdjacentSingableNote(nextXml, t0, 1);
                  if (nextTgt) {
                    setSelectedNoteTargets([nextTgt]);
                    setEditorTargetMeasure(nextTgt.measureNumber);
                    setLyricDraft(
                      getNoteLyric(nextXml, nextTgt.measureNumber, nextTgt.noteIndex, lyricVerse)?.text || ''
                    );
                  } else {
                    setLyricDraft('');
                  }
                  return;
                }
                setLyricDraft(val);
              }}
              placeholder="Silbe + Space / - / _"
              className="compact-tool-select"
              style={{ flex: 1, fontSize: 13 }}
            />
            <button
              type="button"
              className="ned-chip is-active"
              onClick={() => {
                const cur = editedXml ?? rawXmlRef.current;
                const t0 = selectedNoteTargets[0];
                if (!cur || !t0) return;
                applyXmlEdit(setNoteLyric(cur, t0.measureNumber, t0.noteIndex, lyricVerse, lyricDraft));
              }}
            >
              <Check size={13} />
            </button>
            <button
              type="button"
              className="ned-chip"
              onClick={() => {
                const cur = editedXml ?? rawXmlRef.current;
                const t0 = selectedNoteTargets[0];
                if (!cur || !t0) return;
                const next = findAdjacentSingableNote(cur, t0, 1);
                if (next) {
                  setSelectedNoteTargets([next]);
                  setEditorTargetMeasure(next.measureNumber);
                  setLyricDraft(getNoteLyric(cur, next.measureNumber, next.noteIndex, lyricVerse)?.text || '');
                }
              }}
            >
              <ChevronRight size={13} />
            </button>
            <button
              type="button"
              className="ned-chip is-danger"
              onClick={() => {
                const cur = editedXml ?? rawXmlRef.current;
                const t0 = selectedNoteTargets[0];
                if (!cur || !t0) return;
                applyXmlEdit(setNoteLyric(cur, t0.measureNumber, t0.noteIndex, lyricVerse, ''));
                setLyricDraft('');
              }}
              title="Liedtext löschen"
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>
        </>,
        document.body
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
                            scoreLibraryStore.saveAnnotations(projectId, next);
                            return;
                          }
                          if (last.kind === 'stamp' && stamps.some((s) => s.id === last.id)) {
                            const next = stamps.filter((s) => s.id !== last.id);
                            setStamps(next);
                            scoreLibraryStore.saveStamps(projectId, next);
                            return;
                          }
                          if (last.kind === 'link' && jumpLinks.some((l) => l.id === last.id)) {
                            const next = jumpLinks.filter((l) => l.id !== last.id);
                            setJumpLinks(next);
                            scoreLibraryStore.saveJumpLinks(projectId, next);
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
                              scoreLibraryStore.saveAnnotations(projectId, nextStrokes);
                              scoreLibraryStore.saveStamps(projectId, nextStamps);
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
          onKeyPress={handleKeyboardRollKeyPress}
          onClose={() => setShowKeyboardRoll(false)}
          stepInputAvailable={editorActive && displayMode === 'score'}
          stepInputActive={keyboardStepInput}
          onToggleStepInput={() => setKeyboardStepInput((v) => !v)}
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
                  title={t(lang, 'editor.title')}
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
