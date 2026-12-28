import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Cpu,
  FileAudio,
  FileDown,
  FileMusic,
  Folder,
  FolderInput,
  FolderPlus,
  ImagePlus,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
  ArrowUp,
  ArrowDown,
  MoreVertical,
  GripVertical,
  CheckCircle2,
  Clock,
  AlertCircle,
  Smartphone,
  Upload,
  Search,
  Award,
  Globe,
  Settings,
  Library,
  ScanLine,
  Headphones,
  Edit3,
  Maximize2,
  ZoomIn,
  ZoomOut,
  ChevronLeft,
  ChevronRight,
  X,
  Plus,
  Star,
  ListMusic,
  LayoutGrid,
  List,
  Download,
  Crop,
  Check,
  SlidersHorizontal,
  RotateCcw,
  Bookmark,
  Printer,
  Palette,
  Moon,
  Sun,
  Cable,
  Copy,
  Share2,
  Info,
} from 'lucide-react';
import { api, getBackendOrigin, setBackendOrigin } from './api';
import { localStore } from './browser/localStore';
import { scoreLibraryStore } from './browser/scoreLibraryStore';
import {
  exportBookmarksCsv,
  exportSetlistCsv,
  openAnnotatedPrintWindow,
  parseBookmarksCsv,
  parseProjectArchive,
  parseSetlistBundle,
  renderPracticeWavBlob,
  serializeProjectArchive,
  serializeSetlistBundle,
} from './browser/scoreTools';
import {
  downloadTauriModels,
  getTauriModelStatus,
  isTauriNative,
  type NativeModelStatus,
  type OmrCvProgress,
} from './native/tauriBridge';
import { CameraModal } from './components/CameraModal';
import { ColorDotPickerButton } from './components/ChromaticWheel';
import {
  ImageCropEnhanceEditor,
  type ImageCropEnhanceState,
} from './components/ImageCropEnhanceEditor';
import { ProjectMetadataEditor } from './components/ProjectMetadataEditor';
import {
  parseMusicXmlForPlayback,
  ScorePreview,
  type OriginalPageAsset,
} from './components/ScorePreview';
import { ScanProgressOverlay, type LiveCvState } from './components/ScanProgressOverlay';
import {
  cropRectBlob,
  DEFAULT_ENHANCE,
  DEFAULT_QUAD_CORNERS,
  DEFAULT_RECT_CROP,
  detectSheetBoundsRect,
  detectSheetQuadFromBitmap,
  processPageImageBlob,
} from './utils/imageEnhance';
import { warpPerspectiveBlob } from './utils/perspectiveWarp';
import {
  downloadOrSharePdfBlob,
  exportScoreToPdfBlob,
  exportSetlistCombinedPdf,
} from './utils/scorePdfExport';
import { t } from './utils/i18n';
import {
  formatMidiBinding,
  loadMidiBindings,
  loadMidiPortSelection,
  requestMidiPorts,
  saveMidiBindings,
  saveMidiPortSelection,
  subscribeMidiInput,
  type MidiAction,
  type MidiBindingsMap,
  type MidiEvent,
  type MidiPortInfo,
} from './utils/midiBridge';
import { usePinchZoom } from './utils/usePinchZoom';
import { createBlankMusicXml, type BlankPartSpec, type EnsembleGroupSymbol } from './utils/musicXmlEditor';
import {
  applyUiPreferences,
  getThemeMeta,
  loadUiPreferences,
  saveUiPreferences,
  THEME_CATALOG,
  ACCENT_PRESETS,
  type UiAccentId,
  type UiLanguage,
  type UiPreferences,
  type UiThemeMode,
} from './utils/uiTheme';
import type {
  EngineMode,
  GroupByMode,
  LibraryTaxonomy,
  PageInfo,
  ProjectInfo,
  ScoreBookmark,
  SetlistInfo,
  SystemCapabilities,
} from './types';

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Datei konnte nicht gelesen werden.'));
    reader.readAsDataURL(blob);
  });
}

type StudioOverlay = null | 'library' | 'detail' | 'scan' | 'theme';
type DetailSubTab = 'pages' | 'info' | 'export';

const PageWithNotePlusSvg: React.FC<{ size?: number }> = ({ size = 16 }) => (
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
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h7" />
    <path d="M14 2v6h6" />
    <path d="M14 2l6 6v4" />
    <path d="M18.5 15v6" />
    <path d="M15.5 18h6" />
  </svg>
);

interface BlankScoreTemplate {
  id: string;
  label: string;
  subtitle: string;
  groupSymbol: EnsembleGroupSymbol;
  parts: BlankPartSpec[];
  leadSheetLayout?: boolean;
  slashNotation?: boolean;
}

const BLANK_SCORE_TEMPLATES: BlankScoreTemplate[] = [
  {
    id: 'lead-sheet',
    label: 'Lead Sheet (Melodie + Akkorde + Text)',
    subtitle: '1 System G2 · 4 Takte/Zeile',
    groupSymbol: 'none',
    leadSheetLayout: true,
    parts: [{ name: 'Melodie', midiProgram: 1, staves: ['G2'] }],
  },
  {
    id: 'slash-chart',
    label: 'Chord-/Slash-Chart (Jazz / Band)',
    subtitle: 'Rhythmische Slashes · 4 Takte/Zeile',
    groupSymbol: 'none',
    leadSheetLayout: true,
    slashNotation: true,
    parts: [{ name: 'Rhythmus / Akkorde', midiProgram: 25, staves: ['G2'] }],
  },
  {
    id: 'piano',
    label: 'Klavier (Akkolade)',
    subtitle: '2 Systeme: G2 + F4',
    groupSymbol: 'brace',
    parts: [{ name: 'Klavier', midiProgram: 1, staves: ['G2', 'F4'] }],
  },
  {
    id: 'organ',
    label: 'Orgel (3 Systeme)',
    subtitle: 'Manuale G2/F4 + Pedal F4',
    groupSymbol: 'brace',
    parts: [
      { name: 'Orgel Manuale', midiProgram: 20, staves: ['G2', 'F4'] },
      { name: 'Orgel Pedal', midiProgram: 20, staves: ['F4'] },
    ],
  },
  {
    id: 'vocal-piano',
    label: 'Gesang + Klavier',
    subtitle: 'Solo G2 + Klavier (G2/F4)',
    groupSymbol: 'none',
    parts: [
      { name: 'Gesang', midiProgram: 53, staves: ['G2'] },
      { name: 'Klavier', midiProgram: 1, staves: ['G2', 'F4'] },
    ],
  },
  {
    id: 'single-g2',
    label: 'Einzelsystem (Violinschlüssel)',
    subtitle: 'Violine / Flöte / Sopran / Gitarre',
    groupSymbol: 'none',
    parts: [{ name: 'Melodie', midiProgram: 41, staves: ['G2'] }],
  },
  {
    id: 'single-f4',
    label: 'Einzelsystem (Bassschlüssel)',
    subtitle: 'Violoncello / Bass / Fagott',
    groupSymbol: 'none',
    parts: [{ name: 'Bass', midiProgram: 43, staves: ['F4'] }],
  },
  {
    id: 'single-c3',
    label: 'Einzelsystem (Altschlüssel)',
    subtitle: 'Viola (C3)',
    groupSymbol: 'none',
    parts: [{ name: 'Viola', midiProgram: 42, staves: ['C3'] }],
  },
  {
    id: 'single-c4',
    label: 'Einzelsystem (Tenorschlüssel)',
    subtitle: 'Cello / Posaune hoch (C4)',
    groupSymbol: 'none',
    parts: [{ name: 'Tenor', midiProgram: 43, staves: ['C4'] }],
  },
  {
    id: 'duet-g2',
    label: 'Duett (2 × G-Schlüssel)',
    subtitle: '2 Violinen / Flöten / Stimmen',
    groupSymbol: 'bracket',
    parts: [
      { name: 'Stimme 1', midiProgram: 41, staves: ['G2'] },
      { name: 'Stimme 2', midiProgram: 41, staves: ['G2'] },
    ],
  },
  {
    id: 'satb-2',
    label: 'Chor SATB (Klavierauszug)',
    subtitle: '2 Systeme: SA (G2) + TB (F4)',
    groupSymbol: 'bracket',
    parts: [
      { name: 'Sopran / Alt', midiProgram: 53, staves: ['G2'] },
      { name: 'Tenor / Bass', midiProgram: 53, staves: ['F4'] },
    ],
  },
  {
    id: 'satb-4',
    label: 'Chor SATB (4 Systeme)',
    subtitle: 'S (G2), A (G2), T (G2 8vb), B (F4)',
    groupSymbol: 'bracket',
    parts: [
      { name: 'Sopran', midiProgram: 53, staves: ['G2'] },
      { name: 'Alt', midiProgram: 53, staves: ['G2'] },
      { name: 'Tenor', midiProgram: 53, staves: ['G2'], octaveChanges: [-1] },
      { name: 'Bass', midiProgram: 53, staves: ['F4'] },
    ],
  },
  {
    id: 'string-quartet',
    label: 'Streichquartett',
    subtitle: 'Violine I/II (G2), Viola (C3), Cello (F4)',
    groupSymbol: 'bracket',
    parts: [
      { name: 'Violine I', midiProgram: 41, staves: ['G2'] },
      { name: 'Violine II', midiProgram: 41, staves: ['G2'] },
      { name: 'Viola', midiProgram: 42, staves: ['C3'] },
      { name: 'Violoncello', midiProgram: 43, staves: ['F4'] },
    ],
  },
];

const KEY_SHARP_POS_G2 = [0, 3, -1, 2, 5, 1, 4];
const KEY_FLAT_POS_G2 = [4, 1, 5, 2, 6, 3, 7];

const ScoreTemplatePreviewSvg: React.FC<{
  template: BlankScoreTemplate;
  keyFifths: number;
  beats: number;
  beatType: number;
}> = ({ template, keyFifths, beats, beatType }) => {
  const flatStaves: Array<{ clef: 'G2' | 'F4' | 'C3' | 'C4'; oct8vb?: boolean }> = [];
  template.parts.forEach((p) => {
    p.staves.forEach((st, idx) => {
      flatStaves.push({ clef: st, oct8vb: p.octaveChanges?.[idx] === -1 });
    });
  });
  const count = flatStaves.length;
  const ls = 6;
  const staffH = ls * 4;
  const gap = count >= 4 ? 14 : 18;
  const padTop = 14;
  const padBottom = 14;
  const viewH = padTop + count * staffH + Math.max(0, count - 1) * gap + padBottom;
  const leftX = 32;
  const rightX = 290;
  const accCount = Math.min(4, Math.abs(keyFifths));
  const timeX = leftX + 34 + accCount * 7.5;

  const firstTop = padTop;
  const lastBot = padTop + (count - 1) * (staffH + gap) + staffH;
  const midY = (firstTop + lastBot) / 2;

  return (
    <div className="score-template-preview" aria-label={`Vorschau: ${template.label}`}>
      <svg
        viewBox={`0 0 304 ${viewH}`}
        className="score-template-preview-svg"
        role="img"
        aria-hidden="true"
      >
        {/* Left & right system barlines */}
        <line x1={leftX} y1={firstTop} x2={leftX} y2={lastBot} stroke="currentColor" strokeWidth={1.3} opacity={0.8} />
        <line x1={rightX} y1={firstTop} x2={rightX} y2={lastBot} stroke="currentColor" strokeWidth={1.2} opacity={0.65} />
        <line x1={rightX + 3} y1={firstTop} x2={rightX + 3} y2={lastBot} stroke="currentColor" strokeWidth={2.4} opacity={0.85} />

        {/* Group symbol: brace or bracket */}
        {count > 1 && template.groupSymbol === 'brace' && (
          <path
            d={`M ${leftX - 5} ${firstTop} C ${leftX - 15} ${firstTop + 8}, ${leftX - 11} ${midY - 8}, ${leftX - 19} ${midY} C ${leftX - 11} ${midY + 8}, ${leftX - 15} ${lastBot - 8}, ${leftX - 5} ${lastBot}`}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            opacity={0.88}
          />
        )}
        {count > 1 && template.groupSymbol === 'bracket' && (
          <path
            d={`M ${leftX - 5} ${firstTop - 3} L ${leftX - 11} ${firstTop - 3} L ${leftX - 11} ${lastBot + 3} L ${leftX - 5} ${lastBot + 3}`}
            fill="none"
            stroke="currentColor"
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={0.88}
          />
        )}

        {/* Each staff: 5 lines, clef glyph, key signature, time signature */}
        {flatStaves.map((st, idx) => {
          const y0 = padTop + idx * (staffH + gap);
          const clefGlyph = st.clef === 'F4' ? '𝄢' : st.clef === 'C3' || st.clef === 'C4' ? '𝄡' : '𝄞';
          const clefY =
            st.clef === 'F4'
              ? y0 + ls * 2.95
              : st.clef === 'C3'
                ? y0 + ls * 3.1
                : st.clef === 'C4'
                  ? y0 + ls * 2.1
                  : y0 + ls * 3.45;
          const clefSize = st.clef === 'G2' ? 28 : 22;
          const shift = st.clef === 'F4' ? 2 : st.clef === 'C3' ? 1 : st.clef === 'C4' ? -1 : 0;

          return (
            <g key={idx}>
              {[0, 1, 2, 3, 4].map((li) => (
                <line
                  key={li}
                  x1={leftX}
                  y1={y0 + li * ls}
                  x2={rightX + 3}
                  y2={y0 + li * ls}
                  stroke="currentColor"
                  strokeWidth={0.85}
                  opacity={0.62}
                />
              ))}
              <text
                x={leftX + 10}
                y={clefY}
                fontSize={clefSize}
                fill="currentColor"
                opacity={0.92}
                style={{ fontFamily: "'Bravura', 'Edwin', Georgia, serif" }}
              >
                {clefGlyph}
              </text>
              {st.oct8vb && (
                <text
                  x={leftX + 14}
                  y={y0 + staffH + 8}
                  fontSize={7.5}
                  fontStyle="italic"
                  fontWeight={700}
                  fill="currentColor"
                  opacity={0.8}
                >
                  8
                </text>
              )}

              {/* Key Signature */}
              {Array.from({ length: accCount }).map((_, ai) => {
                const pos = (keyFifths > 0 ? KEY_SHARP_POS_G2[ai] : KEY_FLAT_POS_G2[ai]) + shift;
                const clampedPos = Math.max(0, Math.min(8, pos));
                return (
                  <text
                    key={ai}
                    x={leftX + 27 + ai * 7}
                    y={y0 + clampedPos * (ls / 2) + 3.5}
                    fontSize={12}
                    fill="currentColor"
                    opacity={0.85}
                    style={{ fontFamily: "'Bravura', 'Edwin', Georgia, serif" }}
                  >
                    {keyFifths > 0 ? '♯' : '♭'}
                  </text>
                );
              })}

              {/* Time Signature */}
              <text
                x={timeX}
                y={y0 + ls * 1.9}
                textAnchor="middle"
                fontSize={12}
                fontWeight={700}
                fill="currentColor"
                opacity={0.9}
              >
                {beats}
              </text>
              <text
                x={timeX}
                y={y0 + ls * 3.9}
                textAnchor="middle"
                fontSize={12}
                fontWeight={700}
                fill="currentColor"
                opacity={0.9}
              >
                {beatType}
              </text>

              {/* Subtle sample divider barline */}
              <line
                x1={Math.round((timeX + rightX) / 2)}
                y1={y0}
                x2={Math.round((timeX + rightX) / 2)}
                y2={y0 + staffH}
                stroke="currentColor"
                strokeWidth={0.8}
                opacity={0.45}
              />
            </g>
          );
        })}
      </svg>
      <div className="tiny muted">{template.subtitle}</div>
    </div>
  );
};

const ScanBracketCameraSvg: React.FC<{ size?: number }> = ({ size = 16 }) => (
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

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function defaultScanTitle(firstFile?: File): string {
  if (firstFile && firstFile.name && !firstFile.name.toLowerCase().startsWith('kamera')) {
    const clean = firstFile.name.replace(/\.[^.]+$/, '').trim();
    if (clean) return clean;
  }
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  return `Scan ${dd}.${mm}. ${hh}:${min}`;
}

export const App: React.FC = () => {
  const [activeOverlay, setActiveOverlay] = useState<StudioOverlay>(null);
  const [detailSubTab, setDetailSubTab] = useState<DetailSubTab>('pages');
  const [backendConnected, setBackendConnected] = useState(false);
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [taxonomy, setTaxonomy] = useState<LibraryTaxonomy>({
    artists: [],
    genres: ['Klassik', 'Pop', 'Jazz', 'Filmmusik', 'Etüde', 'Volkslied', 'Chor'],
    tags: [],
  });
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectInfo | null>(null);
  const [selectedEngine, setSelectedEngine] = useState<EngineMode>('pro');
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [practiceStartPageIdx, setPracticeStartPageIdx] = useState(0);
  const [practiceDirty, setPracticeDirty] = useState(false);
  const [bookmarks, setBookmarks] = useState<ScoreBookmark[]>([]);
  const [newBookmarkTitle, setNewBookmarkTitle] = useState('');
  const [newBookmarkPage, setNewBookmarkPage] = useState(1);
  const [selectingPages, setSelectingPages] = useState(false);
  const [selectedPageIds, setSelectedPageIds] = useState<string[]>([]);
  const bookmarkCsvInputRef = useRef<HTMLInputElement | null>(null);

  // Resolved URLs for active project (strictly tagged with projectId to prevent cross-project stale flashes)
  const [pageImageUrls, setPageImageUrls] = useState<Record<string, string>>({});
  const [pageImageUrlsProjectId, setPageImageUrlsProjectId] = useState<string | null>(null);
  const [activeUrls, setActiveUrls] = useState<{
    projectId: string | null;
    mergedXml: string | null;
    mergedMidi: string | null;
    pageXml: string | null;
    pageMidi: string | null;
  }>({ projectId: null, mergedXml: null, mergedMidi: null, pageXml: null, pageMidi: null });

  // Library filtering, Setlists & view mode
  const [groupBy, setGroupBy] = useState<GroupByMode>('none');
  const [libraryLayout, setLibraryLayout] = useState<'list' | 'grid'>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [newProjectName, setNewProjectName] = useState('');
  const [setlists, setSetlists] = useState<SetlistInfo[]>(() => scoreLibraryStore.listSetlists());
  const [newSetlistName, setNewSetlistName] = useState('');
  const [activeSetlistId, setActiveSetlistId] = useState<string | null>(null);
  const [setlistModalProjectId, setSetlistModalProjectId] = useState<string | null>(null);
  const [showSetlistQuickCreate, setShowSetlistQuickCreate] = useState(false);
  const [setlistQuickName, setSetlistQuickName] = useState('');
  const [openProjMenuId, setOpenProjMenuId] = useState<string | null>(null);
  const [dragSetlistItem, setDragSetlistItem] = useState<{ setlistId: string; index: number } | null>(null);
  const [deleteConfirmProject, setDeleteConfirmProject] = useState<ProjectInfo | null>(null);
  const [isDeletingProject, setIsDeletingProject] = useState(false);
  const [shareModalProject, setShareModalProject] = useState<ProjectInfo | null>(null);
  const [shareFormat, setShareFormat] = useState<'musiscan' | 'musicxml' | 'midi' | 'scorePdf' | 'print'>('musiscan');
  const [shareOpts, setShareOpts] = useState({
    includePages: true,
    includeXml: true,
    includeAnnotations: true,
    includeBookmarks: true,
  });
  const [isSharingProject, setIsSharingProject] = useState(false);

  // Dedicated New-Scan multi-page staging queue (never mutates existing project or blocks between pages!)
  const [newScanTitle, setNewScanTitle] = useState('');
  const [stagedPages, setStagedPages] = useState<
    Array<{ id: string; file: File; previewUrl: string | null }>
  >([]);

  // Modals & Overlays
  const [cameraMode, setCameraMode] = useState<'new' | 'append' | null>(null);
  const [uiPrefs, setUiPrefs] = useState<UiPreferences>(() => loadUiPreferences());
  const [lightboxPageIdx, setLightboxPageIdx] = useState<number | null>(null);
  const [lightboxZoom, setLightboxZoom] = useState(1.0);
  const [showNewProjectForm, setShowNewProjectForm] = useState(false);
  const [justCreatedBlankId, setJustCreatedBlankId] = useState<string | null>(null);
  const [newScoreComposer, setNewScoreComposer] = useState('');
  const [newScoreInstrumentIdx, setNewScoreInstrumentIdx] = useState(0);
  const [newScoreGrandStaff, setNewScoreGrandStaff] = useState(true);
  const [newScoreClef, setNewScoreClef] = useState<'G2' | 'F4' | 'C3' | 'C4'>('G2');
  const [newScoreBeats, setNewScoreBeats] = useState(4);
  const [newScoreBeatType, setNewScoreBeatType] = useState(4);
  const [newScoreKeyFifths, setNewScoreKeyFifths] = useState(0);
  const [newScoreMeasures, setNewScoreMeasures] = useState(8);

  // Library Batch Selection & Actions
  const [batchMode, setBatchMode] = useState(false);
  const [batchSelectedIds, setBatchSelectedIds] = useState<string[]>([]);
  const [batchMoveFolder, setBatchMoveFolder] = useState('');
  const [batchDeleting, setBatchDeleting] = useState(false);

  // Library Folders (Verzeichnisse)
  const [libraryFolders, setLibraryFolders] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('musiscan_folders_v1');
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });
  const [projectFolders, setProjectFolders] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem('musiscan_project_folders_v1');
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });
  const [activeFolderFilter, setActiveFolderFilter] = useState<string>('__all__');
  const [showNewFolderForm, setShowNewFolderForm] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  // MIDI Settings & Learn in Design & System
  const [midiSupported, setMidiSupported] = useState(false);
  const [midiInputs, setMidiInputs] = useState<MidiPortInfo[]>([]);
  const [midiOutputs, setMidiOutputs] = useState<MidiPortInfo[]>([]);
  const [midiInId, setMidiInId] = useState(() => loadMidiPortSelection().inId);
  const [midiOutId, setMidiOutId] = useState(() => loadMidiPortSelection().outId);
  const [midiBindings, setMidiBindings] = useState<MidiBindingsMap>(() => loadMidiBindings());
  const [learningMidiAction, setLearningMidiAction] = useState<MidiAction | null>(null);
  const [exportingWav, setExportingWav] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  // Native offline recognition model manager state
  const [nativeModelStatus, setNativeModelStatus] = useState<NativeModelStatus | null>(null);
  const [downloadingModelMode, setDownloadingModelMode] = useState<'standard' | 'handwriting' | null>(null);
  const [modelDownloadPct, setModelDownloadPct] = useState<number>(0);
  const [modelDownloadMsg, setModelDownloadMsg] = useState<string | null>(null);
  const [modelDownloadError, setModelDownloadError] = useState<string | null>(null);

  // Library folder batch import & convert queue
  type BatchQueueItem = {
    id: string;
    folder: string;
    projectName: string;
    files: File[];
    selected: boolean;
    status: 'pending' | 'running' | 'done' | 'error';
    note?: string;
  };
  const [batchImportQueue, setBatchImportQueue] = useState<BatchQueueItem[] | null>(null);
  const [batchImportEngine, setBatchImportEngine] = useState<'handwriting' | 'standard' | 'none'>('handwriting');
  const [batchImportRunning, setBatchImportRunning] = useState(false);
  const [batchImportProgress, setBatchImportProgress] = useState<{
    projIdx: number;
    projTotal: number;
    label: string;
    percent: number;
  } | null>(null);
  const [batchImportSummary, setBatchImportSummary] = useState<string | null>(null);
  const batchCancelRef = useRef(false);
  const batchFolderInputRef = useRef<HTMLInputElement | null>(null);
  const [editingPage, setEditingPage] = useState<{
    projectId: string;
    page: PageInfo;
    blob: Blob;
  } | null>(null);
  const [pageEditorState, setPageEditorState] = useState<ImageCropEnhanceState>({
    cropMode: 'rect',
    rect: DEFAULT_RECT_CROP,
    quad: DEFAULT_QUAD_CORNERS,
    enhance: DEFAULT_ENHANCE,
  });
  const [savingPageEdit, setSavingPageEdit] = useState(false);
  const [editingPageHasBackup, setEditingPageHasBackup] = useState(false);
  const [backendUrlInput, setBackendUrlInput] = useState(getBackendOrigin());
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [busyPercent, setBusyPercent] = useState<number | null>(null);
  const [liveCv, setLiveCv] = useState<LiveCvState | null>(null);
  const [busyElapsedSec, setBusyElapsedSec] = useState(0);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [exitHintVisible, setExitHintVisible] = useState(false);

  const newScanFileInputRef = useRef<HTMLInputElement | null>(null);
  const appendFileInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const bundleImportInputRef = useRef<HTMLInputElement | null>(null);
  const lightboxBodyRef = useRef<HTMLDivElement | null>(null);

  usePinchZoom({
    ref: lightboxBodyRef,
    zoom: lightboxZoom,
    min: 0.6,
    max: 3.5,
    enabled: lightboxPageIdx !== null,
    onZoomChange: setLightboxZoom,
    rebindKey: lightboxPageIdx !== null,
  });
  const exitArmedUntilRef = useRef<number>(0);
  const exitHintTimerRef = useRef<number | null>(null);
  const browserExitingRef = useRef<boolean>(false);
  const backStateRef = useRef({
    activeOverlay,
    practiceDirty,
    cameraMode,
    editingPage,
    savingPageEdit,
    lightboxPageIdx,
    deleteConfirmProject,
    isDeletingProject,
    setlistModalProjectId,
  });

  useEffect(() => {
    backStateRef.current = {
      activeOverlay,
      practiceDirty,
      cameraMode,
      editingPage,
      savingPageEdit,
      lightboxPageIdx,
      deleteConfirmProject,
      isDeletingProject,
      setlistModalProjectId,
    };
  }, [
    activeOverlay,
    practiceDirty,
    cameraMode,
    editingPage,
    savingPageEdit,
    lightboxPageIdx,
    deleteConfirmProject,
    isDeletingProject,
    setlistModalProjectId,
  ]);

  const clearExitHint = useCallback(() => {
    exitArmedUntilRef.current = 0;
    setExitHintVisible(false);
    if (exitHintTimerRef.current !== null) {
      window.clearTimeout(exitHintTimerRef.current);
      exitHintTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (activeOverlay !== null) {
      clearExitHint();
    }
  }, [activeOverlay, clearExitHint]);

  useEffect(() => {
    return () => {
      if (exitHintTimerRef.current !== null) {
        window.clearTimeout(exitHintTimerRef.current);
        exitHintTimerRef.current = null;
      }
    };
  }, []);

  const handleBackAction = useCallback(
    (source: 'tauri' | 'browser'): 'handled' | 'exit' => {
      const s = backStateRef.current;
      if (s.cameraMode !== null) {
        setCameraMode(null);
        clearExitHint();
        return 'handled';
      }
      if (s.editingPage !== null) {
        if (!s.savingPageEdit) {
          setEditingPage(null);
          clearExitHint();
        }
        return 'handled';
      }
      if (s.lightboxPageIdx !== null) {
        setLightboxPageIdx(null);
        clearExitHint();
        return 'handled';
      }
      if (s.deleteConfirmProject !== null) {
        if (!s.isDeletingProject) {
          setDeleteConfirmProject(null);
          clearExitHint();
        }
        return 'handled';
      }
      if (s.setlistModalProjectId !== null) {
        setSetlistModalProjectId(null);
        clearExitHint();
        return 'handled';
      }
      if (s.activeOverlay !== null) {
        setActiveOverlay(null);
        clearExitHint();
        return 'handled';
      }
      if (typeof document !== 'undefined' && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
        clearExitHint();
        return 'handled';
      }

      if (s.practiceDirty) {
        if (!window.confirm('Es gibt ungespeicherte Änderungen an den Noten. Verwerfen?')) {
          clearExitHint();
          return 'handled';
        }
        setPracticeDirty(false);
        clearExitHint();
        return 'handled';
      }

      const now = Date.now();
      if (now < exitArmedUntilRef.current) {
        clearExitHint();
        if (source === 'tauri') {
          void import('@tauri-apps/api/app')
            .then(({ exit }) => exit(0))
            .catch(() => {});
        }
        return 'exit';
      }

      exitArmedUntilRef.current = now + 2200;
      setExitHintVisible(true);
      if (exitHintTimerRef.current !== null) {
        window.clearTimeout(exitHintTimerRef.current);
      }
      exitHintTimerRef.current = window.setTimeout(() => {
        exitArmedUntilRef.current = 0;
        setExitHintVisible(false);
        exitHintTimerRef.current = null;
      }, 2200);
      return 'handled';
    },
    [clearExitHint]
  );

  useEffect(() => {
    if (!isTauriNative()) return;
    let disposed = false;
    let unregister: (() => Promise<void>) | null = null;

    void import('@tauri-apps/api/app')
      .then(({ onBackButtonPress }) =>
        onBackButtonPress(() => {
          handleBackAction('tauri');
        })
      )
      .then((listener) => {
        if (disposed) {
          void listener.unregister();
        } else {
          unregister = () => listener.unregister();
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      if (unregister) {
        void unregister();
      }
    };
  }, [handleBackAction]);

  useEffect(() => {
    if (isTauriNative() || typeof window === 'undefined') return;
    const state = window.history.state as { musiscanBackGuard?: boolean } | null;
    if (!state?.musiscanBackGuard) {
      window.history.pushState({ musiscanBackGuard: true }, '');
    }

    const onPopState = () => {
      if (browserExitingRef.current) return;
      const res = handleBackAction('browser');
      if (res === 'exit') {
        browserExitingRef.current = true;
        window.history.back();
      } else {
        window.history.pushState({ musiscanBackGuard: true }, '');
      }
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [handleBackAction]);

  useEffect(() => {
    if (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)) {
      document.documentElement.classList.add('platform-android');
    }
  }, []);

  useEffect(() => {
    applyUiPreferences(uiPrefs);
    saveUiPreferences(uiPrefs);
  }, [uiPrefs]);

  useEffect(() => {
    if (!busyMessage) {
      setBusyElapsedSec(0);
      return;
    }
    const start = Date.now();
    const timer = window.setInterval(() => {
      setBusyElapsedSec(Math.floor((Date.now() - start) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [busyMessage !== null]);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const refreshTaxonomy = useCallback(async (useRemote: boolean) => {
    try {
      const tax = useRemote ? await api.getTaxonomy() : await localStore.getTaxonomy();
      setTaxonomy(tax);
    } catch {
      // ignore
    }
  }, []);

  const loadInitial = useCallback(async () => {
    setErrorBanner(null);
    const configuredOrigin = getBackendOrigin();
    const isLocalHost =
      !isTauriNative() &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

    if (configuredOrigin || isLocalHost) {
      try {
        const [caps, list, tax] = await Promise.all([
          api.getCapabilities(),
          api.listProjects(),
          api.getTaxonomy(),
        ]);
        const enriched = scoreLibraryStore.enrichProjects(list);
        setBackendConnected(true);
        setCapabilities(caps);
        setSelectedEngine(caps.recommended_engine);
        setProjects(enriched);
        setTaxonomy(tax);
        setActiveProject(enriched[0] ?? null);
        setSelectedPageId(enriched[0]?.pages[0]?.id ?? null);
        return;
      } catch {
        // Fallback to native / standalone mode
      }
    }

    setBackendConnected(false);
    const [localCaps, list, tax] = await Promise.all([
      localStore.getCapabilitiesAsync(),
      localStore.listProjects(),
      localStore.getTaxonomy(),
    ]);
    const enriched = scoreLibraryStore.enrichProjects(list);
    setCapabilities(localCaps);
    setSelectedEngine(localCaps.recommended_engine);
    setProjects(enriched);
    setTaxonomy(tax);
    setActiveProject(enriched[0] ?? null);
    setSelectedPageId(enriched[0]?.pages[0]?.id ?? null);
  }, []);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  const selectedPage =
    activeProject?.pages.find((p) => p.id === selectedPageId) ?? activeProject?.pages[0] ?? null;

  useEffect(() => {
    setBookmarks(activeProject ? scoreLibraryStore.getBookmarks(activeProject.id) : []);
    setNewBookmarkTitle('');
    setNewBookmarkPage(1);
    setSelectingPages(false);
    setSelectedPageIds([]);
  }, [activeProject?.id]);

  const activeProjectId = activeProject?.id ?? null;
  const activeProjectUpdatedAt = activeProject?.updated_at ?? '';
  const activeHasMergedXml = Boolean(activeProject?.has_merged_musicxml);
  const activeHasMergedMidi = Boolean(activeProject?.has_merged_midi);
  const activePagesSig = useMemo(
    () =>
      activeProject
        ? activeProject.pages
            .map((p) => `${p.id}:${p.status}:${p.has_musicxml ? 1 : 0}:${p.has_midi ? 1 : 0}`)
            .join('|')
        : '',
    [activeProject]
  );

  useEffect(() => {
    let cancelled = false;
    const targetProject = activeProject;
    const resolveUrls = async () => {
      if (!targetProject) {
        localStore.setProtectedProjectId(null);
        setPageImageUrls({});
        setPageImageUrlsProjectId(null);
        setActiveUrls({
          projectId: null,
          mergedXml: null,
          mergedMidi: null,
          pageXml: null,
          pageMidi: null,
        });
        return;
      }

      const pid = targetProject.id;
      localStore.setProtectedProjectId(pid);

      if (backendConnected) {
        const imgs: Record<string, string> = {};
        for (const p of targetProject.pages) {
          imgs[p.id] = api.pageImageUrl(pid, p.id);
        }
        if (cancelled) return;
        setPageImageUrls(imgs);
        setPageImageUrlsProjectId(pid);
        setActiveUrls({
          projectId: pid,
          mergedXml: targetProject.has_merged_musicxml ? api.mergedMusicXmlUrl(pid) : null,
          mergedMidi: targetProject.has_merged_midi ? api.mergedMidiUrl(pid) : null,
          pageXml: selectedPage?.has_musicxml ? api.pageMusicXmlUrl(pid, selectedPage.id) : null,
          pageMidi: selectedPage?.has_midi ? api.pageMidiUrl(pid, selectedPage.id) : null,
        });
        return;
      }

      // Phase 1: Resolve MusicXML, MIDI, and ONLY immediate visible page(s) in parallel for instant open
      const allPageIds = targetProject.pages.map((p) => p.id);
      const priorityIds = Array.from(
        new Set(
          [
            targetProject.pages[
              Math.min(practiceStartPageIdx, Math.max(0, targetProject.pages.length - 1))
            ]?.id,
            targetProject.pages[0]?.id,
            selectedPage?.id,
          ].filter((id): id is string => Boolean(id))
        )
      );
      const prioritySet = new Set(priorityIds);
      const restIds = allPageIds.filter((id) => !prioritySet.has(id));

      const [mergedXml, mergedMidi, pageXml, pageMidi, initialImgs] = await Promise.all([
        targetProject.has_merged_musicxml
          ? localStore.getMergedMusicXmlUrl(pid)
          : Promise.resolve(null),
        targetProject.has_merged_midi
          ? localStore.getMergedMidiUrl(pid)
          : Promise.resolve(null),
        selectedPage?.has_musicxml
          ? localStore.getPageMusicXmlUrl(pid, selectedPage.id)
          : Promise.resolve(null),
        selectedPage?.has_midi
          ? localStore.getPageMidiUrl(pid, selectedPage.id)
          : Promise.resolve(null),
        priorityIds.length > 0
          ? localStore.getPageImageUrlsBatch(pid, priorityIds, 4)
          : Promise.resolve({} as Record<string, string>),
      ]);
      if (cancelled) return;

      setPageImageUrls(initialImgs);
      setPageImageUrlsProjectId(pid);
      setActiveUrls({
        projectId: pid,
        mergedXml,
        mergedMidi,
        pageXml,
        pageMidi,
      });

      // Phase 2: Progressively load remaining scan pages in parallel chunks without blocking UI
      const chunkSize = 6;
      for (let i = 0; i < restIds.length; i += chunkSize) {
        if (cancelled) return;
        const slice = restIds.slice(i, i + chunkSize);
        const batch = await localStore.getPageImageUrlsBatch(pid, slice, chunkSize);
        if (cancelled) return;
        if (Object.keys(batch).length > 0) {
          setPageImageUrls((prev) => ({ ...prev, ...batch }));
        }
      }
    };
    void resolveUrls();
    return () => {
      cancelled = true;
    };
  }, [
    activeProjectId,
    activeProjectUpdatedAt,
    activeHasMergedXml,
    activeHasMergedMidi,
    activePagesSig,
    selectedPage?.id,
    practiceStartPageIdx,
    backendConnected,
  ]);

  const handleSaveBackendUrl = (e: React.FormEvent) => {
    e.preventDefault();
    setBackendOrigin(backendUrlInput);
    setActiveOverlay(null);
    void loadInitial();
  };

  const syncProject = (raw: ProjectInfo) => {
    const updated = scoreLibraryStore.enrichProjects([raw])[0];
    setActiveProject(updated);
    setProjects((prev) => {
      const exists = prev.some((p) => p.id === updated.id);
      if (!exists) return [updated, ...prev];
      return prev.map((p) => (p.id === updated.id ? updated : p));
    });
  };

  const toggleFavorite = (proj: ProjectInfo) => {
    const nextFav = !proj.favorite;
    scoreLibraryStore.saveProjectMeta(proj.id, { favorite: nextFav });
    setProjects((prev) => prev.map((p) => (p.id === proj.id ? { ...p, favorite: nextFav } : p)));
    if (activeProject?.id === proj.id) {
      setActiveProject((prev) => (prev ? { ...prev, favorite: nextFav } : null));
    }
  };

  const handleCreateSetlist = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSetlistName.trim()) return;
    setSetlists(scoreLibraryStore.createSetlist(newSetlistName));
    setNewSetlistName('');
  };

  const startSetlistPractice = (sl: SetlistInfo, startProjectId?: string) => {
    const validIds = sl.project_ids.filter((id) => projects.some((p) => p.id === id));
    if (validIds.length === 0) return;
    const firstId = startProjectId && validIds.includes(startProjectId) ? startProjectId : validIds[0];
    const target = projects.find((p) => p.id === firstId);
    if (!target) return;
    setActiveSetlistId(sl.id);
    openProjectOverlay(target, null);
  };

  const handleSaveCorrectedMusicXml = async (xmlText: string) => {
    if (!activeProject || backendConnected) return;
    const updated = await localStore.updateProjectMusicXml(activeProject.id, xmlText);
    syncProject(updated);
  };

  const openPageImageEditor = async (page: PageInfo) => {
    if (!activeProject || backendConnected) return;
    setErrorBanner(null);
    try {
      let blob = await localStore.getPageImageBlob(activeProject.id, page.id);
      if (!blob && pageImageUrls[page.id]) {
        const res = await fetch(pageImageUrls[page.id]);
        blob = await res.blob();
      }
      if (!blob) {
        throw new Error('Originalbild der Seite konnte nicht geladen werden.');
      }
      const hasBackup = await localStore.hasOriginalPageBackup(activeProject.id, page.id);
      setEditingPageHasBackup(hasBackup);
      setPageEditorState({
        cropMode: 'none',
        rect: DEFAULT_RECT_CROP,
        quad: DEFAULT_QUAD_CORNERS,
        enhance: DEFAULT_ENHANCE,
      });
      setEditingPage({ projectId: activeProject.id, page, blob });
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Bildeditor konnte nicht geöffnet werden.'
      );
    }
  };

  const handleRestoreOriginalPage = async () => {
    if (!editingPage || savingPageEdit) return;
    setSavingPageEdit(true);
    setErrorBanner(null);
    try {
      const updated = await localStore.restoreOriginalPageImage(
        editingPage.projectId,
        editingPage.page.id
      );
      syncProject(updated);
      const origBlob = await localStore.getPageImageBlob(
        editingPage.projectId,
        editingPage.page.id
      );
      if (origBlob) {
        setEditingPage((prev) => (prev ? { ...prev, blob: origBlob } : null));
      }
      scoreLibraryStore.savePageTransform(editingPage.projectId, editingPage.page.id, null);
      setEditingPageHasBackup(false);
      setPageEditorState({
        cropMode: 'none',
        rect: DEFAULT_RECT_CROP,
        quad: DEFAULT_QUAD_CORNERS,
        enhance: DEFAULT_ENHANCE,
      });
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Originalbild konnte nicht wiederhergestellt werden.'
      );
    } finally {
      setSavingPageEdit(false);
    }
  };

  const savePageImageEdit = async (reRecognize: boolean) => {
    if (!editingPage || savingPageEdit) return;
    setSavingPageEdit(true);
    setErrorBanner(null);
    try {
      const nextBlob = await processPageImageBlob(editingPage.blob, pageEditorState);
      if (editingPage.projectId === '__staged__') {
        const stagedId = editingPage.page.id;
        const editedFile = new File([nextBlob], editingPage.page.filename, {
          type: nextBlob.type || 'image/jpeg',
        });
        const newPreview = URL.createObjectURL(nextBlob);
        setStagedPages((prev) =>
          prev.map((sp) => {
            if (sp.id !== stagedId) return sp;
            if (sp.previewUrl) URL.revokeObjectURL(sp.previewUrl);
            return { ...sp, file: editedFile, previewUrl: newPreview };
          })
        );
        setEditingPage(null);
        return;
      }
      const updated = await localStore.replacePageImage(
        editingPage.projectId,
        editingPage.page.id,
        nextBlob
      );
      syncProject(updated);
      scoreLibraryStore.savePageTransform(editingPage.projectId, editingPage.page.id, {
        cropMode: pageEditorState.cropMode,
        ...(pageEditorState.cropMode === 'rect' ? { rect: pageEditorState.rect } : {}),
        ...(pageEditorState.cropMode === 'quad' ? { quad: pageEditorState.quad } : {}),
        updatedAt: new Date().toISOString(),
      });
      const updatedPage = updated.pages.find((p) => p.id === editingPage.page.id);
      setEditingPage(null);
      if (reRecognize && updatedPage) {
        await handleRecognizeSingle(updatedPage);
      }
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Zugeschnittenes Bild konnte nicht gespeichert werden.'
      );
    } finally {
      setSavingPageEdit(false);
    }
  };

  const openStagedImageEditor = (sp: { id: string; file: File; previewUrl: string | null }) => {
    setErrorBanner(null);
    setEditingPageHasBackup(false);
    setPageEditorState({
      cropMode: 'none',
      rect: DEFAULT_RECT_CROP,
      quad: DEFAULT_QUAD_CORNERS,
      enhance: DEFAULT_ENHANCE,
    });
    setEditingPage({
      projectId: '__staged__',
      page: {
        id: sp.id,
        filename: sp.file.name,
        order: 0,
        status: 'pending',
        engine_used: null,
        error_message: null,
        duration_sec: null,
        note_count: 0,
        measure_count: 0,
        has_musicxml: false,
        has_midi: false,
        width: 0,
        height: 0,
        created_at: new Date().toISOString(),
      },
      blob: sp.file,
    });
  };

  const refreshSystemMidiPorts = useCallback(async () => {
    const res = await requestMidiPorts();
    setMidiSupported(res.supported);
    setMidiInputs(res.inputs);
    setMidiOutputs(res.outputs);
  }, []);

  useEffect(() => {
    if (activeOverlay === 'theme') {
      void refreshSystemMidiPorts();
    }
  }, [activeOverlay, refreshSystemMidiPorts]);

  useEffect(() => {
    if (activeOverlay !== 'theme' || !midiInId || !learningMidiAction) {
      return;
    }
    return subscribeMidiInput(midiInId, (ev: MidiEvent) => {
      if ((ev.type === 'cc' && ev.data2 >= 64) || ev.type === 'pc' || ev.type === 'noteon') {
        const nextMap: MidiBindingsMap = {
          ...midiBindings,
          [learningMidiAction]: { type: ev.type, data1: ev.data1, channel: ev.channel },
        };
        setMidiBindings(nextMap);
        saveMidiBindings(nextMap);
        window.dispatchEvent(new CustomEvent('musiscan:midi-changed'));
        setLearningMidiAction(null);
      }
    });
  }, [activeOverlay, midiInId, learningMidiAction, midiBindings]);

  const handleCreateFolder = (e?: React.FormEvent) => {
    e?.preventDefault();
    const clean = newFolderName.trim();
    if (!clean) return;
    if (!libraryFolders.includes(clean)) {
      const next = [...libraryFolders, clean];
      setLibraryFolders(next);
      try {
        localStorage.setItem('musiscan_folders_v1', JSON.stringify(next));
      } catch {
        // ignore
      }
    }
    setActiveFolderFilter(clean);
    setNewFolderName('');
    setShowNewFolderForm(false);
  };

  const handleAssignProjectFolder = (projId: string, folder: string) => {
    setProjectFolders((prev) => {
      const next = { ...prev };
      if (!folder) delete next[projId];
      else next[projId] = folder;
      try {
        localStorage.setItem('musiscan_project_folders_v1', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleDeleteFolder = (folder: string) => {
    const nextFolders = libraryFolders.filter((f) => f !== folder);
    setLibraryFolders(nextFolders);
    setProjectFolders((prev) => {
      const next = { ...prev };
      for (const pid of Object.keys(next)) {
        if (next[pid] === folder) delete next[pid];
      }
      try {
        localStorage.setItem('musiscan_project_folders_v1', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
    try {
      localStorage.setItem('musiscan_folders_v1', JSON.stringify(nextFolders));
    } catch {
      // ignore
    }
    if (activeFolderFilter === folder) setActiveFolderFilter('__all__');
  };

  const handleExportProjectWav = async (proj: ProjectInfo) => {
    if (!activeUrls.mergedXml || exportingWav) return;
    setExportingWav(true);
    setErrorBanner(null);
    try {
      const rawXml = await api.fetchText(activeUrls.mergedXml);
      const parsed = parseMusicXmlForPlayback(rawXml);
      if (parsed.steps.length === 0) {
        throw new Error('Keine abspielbaren Noten für WAV-Export gefunden.');
      }
      const gains = new Map<number, number>();
      parsed.tracks.forEach((tr) => gains.set(tr.staffKey, 1.0));
      const wavBlob = await renderPracticeWavBlob(parsed.steps, parsed.detectedBpm || 100, gains, {
        metronome: false,
        beatsPerMeasure: 4,
      });
      const url = URL.createObjectURL(wavBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${proj.name.replace(/[^\w\däöüÄÖÜß-]+/g, '_')}_Audio.wav`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'WAV-Export fehlgeschlagen.');
    } finally {
      setExportingWav(false);
    }
  };

  useEffect(() => {
    if (activeOverlay === 'theme' && isTauriNative()) {
      void getTauriModelStatus().then((st) => {
        if (st) setNativeModelStatus(st);
      });
    }
  }, [activeOverlay]);

  const handleDownloadNativeModel = async (mode: 'standard' | 'handwriting') => {
    if (downloadingModelMode) return;
    setDownloadingModelMode(mode);
    setModelDownloadError(null);
    setModelDownloadPct(5);
    setModelDownloadMsg(
      mode === 'handwriting'
        ? 'Starte Download: Handschrift-Paket v7 (+ SegNet-HW v2)…'
        : 'Starte Download: Drucknoten-Paket…'
    );
    try {
      const updated = await downloadTauriModels(mode, (ev) => {
        setModelDownloadPct(ev.percent);
        setModelDownloadMsg(ev.step);
      });
      setNativeModelStatus(updated);
      setModelDownloadPct(100);
      setModelDownloadMsg(
        mode === 'handwriting'
          ? 'Handschrift-Paket v7 erfolgreich installiert!'
          : 'Drucknoten-Paket erfolgreich installiert!'
      );
    } catch (err) {
      setModelDownloadError(err instanceof Error ? err.message : 'Download fehlgeschlagen.');
      setModelDownloadMsg(null);
    } finally {
      setDownloadingModelMode(null);
    }
  };

  const handleExportScorePdf = async (proj: ProjectInfo) => {
    if (exportingPdf) return;
    setExportingPdf(true);
    setErrorBanner(null);
    setBusyMessage('Partitur-PDF wird erzeugt…');
    try {
      const xmlText = backendConnected
        ? proj.has_merged_musicxml
          ? await api.fetchText(api.mergedMusicXmlUrl(proj.id))
          : null
        : await localStore.getMergedMusicXmlText(proj.id);
      if (!xmlText) throw new Error('Dieses Projekt enthält noch keine MusicXML-Daten.');
      const pdfBlob = await exportScoreToPdfBlob({
        xmlText,
        title: proj.name,
        composer: proj.artist || undefined,
      });
      const safeName = proj.name.replace(/[^\w\däöüÄÖÜß-]+/g, '_');
      await downloadOrSharePdfBlob(pdfBlob, `${safeName}_Partitur.pdf`, proj.name);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'PDF-Export fehlgeschlagen.');
    } finally {
      setExportingPdf(false);
      setBusyMessage(null);
    }
  };

  useEffect(() => {
    const el = batchFolderInputRef.current;
    if (el) {
      el.setAttribute('webkitdirectory', '');
      el.setAttribute('directory', '');
    }
  }, []);

  const handleBatchFolderSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawFiles = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (rawFiles.length === 0) return;

    const validExt = /\.(png|jpe?g|webp|bmp|tiff?|pdf)$/i;
    const supported = rawFiles.filter(
      (f) => f.type.startsWith('image/') || f.type === 'application/pdf' || validExt.test(f.name)
    );
    if (supported.length === 0) {
      setErrorBanner('Keine unterstützten Bild- oder PDF-Dateien im gewählten Ordner gefunden.');
      return;
    }

    const groups = new Map<string, { folder: string; projectName: string; files: File[] }>();
    for (const file of supported) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
      const parts = rel.split('/').filter(Boolean);
      let folder = '';
      let projectName = 'Batch-Import';
      if (parts.length === 2) {
        projectName = parts[0];
      } else if (parts.length === 3) {
        folder = parts[0];
        projectName = parts[1];
      } else if (parts.length >= 4) {
        folder = parts[parts.length - 3];
        projectName = parts[parts.length - 2];
      }
      const key = `${folder}::${projectName}`;
      const existing = groups.get(key);
      if (existing) {
        existing.files.push(file);
      } else {
        groups.set(key, { folder, projectName, files: [file] });
      }
    }

    const items: BatchQueueItem[] = Array.from(groups.values())
      .map((g, idx) => ({
        id: `batch-${Date.now()}-${idx}`,
        folder: g.folder,
        projectName: g.projectName,
        files: g.files.sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
        ),
        selected: true,
        status: 'pending' as const,
      }))
      .sort((a, b) =>
        `${a.folder}/${a.projectName}`.localeCompare(`${b.folder}/${b.projectName}`, undefined, {
          numeric: true,
          sensitivity: 'base',
        })
      );

    batchCancelRef.current = false;
    setBatchImportSummary(null);
    setBatchImportProgress(null);
    setBatchImportQueue(items);
  };

  const handleRunBatchImport = async () => {
    if (!batchImportQueue || batchImportRunning) return;
    const targets = batchImportQueue.filter((it) => it.selected);
    if (targets.length === 0) return;

    batchCancelRef.current = false;
    setBatchImportRunning(true);
    setBatchImportSummary(null);
    setErrorBanner(null);

    let okCount = 0;
    let errCount = 0;
    let lastProject: ProjectInfo | null = null;
    const updatedFolders = [...libraryFolders];
    const nextProjectFolders = { ...projectFolders };

    for (let i = 0; i < targets.length; i++) {
      if (batchCancelRef.current) break;
      const item = targets[i];
      setBatchImportQueue((prev) =>
        prev ? prev.map((q) => (q.id === item.id ? { ...q, status: 'running', note: 'Importiere…' } : q)) : prev
      );
      setBatchImportProgress({
        projIdx: i + 1,
        projTotal: targets.length,
        label: `${item.projectName} · Lade ${item.files.length} Datei(en)…`,
        percent: Math.round((i / targets.length) * 100),
      });

      try {
        const created = backendConnected
          ? await api.createProject(item.projectName, {
              source_type: 'import',
              genre: item.folder || '',
            })
          : await localStore.createProject(item.projectName, {
              source_type: 'import',
              genre: item.folder || '',
            });

        if (item.folder) {
          if (!updatedFolders.includes(item.folder)) {
            updatedFolders.push(item.folder);
          }
          nextProjectFolders[created.id] = item.folder;
        }

        const withPages = backendConnected
          ? await api.uploadPages(created.id, item.files)
          : await localStore.uploadPages(created.id, item.files);
        lastProject = withPages;
        syncProject(withPages);

        if (batchCancelRef.current) {
          setBatchImportQueue((prev) =>
            prev ? prev.map((q) => (q.id === item.id ? { ...q, status: 'done', note: 'Importiert (abgebrochen)' } : q)) : prev
          );
          okCount++;
          break;
        }

        if (batchImportEngine !== 'none' && withPages.pages.length > 0) {
          setBatchImportQueue((prev) =>
            prev ? prev.map((q) => (q.id === item.id ? { ...q, note: 'Erkennung läuft…' } : q)) : prev
          );
          const recognized = backendConnected
            ? await api.recognizeProjectStream(withPages.id, batchImportEngine, false, (pct, step) => {
                setBatchImportProgress({
                  projIdx: i + 1,
                  projTotal: targets.length,
                  label: `${item.projectName} · ${step}`,
                  percent: Math.round(((i + pct / 100) / targets.length) * 100),
                });
              })
            : await localStore.recognizeProject(
                withPages.id,
                batchImportEngine,
                false,
                (msg) => {
                  const m = msg.match(/(\d+)\s*%/);
                  const pct = m ? parseInt(m[1], 10) : 50;
                  setBatchImportProgress({
                    projIdx: i + 1,
                    projTotal: targets.length,
                    label: `${item.projectName} · ${msg}`,
                    percent: Math.round(((i + pct / 100) / targets.length) * 100),
                  });
                }
              );
          lastProject = recognized;
          syncProject(recognized);
        }

        okCount++;
        setBatchImportQueue((prev) =>
          prev
            ? prev.map((q) =>
                q.id === item.id
                  ? {
                      ...q,
                      status: 'done',
                      note:
                        batchImportEngine === 'none'
                          ? `${withPages.pages.length} Seite(n) importiert`
                          : 'Erkannt',
                    }
                  : q
              )
            : prev
        );
      } catch (err) {
        errCount++;
        const msg = err instanceof Error ? err.message : 'Fehler';
        setBatchImportQueue((prev) =>
          prev ? prev.map((q) => (q.id === item.id ? { ...q, status: 'error', note: msg } : q)) : prev
        );
      }
    }

    setLibraryFolders(updatedFolders);
    setProjectFolders(nextProjectFolders);
    try {
      localStorage.setItem('musiscan_folders_v1', JSON.stringify(updatedFolders));
      localStorage.setItem('musiscan_project_folders_v1', JSON.stringify(nextProjectFolders));
    } catch {
      // ignore
    }
    if (lastProject) {
      setSelectedPageId(lastProject.pages[0]?.id ?? null);
    }
    void refreshTaxonomy(backendConnected);
    setBatchImportRunning(false);
    setBatchImportProgress({
      projIdx: targets.length,
      projTotal: targets.length,
      label: batchCancelRef.current ? 'Abgebrochen' : 'Fertig',
      percent: 100,
    });
    setBatchImportSummary(
      batchCancelRef.current
        ? `Abgebrochen · ${okCount} abgeschlossen, ${errCount} Fehler`
        : `Fertig · ${okCount} erfolgreich${errCount > 0 ? `, ${errCount} mit Fehler` : ''}`
    );
  };

  const handleExportSetlistPdf = async (sl: SetlistInfo) => {
    const slProjs = sl.project_ids
      .map((id) => projects.find((p) => p.id === id))
      .filter((p): p is ProjectInfo => !!p);
    if (slProjs.length === 0) return;
    setErrorBanner(null);
    setBusyMessage(`Sammel-PDF „${sl.name}“ wird erstellt…`);
    try {
      const entries = await Promise.all(
        slProjs.map(async (p) => {
          const ov = sl.item_overrides?.[p.id];
          const xmlText = backendConnected
            ? p.has_merged_musicxml
              ? await api.fetchText(api.mergedMusicXmlUrl(p.id)).catch(() => undefined)
              : undefined
            : (await localStore.getMergedMusicXmlText(p.id)) || undefined;
          let imageDataUrls: string[] | undefined;
          if (!xmlText && p.pages.length > 0) {
            const urls: string[] = [];
            for (const pg of p.pages) {
              const u = backendConnected
                ? api.pageImageUrl(p.id, pg.id)
                : await localStore.getPageImageUrl(p.id, pg.id);
              if (u) urls.push(u);
            }
            imageDataUrls = urls;
          }
          return {
            title: p.name,
            composer: p.artist || undefined,
            xmlText,
            imageDataUrls,
            transposeSemitones: ov?.transposeSemitones,
            capo: ov?.capo,
            bpm: ov?.bpm,
          };
        })
      );
      const blob = await exportSetlistCombinedPdf(sl.name, entries, (i, total, label) => {
        setBusyMessage(`Sammel-PDF (${i}/${total}): ${label}…`);
      });
      await downloadOrSharePdfBlob(
        blob,
        `${sl.name.replace(/[^\w\däöüÄÖÜß-]+/g, '_')}_Setlist.pdf`,
        sl.name
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Sammel-PDF konnte nicht erstellt werden.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleExportSetlistBundle = async (sl: SetlistInfo) => {
    const slProjs = sl.project_ids
      .map((id) => projects.find((p) => p.id === id))
      .filter((p): p is ProjectInfo => !!p);
    if (slProjs.length === 0) return;
    setErrorBanner(null);
    try {
      const items = await Promise.all(
        slProjs.map(async (p) => {
          const musicxml = backendConnected
            ? p.has_merged_musicxml
              ? await api.fetchText(api.mergedMusicXmlUrl(p.id)).catch(() => null)
              : null
            : await localStore.getMergedMusicXmlText(p.id);
          return {
            name: p.name,
            artist: p.artist,
            genre: p.genre,
            tags: p.tags,
            musical_key: p.musical_key,
            difficulty: p.difficulty,
            notes: p.notes,
            voice_label: p.voice_label,
            annotations: scoreLibraryStore.getAnnotations(p.id),
            musicxml,
          };
        })
      );
      const json = serializeSetlistBundle({
        format: 'musiscan-bundle',
        version: 1,
        exported_at: new Date().toISOString(),
        setlist_name: sl.name,
        items,
      });
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${sl.name.replace(/[^\w\däöüÄÖÜß-]+/g, '_')}.musiscan.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Konzertmappe konnte nicht exportiert werden.');
    }
  };

  const handleImportSetlistBundle = async (file: File) => {
    setErrorBanner(null);
    setBusyMessage('Importiere Konzertmappe…');
    try {
      const text = await file.text();
      const bundle = parseSetlistBundle(text);
      const importedIds: string[] = [];
      for (const item of bundle.items) {
        const existing = projects.find(
          (p) =>
            p.name.toLowerCase() === item.name.toLowerCase() &&
            p.artist.toLowerCase() === (item.artist || '').toLowerCase() &&
            (p.voice_label || '').toLowerCase() === (item.voice_label || '').toLowerCase()
        );
        let targetId: string | null = existing?.id ?? null;
        if (!targetId && item.musicxml) {
          const created = await localStore.importMusicXmlText(item.musicxml, {
            name: item.name,
            artist: item.artist,
            genre: item.genre,
            tags: item.tags,
          });
          targetId = created.id;
        }
        if (targetId) {
          scoreLibraryStore.saveProjectMeta(targetId, {
            musical_key: item.musical_key,
            difficulty: item.difficulty,
            notes: item.notes,
            voice_label: item.voice_label,
          });
          if (Array.isArray(item.annotations) && item.annotations.length > 0) {
            scoreLibraryStore.saveAnnotations(targetId, item.annotations);
          }
          importedIds.push(targetId);
        }
      }
      setSetlists(scoreLibraryStore.upsertSetlist(bundle.setlist_name, importedIds));
      const all = await localStore.listProjects();
      setProjects(scoreLibraryStore.enrichProjects(all));
      setGroupBy('setlist');
      void refreshTaxonomy(backendConnected);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Konzertmappe konnte nicht importiert werden.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleInstallPwa = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const res = await installPrompt.userChoice;
    if (res.outcome === 'accepted') setInstallPrompt(null);
  };

  const handleCreateBlankScore = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const title = newProjectName.trim() || `Partitur ${projects.length + 1}`;
    const tpl = BLANK_SCORE_TEMPLATES[newScoreInstrumentIdx] ?? BLANK_SCORE_TEMPLATES[0];
    const firstPart = tpl.parts[0];
    const firstClef = firstPart.staves[0] ?? 'G2';
    const clefSign = (firstClef[0] || 'G') as 'G' | 'F' | 'C';
    const clefLine = parseInt(firstClef.slice(1), 10) || 2;
    const xmlText = createBlankMusicXml({
      title,
      composer: newScoreComposer.trim() || undefined,
      instrumentName: firstPart.name,
      midiProgram: firstPart.midiProgram,
      isGrandStaff: tpl.parts.length === 1 && firstPart.staves.length === 2,
      clefSign,
      clefLine,
      beats: newScoreBeats,
      beatType: newScoreBeatType,
      keyFifths: newScoreKeyFifths,
      measuresCount: Math.max(4, newScoreMeasures),
      parts: tpl.parts,
      groupSymbol: tpl.groupSymbol,
      leadSheetLayout: tpl.leadSheetLayout,
      slashNotation: tpl.slashNotation,
    });

    setErrorBanner(null);
    setBusyMessage('Leeres Notenblatt wird erstellt…');
    try {
      let created: ProjectInfo;
      if (backendConnected) {
        const base = await api.createProject(title);
        const xmlFile = new File([xmlText], `${title.replace(/[^\w\d-]+/g, '_')}.musicxml`, {
          type: 'application/vnd.recordare.musicxml+xml',
        });
        created = await api.importScore(base.id, xmlFile);
      } else {
        created = await localStore.importMusicXmlText(xmlText, {
          name: title,
          artist: newScoreComposer.trim() || undefined,
        });
      }
      syncProject(created);
      setActiveProject(created);
      setJustCreatedBlankId(created.id);
      setNewProjectName('');
      setNewScoreComposer('');
      setShowNewProjectForm(false);
      setSelectedPageId(null);
      setActiveOverlay(null);
      void refreshTaxonomy(backendConnected);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Partitur konnte nicht erstellt werden.');
    } finally {
      setBusyMessage(null);
    }
  };

  const toggleBatchSelect = (id: string) => {
    setBatchSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleBatchMoveToFolder = () => {
    if (batchSelectedIds.length === 0) return;
    setProjectFolders((prev) => {
      const next = { ...prev };
      for (const id of batchSelectedIds) {
        if (!batchMoveFolder) delete next[id];
        else next[id] = batchMoveFolder;
      }
      try {
        localStorage.setItem('musiscan_project_folders_v1', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
    setBatchSelectedIds([]);
  };

  const handleBatchShareExport = async () => {
    const selected = projects.filter((p) => batchSelectedIds.includes(p.id));
    if (selected.length === 0) return;
    if (selected.length === 1) {
      await handleExportProjectArchive(selected[0]);
      return;
    }
    setErrorBanner(null);
    setBusyMessage(`Exportiere ${selected.length} Projekte…`);
    try {
      const items = await Promise.all(
        selected.map(async (p) => {
          const musicxml = backendConnected
            ? p.has_merged_musicxml
              ? await api.fetchText(api.mergedMusicXmlUrl(p.id)).catch(() => null)
              : null
            : await localStore.getMergedMusicXmlText(p.id);
          return {
            name: p.name,
            artist: p.artist,
            genre: p.genre,
            tags: p.tags,
            musical_key: p.musical_key,
            difficulty: p.difficulty,
            notes: p.notes,
            voice_label: p.voice_label,
            annotations: scoreLibraryStore.getAnnotations(p.id),
            musicxml,
          };
        })
      );
      const json = serializeSetlistBundle({
        format: 'musiscan-bundle',
        version: 1,
        exported_at: new Date().toISOString(),
        setlist_name: `Auswahl_${selected.length}_Stuecke`,
        items,
      });
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `MusiScan_Auswahl_${selected.length}.musiscan.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Batch-Export fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleBatchDelete = async () => {
    if (batchSelectedIds.length === 0 || batchDeleting) return;
    if (!window.confirm(`${batchSelectedIds.length} ausgewählte Projekte wirklich löschen?`)) return;
    setBatchDeleting(true);
    setErrorBanner(null);
    try {
      for (const id of batchSelectedIds) {
        if (backendConnected) await api.deleteProject(id);
        else await localStore.deleteProject(id);
        setSetlists(scoreLibraryStore.removeProjectReferences(id));
      }
      const deletedSet = new Set(batchSelectedIds);
      const remaining = projects.filter((p) => !deletedSet.has(p.id));
      setProjects(remaining);
      if (activeProject && deletedSet.has(activeProject.id)) {
        setActiveProject(remaining[0] ?? null);
        setSelectedPageId(remaining[0]?.pages[0]?.id ?? null);
      }
      setBatchSelectedIds([]);
      setBatchMode(false);
      void refreshTaxonomy(backendConnected);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Batch-Löschen fehlgeschlagen.');
    } finally {
      setBatchDeleting(false);
    }
  };

  const requestDeleteProject = (proj: ProjectInfo) => {
    setDeleteConfirmProject(proj);
  };

  const confirmDeleteProject = async () => {
    if (!deleteConfirmProject || isDeletingProject) return;
    const projectId = deleteConfirmProject.id;
    setIsDeletingProject(true);
    setErrorBanner(null);
    try {
      if (backendConnected) await api.deleteProject(projectId);
      else await localStore.deleteProject(projectId);
      setSetlists(scoreLibraryStore.removeProjectReferences(projectId));
      const remaining = projects.filter((p) => p.id !== projectId);
      setProjects(remaining);
      if (activeProject?.id === projectId) {
        setActiveProject(remaining[0] ?? null);
        setSelectedPageId(remaining[0]?.pages[0]?.id ?? null);
        if (remaining.length === 0) {
          setActiveOverlay(null);
        } else if (activeOverlay === 'detail') {
          setActiveOverlay('library');
        }
      }
      setDeleteConfirmProject(null);
      void refreshTaxonomy(backendConnected);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Löschen fehlgeschlagen.');
    } finally {
      setIsDeletingProject(false);
    }
  };

  const mergeCvProgress = useCallback((ev: OmrCvProgress) => {
    setBusyPercent(ev.percent);
    setBusyMessage(ev.step);
    setLiveCv((prev) => {
      const isNewPage =
        ev.pageIndex !== undefined && prev?.pageIndex !== undefined && ev.pageIndex !== prev.pageIndex;
      return {
        percent: ev.percent,
        step: ev.step,
        stage: ev.stage ?? prev?.stage,
        previewDataUrl: ev.preview_data_url ?? (isNewPage ? null : prev?.previewDataUrl ?? null),
        systems: ev.systems ?? (isNewPage ? [] : prev?.systems ?? []),
        activeSystem:
          ev.active_system !== undefined
            ? ev.active_system
            : isNewPage
              ? null
              : prev?.activeSystem ?? null,
        completedSystems:
          ev.completed_systems !== undefined
            ? ev.completed_systems
            : isNewPage
              ? 0
              : prev?.completedSystems ?? 0,
        symbolsFound:
          ev.symbols_found !== undefined
            ? ev.symbols_found
            : isNewPage
              ? 0
              : prev?.symbolsFound ?? 0,
        pageIndex: ev.pageIndex ?? prev?.pageIndex,
        pageTotal: ev.pageTotal ?? prev?.pageTotal,
        pageFilename: ev.pageFilename ?? prev?.pageFilename,
      };
    });
  }, []);

  const runRecognitionForProject = async (target: ProjectInfo, force = false) => {
    if (target.pages.length === 0) return target;
    setBusyPercent(5);
    setBusyMessage(`Starte Erkennung (${target.pages.length} Seite(n))…`);
    setLiveCv({
      percent: 5,
      step: `Starte Erkennung (${target.pages.length} Seite(n))…`,
      stage: 'preprocess',
      previewDataUrl: null,
      systems: [],
      activeSystem: null,
      completedSystems: 0,
      symbolsFound: 0,
      pageIndex: 1,
      pageTotal: target.pages.length,
    });
    try {
      const updated = backendConnected
        ? await api.recognizeProjectStream(target.id, selectedEngine, force, (pct, step) => {
            setBusyPercent(pct);
            setBusyMessage(step);
            setLiveCv((prev) => (prev ? { ...prev, percent: pct, step } : null));
          })
        : await localStore.recognizeProject(
            target.id,
            selectedEngine,
            force,
            (msg) => {
              const m = msg.match(/(\d+)\s*%/);
              if (m) setBusyPercent(parseInt(m[1], 10));
              setBusyMessage(msg);
            },
            mergeCvProgress
          );
      syncProject(updated);
      if (selectedEngine === 'handwriting' && isTauriNative()) {
        const ms = await getTauriModelStatus();
        if (ms) {
          setNativeModelStatus(ms);
          if (!ms.handwriting_v7_installed) {
            setErrorBanner(
              'Handschrift-Paket v7 konnte nicht geladen werden – Fallback-Modell wurde genutzt. Prüfe unter Einstellungen → System → Offline-Erkennungspakete den Download-Status.'
            );
          }
        }
      }
      return updated;
    } finally {
      setLiveCv(null);
    }
  };

  /** Adds files/photos to the multi-page New-Scan staging queue (does NOT block with OMR yet!). */
  const stageNewScanFiles = (files: File[]) => {
    if (files.length === 0) return;
    setErrorBanner(null);
    const items = files.map((file, idx) => ({
      id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      file,
      previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
    }));
    setStagedPages((prev) => [...prev, ...items]);
    setActiveOverlay('scan');
  };

  const removeStagedPage = (id: string) => {
    setStagedPages((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.id !== id);
    });
  };

  const moveStagedPage = (index: number, dir: -1 | 1) => {
    setStagedPages((prev) => {
      const nextIdx = index + dir;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      [copy[index], copy[nextIdx]] = [copy[nextIdx], copy[index]];
      return copy;
    });
  };

  const clearStagedPages = () => {
    setStagedPages((prev) => {
      prev.forEach((p) => {
        if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
      });
      return [];
    });
  };

  /** Creates a brand-new project from ALL staged pages and optionally starts OMR in one batch! */
  const commitStagedScan = async (runOmrNow: boolean) => {
    if (stagedPages.length === 0) return;
    const files = stagedPages.map((p) => p.file);
    setErrorBanner(null);
    setBusyPercent(2);
    setBusyMessage(`Neues Projekt wird angelegt (${files.length} Datei(en))…`);
    try {
      const title = newScanTitle.trim() || defaultScanTitle(files[0]);
      const created = backendConnected
        ? await api.createProject(title)
        : await localStore.createProject(title);
      const withPages = backendConnected
        ? await api.uploadPages(created.id, files)
        : await localStore.uploadPages(created.id, files);

      setNewScanTitle('');
      clearStagedPages();
      syncProject(withPages);
      setSelectedPageId(withPages.pages[0]?.id ?? null);
      void refreshTaxonomy(backendConnected);

      if (runOmrNow && activeEngineInfo?.available && withPages.pages.length > 0) {
        const recognized = await runRecognitionForProject(withPages, false);
        setDetailSubTab('pages');
        setActiveOverlay(recognized.has_merged_musicxml ? null : 'detail');
      } else {
        setDetailSubTab('pages');
        setActiveOverlay('detail');
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Scan konnte nicht gestartet werden.');
    } finally {
      setBusyMessage(null);
      setBusyPercent(null);
    }
  };

  /** Explicitly appends additional pages to the currently inspected project (in Detail view only!). */
  const appendFilesToActiveProject = async (files: File[]) => {
    if (files.length === 0 || !activeProject) return;
    setErrorBanner(null);
    setBusyMessage(`${files.length} Seite(n) werden an „${activeProject.name}“ angehängt…`);
    try {
      const updated = backendConnected
        ? await api.uploadPages(activeProject.id, files)
        : await localStore.uploadPages(activeProject.id, files);
      syncProject(updated);
      if (updated.pages.length > 0) {
        setSelectedPageId(updated.pages[updated.pages.length - 1].id);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Anhängen fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleExportSetlistCsv = (sl: SetlistInfo, slProjs: ProjectInfo[]) => {
    if (slProjs.length === 0) return;
    const csv = exportSetlistCsv(sl.name, slProjs);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${sl.name.replace(/[^\w\däöüÄÖÜß-]+/g, '_')}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportProjectArchive = async (proj: ProjectInfo) => {
    setErrorBanner(null);
    setBusyMessage(`Exportiere „${proj.name}“…`);
    try {
      const musicxml = backendConnected
        ? proj.has_merged_musicxml
          ? await api.fetchText(api.mergedMusicXmlUrl(proj.id)).catch(() => null)
          : null
        : await localStore.getMergedMusicXmlText(proj.id);

      const pages: Array<{ filename: string; dataUrl: string }> = [];
      for (const p of proj.pages) {
        try {
          const blob = backendConnected
            ? await fetch(api.pageImageUrl(proj.id, p.id)).then((r) => r.blob())
            : await localStore.getPageImageBlob(proj.id, p.id);
          if (blob) {
            const dataUrl = await blobToDataUrl(blob);
            if (dataUrl) pages.push({ filename: p.filename, dataUrl });
          }
        } catch {
          // skip unreadable page
        }
      }

      const json = serializeProjectArchive({
        format: 'musiscan-project',
        version: 1,
        exported_at: new Date().toISOString(),
        project: {
          name: proj.name,
          artist: proj.artist,
          genre: proj.genre,
          tags: proj.tags,
          musical_key: proj.musical_key,
          difficulty: proj.difficulty,
          notes: proj.notes,
          voice_label: proj.voice_label,
          annotations: scoreLibraryStore.getAnnotations(proj.id),
          stamps: scoreLibraryStore.getStamps(proj.id),
          layers: scoreLibraryStore.getLayers(proj.id),
          jumpLinks: scoreLibraryStore.getJumpLinks(proj.id),
          bookmarks: scoreLibraryStore.getBookmarks(proj.id),
          musicxml,
          pages,
        },
      });
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${proj.name.replace(/[^\w\däöüÄÖÜß-]+/g, '_')}.musiscan.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Projekt-Export fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleDuplicateAsTemplate = async (proj: ProjectInfo) => {
    setErrorBanner(null);
    setBusyMessage(`Erstelle Vorlagen-Kopie von „${proj.name}“…`);
    try {
      const musicxml = backendConnected
        ? proj.has_merged_musicxml
          ? await api.fetchText(api.mergedMusicXmlUrl(proj.id)).catch(() => null)
          : null
        : await localStore.getMergedMusicXmlText(proj.id);

      const pageFiles: File[] = [];
      const archivedPages: Array<{ filename: string; dataUrl: string }> = [];
      for (const p of proj.pages) {
        try {
          const blob = backendConnected
            ? await fetch(api.pageImageUrl(proj.id, p.id)).then((r) => r.blob())
            : await localStore.getPageImageBlob(proj.id, p.id);
          if (blob) {
            pageFiles.push(new File([blob], p.filename || 'Seite.jpg', { type: blob.type || 'image/jpeg' }));
            const dataUrl = await blobToDataUrl(blob);
            if (dataUrl) archivedPages.push({ filename: p.filename, dataUrl });
          }
        } catch {
          // skip unreadable page
        }
      }

      const templateName = `${proj.name} (Vorlage)`;
      const baseCreate = {
        artist: proj.artist,
        genre: proj.genre,
        tags: [...proj.tags],
        source_type: proj.source_type,
      };
      let created = backendConnected
        ? await api.createProject(templateName, baseCreate)
        : await localStore.createProject(templateName, baseCreate);

      if (proj.musical_key || proj.difficulty || proj.notes || proj.voice_label) {
        scoreLibraryStore.saveProjectMeta(created.id, {
          musical_key: proj.musical_key,
          difficulty: proj.difficulty,
          notes: proj.notes,
          voice_label: proj.voice_label,
        });
      }

      if (backendConnected) {
        if (pageFiles.length > 0) {
          created = await api.uploadPages(created.id, pageFiles);
        }
        if (musicxml) {
          const xmlFile = new File([musicxml], `${proj.name.replace(/[^\w\d_-]+/g, '_')}.musicxml`, {
            type: 'application/vnd.recordare.musicxml+xml',
          });
          created = await api.importScore(created.id, xmlFile);
        }
      } else {
        if (archivedPages.length > 0) {
          created = await localStore.importProjectPagesFromDataUrls(created.id, archivedPages);
        }
        if (musicxml) {
          created = await localStore.updateProjectMusicXml(created.id, musicxml);
        }
      }

      const boxes = scoreLibraryStore.getMeasureBoxes(proj.id);
      if (boxes.length > 0) {
        scoreLibraryStore.saveMeasureBoxes(created.id, boxes);
      }
      scoreLibraryStore.saveLayers(created.id, scoreLibraryStore.getLayers(proj.id));
      scoreLibraryStore.saveAnnotations(created.id, scoreLibraryStore.getAnnotations(proj.id));
      scoreLibraryStore.saveStamps(created.id, scoreLibraryStore.getStamps(proj.id));
      scoreLibraryStore.saveBookmarks(created.id, scoreLibraryStore.getBookmarks(proj.id));
      scoreLibraryStore.saveJumpLinks(created.id, scoreLibraryStore.getJumpLinks(proj.id));

      syncProject(created);
      openProjectOverlay(created, 'detail');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Vorlage konnte nicht kopiert werden.');
    } finally {
      setBusyMessage(null);
    }
  };

  const deliverFileViaShareOrDownload = async (file: File, shareTitle: string) => {
    const navAny = navigator as Navigator & {
      canShare?: (data?: ShareData) => boolean;
    };
    if (typeof navAny.share === 'function' && navAny.canShare?.({ files: [file] })) {
      try {
        await navAny.share({ files: [file], title: shareTitle });
        return;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
      }
    }
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleConfirmShareProject = async () => {
    const proj = shareModalProject;
    if (!proj) return;
    setIsSharingProject(true);
    setErrorBanner(null);
    const safeName = proj.name.replace(/[^\w\däöüÄÖÜß-]+/g, '_');
    try {
      if (shareFormat === 'print') {
        setShareModalProject(null);
        await handlePrintAnnotatedProject(proj);
        return;
      }

      if (shareFormat === 'scorePdf') {
        const musicxml = backendConnected
          ? proj.has_merged_musicxml
            ? await api.fetchText(api.mergedMusicXmlUrl(proj.id))
            : null
          : await localStore.getMergedMusicXmlText(proj.id);
        if (!musicxml) throw new Error('Dieses Projekt enthält keine MusicXML-Daten.');
        const pdfBlob = await exportScoreToPdfBlob({
          xmlText: musicxml,
          title: proj.name,
          composer: proj.artist || undefined,
        });
        const file = new File([pdfBlob], `${safeName}_Partitur.pdf`, { type: 'application/pdf' });
        await deliverFileViaShareOrDownload(file, proj.name);
        setShareModalProject(null);
        return;
      }

      if (shareFormat === 'musicxml') {
        const musicxml = backendConnected
          ? proj.has_merged_musicxml
            ? await api.fetchText(api.mergedMusicXmlUrl(proj.id))
            : null
          : await localStore.getMergedMusicXmlText(proj.id);
        if (!musicxml) throw new Error('Dieses Projekt enthält keine MusicXML-Daten.');
        const file = new File([musicxml], `${safeName}.musicxml`, {
          type: 'application/vnd.recordare.musicxml+xml',
        });
        await deliverFileViaShareOrDownload(file, proj.name);
        setShareModalProject(null);
        return;
      }

      if (shareFormat === 'midi') {
        const midUrl = backendConnected
          ? api.mergedMidiUrl(proj.id)
          : await localStore.getMergedMidiUrl(proj.id);
        if (!midUrl) throw new Error('Dieses Projekt enthält keine MIDI-Spur.');
        const midBlob = await fetch(midUrl).then((r) => r.blob());
        const file = new File([midBlob], `${safeName}.mid`, { type: 'audio/midi' });
        await deliverFileViaShareOrDownload(file, proj.name);
        setShareModalProject(null);
        return;
      }

      // Selective MusiScan package (.musiscan.json) respecting scope checkboxes
      const musicxml =
        shareOpts.includeXml && (proj.has_merged_musicxml || !backendConnected)
          ? backendConnected
            ? await api.fetchText(api.mergedMusicXmlUrl(proj.id)).catch(() => null)
            : await localStore.getMergedMusicXmlText(proj.id)
          : null;

      const pages: Array<{ filename: string; dataUrl: string }> = [];
      if (shareOpts.includePages) {
        for (const p of proj.pages) {
          try {
            const blob = backendConnected
              ? await fetch(api.pageImageUrl(proj.id, p.id)).then((r) => r.blob())
              : await localStore.getPageImageBlob(proj.id, p.id);
            if (blob) {
              const dataUrl = await blobToDataUrl(blob);
              if (dataUrl) pages.push({ filename: p.filename, dataUrl });
            }
          } catch {
            // skip unreadable page
          }
        }
      }

      const json = serializeProjectArchive({
        format: 'musiscan-project',
        version: 1,
        exported_at: new Date().toISOString(),
        project: {
          name: proj.name,
          artist: proj.artist,
          genre: proj.genre,
          tags: proj.tags,
          musical_key: proj.musical_key,
          difficulty: proj.difficulty,
          notes: proj.notes,
          voice_label: proj.voice_label,
          annotations: shareOpts.includeAnnotations ? scoreLibraryStore.getAnnotations(proj.id) : [],
          stamps: shareOpts.includeAnnotations ? scoreLibraryStore.getStamps(proj.id) : [],
          layers: shareOpts.includeAnnotations ? scoreLibraryStore.getLayers(proj.id) : [],
          jumpLinks: shareOpts.includeAnnotations ? scoreLibraryStore.getJumpLinks(proj.id) : [],
          bookmarks: shareOpts.includeBookmarks ? scoreLibraryStore.getBookmarks(proj.id) : [],
          musicxml,
          pages,
        },
      });
      const file = new File([json], `${safeName}.musiscan.json`, { type: 'application/json' });
      await deliverFileViaShareOrDownload(file, proj.name);
      setShareModalProject(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Teilen fehlgeschlagen.');
    } finally {
      setIsSharingProject(false);
    }
  };

  const handlePrintAnnotatedProject = async (proj: ProjectInfo) => {
    if (proj.pages.length === 0) return;
    setErrorBanner(null);
    setBusyMessage('Druckansicht wird vorbereitet…');
    try {
      const urls: string[] = [];
      for (const p of proj.pages) {
        const blob = backendConnected
          ? await fetch(api.pageImageUrl(proj.id, p.id)).then((r) => r.blob())
          : await localStore.getPageImageBlob(proj.id, p.id);
        if (blob) {
          urls.push(await blobToDataUrl(blob));
        }
      }
      if (urls.length === 0) {
        throw new Error('Keine Vorlagen-Seiten zum Drucken gefunden.');
      }
      const printLayers = scoreLibraryStore.getLayers(proj.id);
      const layerVisible = (id?: number) =>
        printLayers.find((l) => l.id === (id ?? 1))?.visible ?? true;
      openAnnotatedPrintWindow(
        proj.name,
        urls,
        scoreLibraryStore.getAnnotations(proj.id).filter((a) => layerVisible(a.layer)),
        scoreLibraryStore.getStamps(proj.id).filter((s) => layerVisible(s.layer))
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Druckvorschau fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleAddBookmark = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject || !newBookmarkTitle.trim()) return;
    const maxPage = Math.max(1, activeProject.pages.length);
    const startPage = Math.max(1, Math.min(maxPage, newBookmarkPage));
    const next: ScoreBookmark[] = [
      ...bookmarks,
      {
        id: `bm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        title: newBookmarkTitle.trim(),
        startPage,
      },
    ].sort((a, b) => a.startPage - b.startPage);
    scoreLibraryStore.saveBookmarks(activeProject.id, next);
    setBookmarks(next);
    setNewBookmarkTitle('');
  };

  const handleDeleteBookmark = (bookmarkId: string) => {
    if (!activeProject) return;
    const next = bookmarks.filter((b) => b.id !== bookmarkId);
    scoreLibraryStore.saveBookmarks(activeProject.id, next);
    setBookmarks(next);
  };

  const handleExportBookmarksCsv = () => {
    if (!activeProject || bookmarks.length === 0) return;
    const csv = exportBookmarksCsv(activeProject.name, bookmarks);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeProject.name.replace(/[^\w\däöüÄÖÜß-]+/g, '_')}_Lesezeichen.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportBookmarksCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeProject) return;
    try {
      const text = await file.text();
      const parsed = parseBookmarksCsv(text);
      if (parsed.length === 0) {
        throw new Error('Keine gültigen Lesezeichen-Zeilen (Titel;Startseite) in der CSV gefunden.');
      }
      const maxPage = Math.max(1, activeProject.pages.length);
      const clamped = parsed.map((bm) => ({
        ...bm,
        startPage: Math.max(1, Math.min(maxPage, bm.startPage)),
      }));
      const merged = [...bookmarks, ...clamped].sort((a, b) => a.startPage - b.startPage);
      scoreLibraryStore.saveBookmarks(activeProject.id, merged);
      setBookmarks(merged);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'CSV-Import fehlgeschlagen.');
    }
  };

  const handleAutoCropAllPages = async () => {
    if (!activeProject || backendConnected || activeProject.pages.length === 0) return;
    setErrorBanner(null);
    setBusyMessage('Blattecken erkennen & Perspektive ausgleichen…');
    try {
      let latest = activeProject;
      let changedCount = 0;
      for (let i = 0; i < latest.pages.length; i++) {
        const p = latest.pages[i];
        const blob = await localStore.getPageImageBlob(latest.id, p.id);
        if (!blob) continue;
        const bmp = await createImageBitmap(blob);
        const quadRes = detectSheetQuadFromBitmap(bmp, 0);
        const fullCorners = [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
        ];
        const hasMeaningfulQuad =
          quadRes.found &&
          quadRes.quad.some(
            (q, idx) =>
              Math.abs(q.x - fullCorners[idx].x) > 0.012 ||
              Math.abs(q.y - fullCorners[idx].y) > 0.012
          );

        if (hasMeaningfulQuad) {
          bmp.close();
          const warped = await warpPerspectiveBlob(blob, quadRes.quad);
          latest = await localStore.replacePageImage(latest.id, p.id, warped);
          scoreLibraryStore.savePageTransform(latest.id, p.id, {
            cropMode: 'quad',
            rect: quadRes.rect,
            quad: quadRes.quad,
            autoCropped: true,
            updatedAt: new Date().toISOString(),
          });
          changedCount++;
          continue;
        }

        const rect = detectSheetBoundsRect(bmp, 0);
        bmp.close();
        if (rect.x <= 0.005 && rect.y <= 0.005 && rect.w >= 0.99 && rect.h >= 0.99) continue;
        const cropped = await cropRectBlob(blob, rect);
        latest = await localStore.replacePageImage(latest.id, p.id, cropped);
        scoreLibraryStore.savePageTransform(latest.id, p.id, {
          cropMode: 'rect',
          rect,
          autoCropped: true,
          updatedAt: new Date().toISOString(),
        });
        changedCount++;
      }
      if (changedCount > 0) {
        syncProject(latest);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Auto-Crop fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleCloneSelectedPages = async () => {
    if (!activeProject || backendConnected || selectedPageIds.length === 0) return;
    setErrorBanner(null);
    setBusyMessage(`Erstelle Auszug aus ${selectedPageIds.length} Seite(n)…`);
    try {
      const created = await localStore.cloneSelectedPagesAsNewProject(
        activeProject.id,
        selectedPageIds,
        `${activeProject.name} (Auszug)`
      );
      syncProject(created);
      setSelectingPages(false);
      setSelectedPageIds([]);
      setSelectedPageId(created.pages[0]?.id ?? null);
      void refreshTaxonomy(backendConnected);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Seiten-Auszug fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleImportScoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.4ss') || lowerName.endsWith('.4sc')) {
      setErrorBanner(null);
      setBusyMessage(`Importiere Setlist-/Archivdatei „${file.name}“…`);
      try {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const rawText = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        if (lowerName.endsWith('.4ss')) {
          let slName = file.name.replace(/\.4ss$/i, '').trim() || 'Importierte Setlist';
          const itemTitles: string[] = [];
          try {
            const parsedJson = JSON.parse(rawText) as {
              name?: string;
              title?: string;
              items?: Array<{ title?: string; name?: string }>;
            };
            if (parsedJson.name || parsedJson.title) slName = parsedJson.name || parsedJson.title || slName;
            for (const it of parsedJson.items ?? []) {
              const titleStr = (it.title || it.name || '').trim();
              if (titleStr) itemTitles.push(titleStr);
            }
          } catch {
            const doc = new DOMParser().parseFromString(rawText, 'application/xml');
            const titleAttr = doc.querySelector('setlist')?.getAttribute('title');
            if (titleAttr) slName = titleAttr;
            doc.querySelectorAll('item, string').forEach((el) => {
              const val = (el.getAttribute('title') || el.getAttribute('path') || el.textContent || '').trim();
              if (val) itemTitles.push(val.replace(/\.[^.]+$/, ''));
            });
          }
          const matchedIds = itemTitles
            .map((tName) =>
              projects.find((p) => p.name.toLowerCase().includes(tName.toLowerCase()))?.id
            )
            .filter((id): id is string => !!id);
          setSetlists(scoreLibraryStore.upsertSetlist(slName, matchedIds));
          setGroupBy('setlist');
          setActiveOverlay('library');
          if (matchedIds.length === 0) {
            setErrorBanner(
              `Setlist „${slName}“ angelegt. Passende PDFs/Noten bitte ggf. einzeln importieren.`
            );
          }
          return;
        }
        // .4sc: check for embedded uncompressed PDF bytes (%PDF- ... %%EOF)
        const pdfStart = rawText.indexOf('%PDF-');
        if (pdfStart >= 0) {
          const pdfBlob = new Blob([bytes.slice(pdfStart)], { type: 'application/pdf' });
          const pdfFile = new File([pdfBlob], file.name.replace(/\.4sc$/i, '.pdf'), {
            type: 'application/pdf',
          });
          setBusyMessage(null);
          stageNewScanFiles([pdfFile]);
          return;
        }
        throw new Error(
          'Komprimiertes oder geschütztes Archivpaket: Bitte direkt als PDF oder MusicXML exportieren.'
        );
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : 'Archiv-Import fehlgeschlagen.');
      } finally {
        setBusyMessage(null);
      }
      return;
    }

    if (lowerName.endsWith('.json')) {
      setErrorBanner(null);
      setBusyMessage(`Importiere Archiv „${file.name}“…`);
      try {
        const text = await file.text();
        const peek = JSON.parse(text) as { format?: string };
        if (peek?.format === 'musiscan-bundle') {
          setBusyMessage(null);
          await handleImportSetlistBundle(file);
          return;
        }
        const archive = parseProjectArchive(text);
        const ap = archive.project;
        const created = backendConnected
          ? await api.createProject(ap.name, {
              artist: ap.artist,
              genre: ap.genre,
              tags: ap.tags,
              source_type: ap.pages.length > 0 ? 'scan' : 'import',
            })
          : await localStore.createProject(ap.name, {
              artist: ap.artist,
              genre: ap.genre,
              tags: ap.tags,
              source_type: ap.pages.length > 0 ? 'scan' : 'import',
            });

        let updated = created;
        if (!backendConnected) {
          if (ap.pages && ap.pages.length > 0) {
            updated = await localStore.importProjectPagesFromDataUrls(created.id, ap.pages);
          }
          if (ap.musicxml) {
            updated = await localStore.updateProjectMusicXml(created.id, ap.musicxml);
          }
        } else {
          if (ap.pages && ap.pages.length > 0) {
            const files: File[] = [];
            for (const pg of ap.pages) {
              const res = await fetch(pg.dataUrl);
              const blob = await res.blob();
              files.push(
                new File([blob], pg.filename || 'seite.jpg', { type: blob.type || 'image/jpeg' })
              );
            }
            if (files.length > 0) {
              updated = await api.uploadPages(created.id, files);
            }
          }
          if (ap.musicxml) {
            const xmlFile = new File([ap.musicxml], `${ap.name}.musicxml`, {
              type: 'application/vnd.recordare.musicxml+xml',
            });
            updated = await api.importScore(created.id, xmlFile);
          }
        }

        scoreLibraryStore.saveProjectMeta(updated.id, {
          musical_key: ap.musical_key,
          difficulty: ap.difficulty,
          notes: ap.notes,
          voice_label: ap.voice_label,
        });
        if (ap.annotations && ap.annotations.length > 0) {
          scoreLibraryStore.saveAnnotations(updated.id, ap.annotations);
        }
        if (ap.stamps && ap.stamps.length > 0) {
          scoreLibraryStore.saveStamps(updated.id, ap.stamps);
        }
        if (ap.layers && ap.layers.length > 0) {
          scoreLibraryStore.saveLayers(updated.id, ap.layers);
        }
        if (ap.jumpLinks && ap.jumpLinks.length > 0) {
          scoreLibraryStore.saveJumpLinks(updated.id, ap.jumpLinks);
        }
        if (ap.bookmarks && ap.bookmarks.length > 0) {
          scoreLibraryStore.saveBookmarks(updated.id, ap.bookmarks);
        }
        syncProject(updated);
        setPracticeStartPageIdx(0);
        setDetailSubTab('pages');
        setActiveOverlay(
          updated.has_merged_musicxml || updated.pages.length > 0 ? null : 'detail'
        );
        void refreshTaxonomy(backendConnected);
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : 'Archiv-Import fehlgeschlagen.');
      } finally {
        setBusyMessage(null);
      }
      return;
    }

    setErrorBanner(null);
    setBusyMessage(`Importiere „${file.name}“…`);
    try {
      const baseName = file.name.replace(/\.[^.]+$/, '') || 'Importiertes Stück';
      const target = backendConnected
        ? await api.createProject(baseName, { source_type: 'import' })
        : await localStore.createProject(baseName, { source_type: 'import' });
      const updated = backendConnected
        ? await api.importScore(target.id, file)
        : await localStore.importScore(target.id, file);
      syncProject(updated);
      setPracticeStartPageIdx(0);
      setActiveOverlay(null);
      void refreshTaxonomy(backendConnected);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Import fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleNewScanFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    stageNewScanFiles(list);
  };

  const handleAppendFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    void appendFilesToActiveProject(list);
  };

  const handleNewScanDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const list = Array.from(e.dataTransfer.files).filter(
      (f) =>
        f.type.startsWith('image/') ||
        f.type === 'application/pdf' ||
        f.name.toLowerCase().endsWith('.pdf')
    );
    stageNewScanFiles(list);
  };

  const handleMovePage = async (pageIndex: number, direction: -1 | 1) => {
    if (!activeProject) return;
    const pages = [...activeProject.pages];
    const targetIdx = pageIndex + direction;
    if (targetIdx < 0 || targetIdx >= pages.length) return;
    [pages[pageIndex], pages[targetIdx]] = [pages[targetIdx], pages[pageIndex]];
    const order = pages.map((p) => p.id);
    try {
      const updated = backendConnected
        ? await api.updateProject(activeProject.id, { page_order: order })
        : await localStore.updateProject(activeProject.id, { page_order: order });
      syncProject(updated);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Reihenfolge konnte nicht geändert werden.'
      );
    }
  };

  const handleDeletePage = async (pageId: string) => {
    if (!activeProject) return;
    try {
      const updated = backendConnected
        ? await api.deletePage(activeProject.id, pageId)
        : await localStore.deletePage(activeProject.id, pageId);
      syncProject(updated);
      if (selectedPageId === pageId) {
        setSelectedPageId(updated.pages[0]?.id ?? null);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Seite konnte nicht gelöscht werden.');
    }
  };

  const handleRecognizeAll = async (force = false) => {
    if (!activeProject || activeProject.pages.length === 0) return;
    setErrorBanner(null);
    try {
      const updated = await runRecognitionForProject(activeProject, force);
      if (updated.has_merged_musicxml) {
        setActiveOverlay(null);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Erkennung fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
      setBusyPercent(null);
    }
  };

  const handleRecognizeSingle = async (page: PageInfo) => {
    if (!activeProject) return;
    setErrorBanner(null);
    setBusyPercent(5);
    setBusyMessage(`Starte Erkennung für „${page.filename}“…`);
    setLiveCv({
      percent: 5,
      step: `Starte Erkennung für „${page.filename}“…`,
      stage: 'preprocess',
      previewDataUrl: null,
      systems: [],
      activeSystem: null,
      completedSystems: 0,
      symbolsFound: 0,
      pageIndex: 1,
      pageTotal: 1,
      pageFilename: page.filename,
    });
    try {
      const updated = backendConnected
        ? await api.recognizePageStream(activeProject.id, page.id, selectedEngine, (pct, step) => {
            setBusyPercent(pct);
            setBusyMessage(step);
            setLiveCv((prev) => (prev ? { ...prev, percent: pct, step } : null));
          })
        : await localStore.recognizePage(
            activeProject.id,
            page.id,
            selectedEngine,
            (msg) => {
              const m = msg.match(/(\d+)\s*%/);
              if (m) setBusyPercent(parseInt(m[1], 10));
              setBusyMessage(msg);
            },
            mergeCvProgress
          );
      syncProject(updated);
      setSelectedPageId(page.id);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Erkennung fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
      setBusyPercent(null);
      setLiveCv(null);
    }
  };

  const groupedProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = projects.filter((p) => {
      if (groupBy === 'favorites' && !p.favorite) return false;
      if (activeFolderFilter === '__unfiled__' && projectFolders[p.id]) return false;
      if (
        activeFolderFilter !== '__all__' &&
        activeFolderFilter !== '__unfiled__' &&
        projectFolders[p.id] !== activeFolderFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.artist.toLowerCase().includes(q) ||
        p.genre.toLowerCase().includes(q) ||
        (p.musical_key || '').toLowerCase().includes(q) ||
        (p.notes || '').toLowerCase().includes(q) ||
        p.tags.some((t) => t.toLowerCase().includes(q))
      );
    });

    if (groupBy === 'none') {
      return [{ label: `Alle Stücke (${filtered.length})`, items: filtered }];
    }
    if (groupBy === 'favorites') {
      return [{ label: `Favoriten (${filtered.length})`, items: filtered }];
    }

    const map = new Map<string, ProjectInfo[]>();
    const pushTo = (key: string, proj: ProjectInfo) => {
      const list = map.get(key) ?? [];
      list.push(proj);
      map.set(key, list);
    };

    for (const p of filtered) {
      if (groupBy === 'artist') pushTo(p.artist.trim() || 'Ohne Komponist', p);
      else if (groupBy === 'genre') pushTo(p.genre.trim() || 'Ohne Kategorie', p);
      else if (groupBy === 'tag') {
        if (p.tags.length === 0) pushTo('Ohne Tag', p);
        else for (const t of p.tags) pushTo(t, p);
      }
    }

    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b, 'de'))
      .map(([label, items]) => ({ label, items }));
  }, [projects, searchQuery, groupBy, activeFolderFilter, projectFolders]);

  const activeSetlist = useMemo(
    () => (activeSetlistId ? setlists.find((s) => s.id === activeSetlistId) ?? null : null),
    [activeSetlistId, setlists]
  );

  const activeSetlistProjects = useMemo(() => {
    if (!activeSetlist) return [];
    return activeSetlist.project_ids
      .map((id) => projects.find((p) => p.id === id))
      .filter((p): p is ProjectInfo => !!p);
  }, [activeSetlist, projects]);

  const activeSetlistIndex = useMemo(() => {
    if (!activeProject || activeSetlistProjects.length === 0) return -1;
    return activeSetlistProjects.findIndex((p) => p.id === activeProject.id);
  }, [activeProject, activeSetlistProjects]);

  const activeEngineInfo = capabilities?.engines.find((e) => e.id === selectedEngine);

  const openProjectOverlay = (proj: ProjectInfo, overlay: StudioOverlay, startPageIdx = 0) => {
    if (
      practiceDirty &&
      proj.id !== activeProject?.id &&
      !window.confirm('Es gibt ungespeicherte Änderungen an den Noten. Verwerfen?')
    ) {
      return;
    }
    setPracticeDirty(false);
    setActiveProject(proj);
    setSelectedPageId(proj.pages[0]?.id ?? null);
    setPracticeStartPageIdx(startPageIdx);
    const isHandwritten =
      proj.tags.some((t) => t.toLowerCase().includes('handschrift')) ||
      proj.pages.some((p) => p.engine_used === 'handwriting');
    if (capabilities?.engines.some((e) => e.id === 'handwriting' && e.available)) {
      setSelectedEngine(isHandwritten ? 'handwriting' : 'hybrid');
    }
    if (overlay === 'detail') {
      setDetailSubTab('pages');
    }
    setActiveOverlay(overlay);
  };

  const isUrlsReadyForActive =
    !activeProject || activeUrls.projectId === activeProject.id;
  const activeMergedXmlUrl = isUrlsReadyForActive ? activeUrls.mergedXml : null;
  const activeMergedMidiUrl = isUrlsReadyForActive ? activeUrls.mergedMidi : null;

  const originalPages: OriginalPageAsset[] = useMemo(() => {
    if (!activeProject || pageImageUrlsProjectId !== activeProject.id) return [];
    return activeProject.pages
      .map((p) => ({
        id: p.id,
        url: pageImageUrls[p.id] ?? '',
        filename: p.filename,
      }))
      .filter((p) => !!p.url);
  }, [activeProject, pageImageUrls, pageImageUrlsProjectId]);

  const openLightboxAt = (idx: number) => {
    setLightboxZoom(1.0);
    setLightboxPageIdx(idx);
  };

  return (
    <div className="app-shell sheet-first-shell">
      {errorBanner && (
        <div className="banner-error studio-toast-top">
          <AlertCircle size={16} />
          <span style={{ flex: 1 }}>{errorBanner}</span>
          <button className="btn-link" onClick={() => setErrorBanner(null)}>
            Schließen
          </button>
        </div>
      )}

      {(liveCv || busyMessage) && (
        <ScanProgressOverlay
          cv={
            liveCv ?? {
              percent: busyPercent ?? 35,
              step: busyMessage ?? '',
              previewDataUrl: null,
              systems: [],
              activeSystem: null,
              completedSystems: 0,
              symbolsFound: 0,
            }
          }
          elapsedSec={busyElapsedSec}
        />
      )}

      {/* Hidden File Inputs */}
      <input
        ref={importInputRef}
        type="file"
        accept=".musicxml,.mxl,.xml,.mid,.midi,.json,.musiscan.json,.4ss,.4sc"
        style={{ display: 'none' }}
        onChange={handleImportScoreFile}
      />
      <input
        ref={newScanFileInputRef}
        type="file"
        multiple
        accept="image/*,application/pdf,.pdf"
        style={{ display: 'none' }}
        onChange={handleNewScanFileChange}
      />
      <input
        ref={appendFileInputRef}
        type="file"
        multiple
        accept="image/*,application/pdf,.pdf"
        style={{ display: 'none' }}
        onChange={handleAppendFileChange}
      />
      <input
        ref={batchFolderInputRef}
        type="file"
        multiple
        accept="image/*,application/pdf,.pdf"
        style={{ display: 'none' }}
        onChange={handleBatchFolderSelected}
      />

      {/* ==================== PRIMARY SHEET-FIRST STAGE ==================== */}
      <main className="practice-shell">
        {activeProject &&
        (activeProject.has_merged_musicxml ||
          activeProject.pages.length > 0 ||
          activeMergedXmlUrl ||
          originalPages.length > 0) ? (
          <ScorePreview
            projectId={activeProject.id}
            title={
              activeProject.artist
                ? `${activeProject.name} – ${activeProject.artist}`
                : activeProject.name
            }
            projectName={activeProject.name}
            projectComposer={activeProject.artist || undefined}
            projectSubtitle={activeProject.genre || undefined}
            musicXmlUrl={activeMergedXmlUrl}
            midiUrl={activeMergedMidiUrl}
            isProjectLoading={!isUrlsReadyForActive}
            originalPages={originalPages}
            initialScanPageIdx={practiceStartPageIdx}
            cacheKey={`${activeProject.updated_at}-practice`}
            lang={uiPrefs.lang}
            canSwitchProject={projects.length > 0}
            onOpenLibrary={() => setActiveOverlay('library')}
            onOpenScanMenu={() => setActiveOverlay('scan')}
            onOpenThemeMenu={() => setActiveOverlay('theme')}
            onOpenDetails={() => {
              setDetailSubTab('pages');
              setActiveOverlay('detail');
            }}
            onStartRecognizeCurrent={() => {
              setDetailSubTab('pages');
              setActiveOverlay('detail');
            }}
            onDirtyChange={setPracticeDirty}
            invertSheet={uiPrefs.invertSheet}
            onToggleInvertSheet={() => setUiPrefs((p) => ({ ...p, invertSheet: !p.invertSheet }))}
            initialOpenEditor={justCreatedBlankId === activeProject.id}
            onSaveMusicXml={!backendConnected ? handleSaveCorrectedMusicXml : undefined}
            initialTranspose={
              activeSetlist ? activeSetlist.item_overrides?.[activeProject.id]?.transposeSemitones : undefined
            }
            initialBpm={
              activeSetlist ? activeSetlist.item_overrides?.[activeProject.id]?.bpm : undefined
            }
            initialCapo={
              activeSetlist ? activeSetlist.item_overrides?.[activeProject.id]?.capo : undefined
            }
            onEditOriginalPage={
              !backendConnected
                ? (pageId) => {
                    const p = activeProject.pages.find((x) => x.id === pageId);
                    if (p) void openPageImageEditor(p);
                  }
                : undefined
            }
            setlistNav={
              activeSetlist && activeSetlistIndex >= 0
                ? {
                    name: activeSetlist.name,
                    index: activeSetlistIndex,
                    total: activeSetlistProjects.length,
                    onPrev: (openLastPage = false) => {
                      const prev = activeSetlistProjects[activeSetlistIndex - 1];
                      if (prev) {
                        openProjectOverlay(
                          prev,
                          null,
                          openLastPage ? Math.max(0, prev.pages.length - 1) : 0
                        );
                      }
                    },
                    onNext: () => {
                      const next = activeSetlistProjects[activeSetlistIndex + 1];
                      if (next) openProjectOverlay(next, null, 0);
                    },
                    onExit: () => setActiveSetlistId(null),
                  }
                : null
            }
          />
        ) : (
          <div className="welcome-studio-wrap">
            <section className="card welcome-studio-card">
              <div className="row gap-2" style={{ justifyContent: 'center' }}>
                <img src="./icon.png" alt="MusiScan Logo" className="brand-logo-img" />
                <div style={{ textAlign: 'left' }}>
                  <h2 style={{ margin: 0 }}>MusiScan Studio</h2>
                  <span className="tiny muted">Noten-OCR &amp; digitales Übe-Studio</span>
                </div>
              </div>
              {activeProject ? (
                <p className="muted small">
                  Projekt <strong>{activeProject.name}</strong> hat noch keine Seiten oder Noten.
                </p>
              ) : (
                <p className="muted small">
                  Öffne ein Stück aus deiner Bibliothek, scanne ein Notenblatt oder importiere MusicXML.
                </p>
              )}
              <div className="row gap-2 wrap" style={{ justifyContent: 'center' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setCameraMode('new')}
                  disabled={!!busyMessage}
                >
                  <Camera size={15} /> Kamera-Scan
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setActiveOverlay('scan')}
                >
                  <ScanLine size={15} /> Datei / PDF
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setActiveOverlay('library')}
                >
                  <Library size={15} /> Bibliothek ({projects.length})
                </button>
                {activeProject && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setDetailSubTab('pages');
                      setActiveOverlay('detail');
                    }}
                  >
                    <Edit3 size={15} /> Seiten hinzufügen
                  </button>
                )}
              </div>
            </section>

            <div className="studio-floating-dock" role="toolbar" aria-label="Studio Navigation">
              <button
                type="button"
                className="dock-btn"
                onClick={() => setActiveOverlay('library')}
                title="Bibliothek & Setlists"
              >
                <Library size={17} />
              </button>
              <button
                type="button"
                className="dock-btn dock-play"
                onClick={() => setActiveOverlay('scan')}
                title="Neuer Scan / Import"
              >
                <Camera size={17} />
              </button>
              {activeProject && (
                <button
                  type="button"
                  className="dock-btn"
                  onClick={() => {
                    setDetailSubTab('pages');
                    setActiveOverlay('detail');
                  }}
                  title="Projekt-Details"
                >
                  <Edit3 size={17} />
                </button>
              )}
              <button
                type="button"
                className="dock-btn"
                onClick={() => setActiveOverlay('theme')}
                title="System & Einstellungen"
              >
                <Settings size={17} />
              </button>
            </div>
          </div>
        )}
      </main>

      {/* ==================== STUDIO GLASS OVERLAYS ==================== */}

      {/* 1. BIBLIOTHEK OVERLAY */}
      {activeOverlay === 'library' && (
        <div className="studio-sheet-backdrop" onClick={() => setActiveOverlay(null)}>
          <section
            className="studio-sheet-modal"
            onClick={(e) => {
              e.stopPropagation();
              if (openProjMenuId) setOpenProjMenuId(null);
            }}
            aria-label="Bibliothek"
          >
            <div className="studio-lib-header">
              <div className="studio-lib-title-row">
                <Library size={18} className="text-sky" style={{ flexShrink: 0 }} />
                <h2 className="truncate" style={{ margin: 0, fontSize: '1.02rem' }}>
                  {t(uiPrefs.lang, 'lib.title')}
                </h2>
                <span className="badge badge-pending">{projects.length}</span>
              </div>
              <div className="studio-lib-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  onClick={() => setActiveOverlay('scan')}
                  title={t(uiPrefs.lang, 'lib.newScan')}
                >
                  <ScanBracketCameraSvg size={15} />{' '}
                  <span className="hide-xs">{t(uiPrefs.lang, 'lib.newScan')}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => importInputRef.current?.click()}
                  title={t(uiPrefs.lang, 'lib.import')}
                >
                  <Download size={14} /> <span className="hide-xs">{t(uiPrefs.lang, 'lib.import')}</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-secondary btn-xs ${showNewProjectForm ? 'active-chip' : ''}`}
                  onClick={() => {
                    setShowNewFolderForm(false);
                    setShowNewProjectForm((v) => !v);
                  }}
                  title={t(uiPrefs.lang, 'lib.newProject')}
                  aria-label={t(uiPrefs.lang, 'lib.newProject')}
                >
                  <PageWithNotePlusSvg size={15} />
                </button>
                <button
                  type="button"
                  className={`btn btn-secondary btn-xs ${showNewFolderForm ? 'active-chip' : ''}`}
                  onClick={() => {
                    setShowNewProjectForm(false);
                    setShowNewFolderForm((v) => !v);
                  }}
                  title={t(uiPrefs.lang, 'lib.newFolder')}
                  aria-label={t(uiPrefs.lang, 'lib.newFolder')}
                >
                  <FolderPlus size={14} />
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => batchFolderInputRef.current?.click()}
                  title={t(uiPrefs.lang, 'lib.batchImport')}
                  aria-label={t(uiPrefs.lang, 'lib.batchImport')}
                >
                  <FolderInput size={14} />
                </button>
                {!backendConnected && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={async () => {
                      setBusyMessage('Demo-Vorlagen werden wiederhergestellt…');
                      try {
                        const list = await localStore.resetDemos();
                        setProjects(list);
                        setActiveProject(list[0] ?? null);
                        void refreshTaxonomy(false);
                      } finally {
                        setBusyMessage(null);
                      }
                    }}
                    title="Alle Demo-Vorlagen zurücksetzen"
                  >
                    <RefreshCw size={13} />
                  </button>
                )}
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => setActiveOverlay(null)}
                  title="Bibliothek schließen"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            <div className="studio-sheet-body">
              <div className="library-toolbar-compact">
                <div className="search-box library-search-box">
                  <Search size={15} className="muted" />
                  <input
                    type="text"
                    placeholder="Stück, Komponist, Tonart oder Tag suchen…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>

                <div className="library-filter-row">
                  <select
                    className="library-group-select"
                    value={groupBy}
                    onChange={(e) => setGroupBy(e.target.value as GroupByMode)}
                    aria-label="Sortieren und gruppieren"
                  >
                    <option value="none">Ansicht: Alle Stücke</option>
                    <option value="setlist">Ansicht: Setlists</option>
                    <option value="favorites">Ansicht: ★ Favoriten</option>
                    <option value="artist">Gruppiert: Komponist</option>
                    <option value="genre">Gruppiert: Art / Genre</option>
                    <option value="tag">Gruppiert: Tags</option>
                  </select>

                  {groupBy !== 'setlist' && (
                    <div className="row gap-1">
                      <button
                        type="button"
                        className={`btn btn-secondary btn-xs ${batchMode ? 'active-chip' : ''}`}
                        onClick={() => {
                          setBatchMode((v) => !v);
                          setBatchSelectedIds([]);
                        }}
                        title="Mehrere Projekte für Batch-Aktionen auswählen"
                      >
                        <Check size={13} /> <span className="hide-xs">{batchMode ? 'Fertig' : 'Auswählen'}</span>
                      </button>
                      <div className="segmented" title="Ansicht wechseln">
                        <button
                          type="button"
                          className={libraryLayout === 'list' ? 'active' : ''}
                          onClick={() => setLibraryLayout('list')}
                          title="Listenansicht"
                        >
                          <List size={14} />
                        </button>
                        <button
                          type="button"
                          className={libraryLayout === 'grid' ? 'active' : ''}
                          onClick={() => setLibraryLayout('grid')}
                          title="Kartenansicht"
                        >
                          <LayoutGrid size={14} />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {showNewProjectForm && (
                <form onSubmit={(e) => void handleCreateBlankScore(e)} className="new-score-wizard">
                  <div className="row between">
                    <strong className="tiny">Neues leeres Notenblatt anlegen</strong>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => setShowNewProjectForm(false)}
                      title="Abbrechen"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <div className="new-score-grid">
                    <input
                      type="text"
                      placeholder="Titel des Stücks…"
                      value={newProjectName}
                      onChange={(e) => setNewProjectName(e.target.value)}
                      autoFocus
                    />
                    <input
                      type="text"
                      placeholder="Komponist (optional)"
                      value={newScoreComposer}
                      onChange={(e) => setNewScoreComposer(e.target.value)}
                    />
                    <select
                      className="audio-select"
                      value={newScoreInstrumentIdx}
                      onChange={(e) => {
                        const idx = parseInt(e.target.value, 10);
                        setNewScoreInstrumentIdx(idx);
                        const tpl = BLANK_SCORE_TEMPLATES[idx];
                        if (tpl) {
                          const fp = tpl.parts[0];
                          setNewScoreGrandStaff(tpl.parts.length === 1 && fp.staves.length === 2);
                          setNewScoreClef((fp.staves[0] ?? 'G2') as 'G2' | 'F4' | 'C3' | 'C4');
                        }
                      }}
                    >
                      {BLANK_SCORE_TEMPLATES.map((tpl, idx) => (
                        <option key={tpl.id} value={idx}>
                          {tpl.label}
                        </option>
                      ))}
                    </select>
                    <select
                      className="audio-select"
                      value={`${newScoreBeats}/${newScoreBeatType}`}
                      onChange={(e) => {
                        const [b, bt] = e.target.value.split('/').map((n) => parseInt(n, 10));
                        setNewScoreBeats(b || 4);
                        setNewScoreBeatType(bt || 4);
                      }}
                    >
                      <option value="4/4">Takt: 4/4</option>
                      <option value="3/4">Takt: 3/4</option>
                      <option value="2/4">Takt: 2/4</option>
                      <option value="6/8">Takt: 6/8</option>
                      <option value="2/2">Takt: 2/2</option>
                      <option value="3/8">Takt: 3/8</option>
                      <option value="12/8">Takt: 12/8</option>
                      <option value="5/4">Takt: 5/4</option>
                    </select>
                    <select
                      className="audio-select"
                      value={newScoreKeyFifths}
                      onChange={(e) => setNewScoreKeyFifths(parseInt(e.target.value, 10))}
                    >
                      <option value={0}>Tonart: C-Dur / a-Moll</option>
                      <option value={1}>1♯ (G-Dur / e-Moll)</option>
                      <option value={2}>2♯ (D-Dur / h-Moll)</option>
                      <option value={3}>3♯ (A-Dur / fis-Moll)</option>
                      <option value={4}>4♯ (E-Dur / cis-Moll)</option>
                      <option value={-1}>1♭ (F-Dur / d-Moll)</option>
                      <option value={-2}>2♭ (B-Dur / g-Moll)</option>
                      <option value={-3}>3♭ (Es-Dur / c-Moll)</option>
                      <option value={-4}>4♭ (As-Dur / f-Moll)</option>
                    </select>
                    <input
                      type="number"
                      min={4}
                      max={64}
                      value={newScoreMeasures}
                      onChange={(e) =>
                        setNewScoreMeasures(Math.max(4, Math.min(64, parseInt(e.target.value, 10) || 8)))
                      }
                      title="Starttakte (wachsen dynamisch mit)"
                      placeholder="Starttakte"
                    />
                  </div>
                  <ScoreTemplatePreviewSvg
                    template={BLANK_SCORE_TEMPLATES[newScoreInstrumentIdx] ?? BLANK_SCORE_TEMPLATES[0]}
                    keyFifths={newScoreKeyFifths}
                    beats={newScoreBeats}
                    beatType={newScoreBeatType}
                  />
                  <div className="row between wrap gap-2">
                    <span className="tiny muted">{t(uiPrefs.lang, 'blank.dynamicMeasuresHint')}</span>
                    <button type="submit" className="btn btn-primary btn-xs">
                      <Plus size={14} /> Partitur erstellen &amp; bearbeiten
                    </button>
                  </div>
                </form>
              )}

              {batchMode && groupBy !== 'setlist' && (
                <div className="lib-batch-bar">
                  <div className="row gap-1 wrap">
                    <span className="tiny" style={{ fontWeight: 700 }}>
                      {batchSelectedIds.length} gewählt
                    </span>
                    <button
                      type="button"
                      className="ab-btn"
                      onClick={() =>
                        setBatchSelectedIds(groupedProjects.flatMap((g) => g.items.map((i) => i.id)))
                      }
                    >
                      Alle
                    </button>
                    <button
                      type="button"
                      className="ab-btn"
                      onClick={() => setBatchSelectedIds([])}
                    >
                      Keine
                    </button>
                  </div>
                  <div className="row gap-1 wrap">
                    {libraryFolders.length > 0 && (
                      <>
                        <select
                          className="compact-tool-select"
                          value={batchMoveFolder}
                          onChange={(e) => setBatchMoveFolder(e.target.value)}
                          aria-label="Zielordner"
                        >
                          <option value="">(Ohne Ordner)</option>
                          {libraryFolders.map((f) => (
                            <option key={f} value={f}>
                              {f}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          disabled={batchSelectedIds.length === 0}
                          onClick={handleBatchMoveToFolder}
                        >
                          <Folder size={13} /> Verschieben
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      disabled={batchSelectedIds.length === 0}
                      onClick={() => void handleBatchShareExport()}
                    >
                      <Share2 size={13} /> Teilen / Export
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      style={{ color: 'var(--red)' }}
                      disabled={batchSelectedIds.length === 0 || batchDeleting}
                      onClick={() => void handleBatchDelete()}
                    >
                      <Trash2 size={13} /> Löschen ({batchSelectedIds.length})
                    </button>
                  </div>
                </div>
              )}

              {showNewFolderForm && (
                <form onSubmit={handleCreateFolder} className="new-project-form">
                  <input
                    type="text"
                    placeholder={t(uiPrefs.lang, 'lib.folderPrompt')}
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    autoFocus
                  />
                  <button type="submit" className="btn btn-primary btn-xs">
                    <FolderPlus size={14} /> Ordner
                  </button>
                </form>
              )}

              {libraryFolders.length > 0 && (
                <div className="folder-chips-bar">
                  <button
                    type="button"
                    className={`ab-btn ${activeFolderFilter === '__all__' ? 'set' : ''}`}
                    onClick={() => setActiveFolderFilter('__all__')}
                  >
                    {t(uiPrefs.lang, 'lib.allFolders')}
                  </button>
                  {libraryFolders.map((folder) => (
                    <span key={folder} className="row" style={{ gap: 2, flexShrink: 0 }}>
                      <button
                        type="button"
                        className={`ab-btn ${activeFolderFilter === folder ? 'set' : ''}`}
                        onClick={() => setActiveFolderFilter(folder)}
                      >
                        <Folder size={11} /> {folder}
                      </button>
                      <button
                        type="button"
                        className="btn-icon"
                        style={{ width: 20, height: 20 }}
                        onClick={() => handleDeleteFolder(folder)}
                        title={`Verzeichnis „${folder}“ entfernen`}
                      >
                        <X size={10} />
                      </button>
                    </span>
                  ))}
                  <button
                    type="button"
                    className={`ab-btn ${activeFolderFilter === '__unfiled__' ? 'set' : ''}`}
                    onClick={() => setActiveFolderFilter('__unfiled__')}
                  >
                    {t(uiPrefs.lang, 'lib.unfiled')}
                  </button>
                </div>
              )}

              {activeProject && bookmarks.length > 0 && (
                <div className="row gap-1 wrap" style={{ marginTop: '0.2rem' }}>
                  <span className="tiny muted row gap-1">
                    <Bookmark size={12} className="text-sky" /> Aktuelles Heft:
                  </span>
                  {bookmarks.map((bm) => (
                    <button
                      key={bm.id}
                      type="button"
                      className="ab-btn"
                      onClick={() => openProjectOverlay(activeProject, null, bm.startPage - 1)}
                    >
                      {bm.title} (S.{bm.startPage})
                    </button>
                  ))}
                </div>
              )}

              {groupBy === 'setlist' ? (
                <div className="setlist-stack">
                  <div className="row between wrap gap-2">
                    <div>
                      <h3>Setlists &amp; Konzertprogramme</h3>
                      <p className="muted tiny">
                        Stücke zu Programmen bündeln und nahtlos nacheinander üben.
                      </p>
                    </div>
                    <div className="row gap-2 wrap">
                      <form onSubmit={handleCreateSetlist} className="new-project-form">
                        <input
                          type="text"
                          placeholder="Neue Setlist (z. B. Konzert)…"
                          value={newSetlistName}
                          onChange={(e) => setNewSetlistName(e.target.value)}
                        />
                        <button type="submit" className="btn btn-primary btn-sm">
                          <Plus size={14} /> Anlegen
                        </button>
                      </form>
                      <input
                        ref={bundleImportInputRef}
                        type="file"
                        accept=".json,.musiscan.json"
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          if (f) void handleImportSetlistBundle(f);
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => bundleImportInputRef.current?.click()}
                        title="Geteilte Konzertmappe (.musiscan.json) importieren"
                      >
                        <Upload size={14} /> Mappe importieren
                      </button>
                    </div>
                  </div>

                  {setlists.map((sl) => {
                    const slProjs = sl.project_ids
                      .map((id) => projects.find((p) => p.id === id))
                      .filter((p): p is ProjectInfo => !!p);
                    return (
                      <div key={sl.id} className="setlist-card">
                        <div className="row between wrap gap-2">
                          <div className="row gap-2">
                            <ListMusic size={17} className="text-sky" />
                            <strong>{sl.name}</strong>
                            <span className="badge badge-pending">{slProjs.length} Stücke</span>
                          </div>
                          <div className="row gap-1">
                            <button
                              className="btn btn-secondary btn-xs"
                              disabled={slProjs.length === 0}
                              onClick={() => void handleExportSetlistPdf(sl)}
                              title="Alle Stücke der Setlist als gemeinsames A4-PDF exportieren"
                            >
                              <Printer size={13} /> Sammel-PDF
                            </button>
                            <button
                              className="btn btn-secondary btn-xs"
                              disabled={slProjs.length === 0}
                              onClick={() => void handleExportSetlistBundle(sl)}
                              title="Komplette Konzertmappe als .musiscan.json teilen/sichern"
                            >
                              <Download size={13} /> Exportieren
                            </button>
                            <button
                              className="btn btn-secondary btn-xs"
                              disabled={slProjs.length === 0}
                              onClick={() => handleExportSetlistCsv(sl, slProjs)}
                              title="Programm-Ablauf als CSV-Tabelle exportieren"
                            >
                              CSV
                            </button>
                            <button
                              className="btn btn-primary btn-xs"
                              disabled={slProjs.length === 0}
                              onClick={() => startSetlistPractice(sl)}
                            >
                              <Play size={13} /> Programm starten
                            </button>
                            <button
                              className="btn-icon danger-hover"
                              onClick={() => setSetlists(scoreLibraryStore.deleteSetlist(sl.id))}
                              title="Setlist löschen"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </div>

                        {slProjs.length === 0 ? (
                          <p className="muted tiny">
                            Noch leer – nutze das Setlist-Symbol bei einem Stück oder wähle unten.
                          </p>
                        ) : (
                          <div className="library-list">
                            {slProjs.map((sp, sIdx) => (
                              <div
                                key={sp.id}
                                className="library-row"
                                draggable
                                onDragStart={() =>
                                  setDragSetlistItem({ setlistId: sl.id, index: sIdx })
                                }
                                onDragOver={(e) => {
                                  if (dragSetlistItem?.setlistId === sl.id) {
                                    e.preventDefault();
                                  }
                                }}
                                onDrop={(e) => {
                                  e.preventDefault();
                                  if (
                                    dragSetlistItem &&
                                    dragSetlistItem.setlistId === sl.id &&
                                    dragSetlistItem.index !== sIdx
                                  ) {
                                    setSetlists(
                                      scoreLibraryStore.reorderProjectInSetlist(
                                        sl.id,
                                        dragSetlistItem.index,
                                        sIdx
                                      )
                                    );
                                  }
                                  setDragSetlistItem(null);
                                }}
                                onDragEnd={() => setDragSetlistItem(null)}
                              >
                                <span
                                  className="drag-handle"
                                  title="Ziehen zum Verschieben"
                                  aria-label="Reihenfolge verschieben"
                                >
                                  <GripVertical size={15} />
                                </span>
                                <span className="tiny muted" style={{ width: 18 }}>
                                  {sIdx + 1}.
                                </span>
                                <div
                                  className="library-row-main"
                                  onClick={() => startSetlistPractice(sl, sp.id)}
                                >
                                  <strong className="truncate">{sp.name}</strong>
                                  <span className="tiny muted truncate">
                                    {sp.artist || 'Unbekannt'}
                                    {sp.musical_key ? ` · ${sp.musical_key}` : ''}
                                  </span>
                                </div>
                                <div className="row gap-1" style={{ flexWrap: 'nowrap' }}>
                                  {(() => {
                                    const ov = sl.item_overrides?.[sp.id] || {};
                                    return (
                                      <>
                                        <input
                                          type="number"
                                          min={-12}
                                          max={12}
                                          value={ov.transposeSemitones ?? 0}
                                          onClick={(e) => e.stopPropagation()}
                                          onChange={(e) =>
                                            setSetlists(
                                              scoreLibraryStore.setSetlistItemOverride(sl.id, sp.id, {
                                                transposeSemitones: parseInt(e.target.value, 10) || 0,
                                              })
                                            )
                                          }
                                          title="Transposition (Halbtöne)"
                                          className="compact-tool-select"
                                          style={{ width: 42, fontSize: 10.5, padding: '2px 4px' }}
                                        />
                                        <input
                                          type="number"
                                          min={0}
                                          max={9}
                                          value={ov.capo ?? 0}
                                          onClick={(e) => e.stopPropagation()}
                                          onChange={(e) =>
                                            setSetlists(
                                              scoreLibraryStore.setSetlistItemOverride(sl.id, sp.id, {
                                                capo: Math.max(0, Math.min(9, parseInt(e.target.value, 10) || 0)),
                                              })
                                            )
                                          }
                                          title="Capo-Bund (0–9)"
                                          className="compact-tool-select"
                                          style={{ width: 38, fontSize: 10.5, padding: '2px 4px' }}
                                        />
                                        <input
                                          type="number"
                                          min={0}
                                          max={240}
                                          placeholder="BPM"
                                          value={ov.bpm ?? ''}
                                          onClick={(e) => e.stopPropagation()}
                                          onChange={(e) =>
                                            setSetlists(
                                              scoreLibraryStore.setSetlistItemOverride(sl.id, sp.id, {
                                                bpm: e.target.value
                                                  ? Math.max(40, Math.min(240, parseInt(e.target.value, 10) || 0))
                                                  : undefined,
                                              })
                                            )
                                          }
                                          title="Tempo-Override (BPM)"
                                          className="compact-tool-select"
                                          style={{ width: 48, fontSize: 10.5, padding: '2px 4px' }}
                                        />
                                      </>
                                    );
                                  })()}
                                </div>
                                <div className="row gap-1">
                                  <button
                                    type="button"
                                    className="btn-icon"
                                    disabled={sIdx === 0}
                                    onClick={() =>
                                      setSetlists(scoreLibraryStore.moveProjectInSetlist(sl.id, sIdx, -1))
                                    }
                                    title="Nach oben"
                                  >
                                    <ArrowUp size={12} />
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-icon"
                                    disabled={sIdx === slProjs.length - 1}
                                    onClick={() =>
                                      setSetlists(scoreLibraryStore.moveProjectInSetlist(sl.id, sIdx, 1))
                                    }
                                    title="Nach unten"
                                  >
                                    <ArrowDown size={12} />
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-icon danger-hover"
                                    onClick={() =>
                                      setSetlists(scoreLibraryStore.toggleProjectInSetlist(sl.id, sp.id))
                                    }
                                    title="Aus Setlist entfernen"
                                  >
                                    <X size={13} />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="row gap-1 wrap">
                          <select
                            className="audio-select"
                            value=""
                            onChange={(e) => {
                              if (e.target.value) {
                                setSetlists(
                                  scoreLibraryStore.toggleProjectInSetlist(sl.id, e.target.value)
                                );
                              }
                            }}
                          >
                            <option value="">+ Stück zu „{sl.name}“ hinzufügen…</option>
                            {projects
                              .filter((p) => !sl.project_ids.includes(p.id))
                              .map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                  {p.artist ? ` – ${p.artist}` : ''}
                                </option>
                              ))}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : projects.length === 0 ? (
                <div className="empty-state">
                  <FileMusic size={38} className="muted" />
                  <h3>Noch keine Noten gespeichert</h3>
                  <p className="muted small">
                    Starte einen neuen Scan (Kamera, Bild oder PDF) oder importiere MusicXML.
                  </p>
                  <div className="row gap-2 wrap" style={{ justifyContent: 'center' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => setActiveOverlay('scan')}
                    >
                      <ScanLine size={16} /> Neuen Scan starten
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => importInputRef.current?.click()}
                    >
                      <Upload size={16} /> MusicXML importieren
                    </button>
                  </div>
                </div>
              ) : (
                groupedProjects.map((group) => (
                  <section key={group.label} className="library-section">
                    {groupBy !== 'none' && <h3 className="group-heading-lg">{group.label}</h3>}
                    {group.items.length === 0 ? (
                      <p className="muted small" style={{ padding: '0.5rem' }}>
                        Keine Stücke in dieser Ansicht gefunden.
                      </p>
                    ) : libraryLayout === 'list' ? (
                      <div className="library-list-card">
                        {group.items.map((proj) => {
                          const isSelected = activeProject?.id === proj.id;
                          return (
                            <div
                              key={`${group.label}-${proj.id}`}
                              className={`library-row ${isSelected ? 'selected' : ''}`}
                            >
                              {batchMode && (
                                <input
                                  type="checkbox"
                                  className="lib-row-check"
                                  checked={batchSelectedIds.includes(proj.id)}
                                  onChange={() => toggleBatchSelect(proj.id)}
                                  onClick={(e) => e.stopPropagation()}
                                  aria-label={`${proj.name} auswählen`}
                                />
                              )}
                              <button
                                type="button"
                                className={`star-btn ${proj.favorite ? 'filled' : ''}`}
                                onClick={() => toggleFavorite(proj)}
                                title={
                                  proj.favorite ? 'Aus Favoriten entfernen' : 'Als Favorit markieren'
                                }
                              >
                                <Star size={16} fill={proj.favorite ? 'currentColor' : 'none'} />
                              </button>

                              <div
                                className="library-row-main"
                                onClick={() => {
                                  if (batchMode) {
                                    toggleBatchSelect(proj.id);
                                    return;
                                  }
                                  setActiveSetlistId(null);
                                  openProjectOverlay(proj, null);
                                }}
                              >
                                <div className="row gap-1" style={{ minWidth: 0 }}>
                                  <strong className="truncate">{proj.name}</strong>
                                  {proj.voice_label && (
                                    <span className="mini-voice">{proj.voice_label}</span>
                                  )}
                                  {proj.musical_key && (
                                    <span className="mini-key">{proj.musical_key}</span>
                                  )}
                                </div>
                                <div className="row gap-1 wrap tiny muted">
                                  <span className="truncate">
                                    {proj.artist || 'Unbekannt'}
                                    {proj.genre ? ` · ${proj.genre}` : ''}
                                  </span>
                                  {!proj.has_merged_musicxml && (
                                    <span className="text-amber">· Vorlage</span>
                                  )}
                                  {proj.difficulty && proj.difficulty > 0 ? (
                                    <span className="text-amber">
                                      · {'★'.repeat(proj.difficulty)}
                                    </span>
                                  ) : null}
                                </div>
                              </div>

                              <div style={{ position: 'relative' }}>
                                <button
                                  type="button"
                                  className="btn-icon"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setOpenProjMenuId((cur) => (cur === proj.id ? null : proj.id));
                                  }}
                                  title="Optionen"
                                  aria-label="Projekt-Optionen"
                                >
                                  <MoreVertical size={16} />
                                </button>
                                {openProjMenuId === proj.id && (
                                  <div
                                    className="proj-more-menu"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenProjMenuId(null);
                                        openProjectOverlay(proj, 'detail');
                                      }}
                                    >
                                      <Edit3 size={14} /> Details / Bearbeiten
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenProjMenuId(null);
                                        void handleDuplicateAsTemplate(proj);
                                      }}
                                    >
                                      <Copy size={14} /> Kopieren (als Vorlage)
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenProjMenuId(null);
                                        setSetlistModalProjectId(proj.id);
                                      }}
                                    >
                                      <ListMusic size={14} /> Zu Setlist
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenProjMenuId(null);
                                        setShareFormat('musiscan');
                                        setShareModalProject(proj);
                                      }}
                                    >
                                      <Share2 size={14} /> Teilen…
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenProjMenuId(null);
                                        void handleExportProjectArchive(proj);
                                      }}
                                    >
                                      <Download size={14} /> Schnell-Export
                                    </button>
                                    <button
                                      type="button"
                                      className="danger"
                                      onClick={() => {
                                        setOpenProjMenuId(null);
                                        requestDeleteProject(proj);
                                      }}
                                    >
                                      <Trash2 size={14} /> Löschen
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="library-grid">
                        {group.items.map((proj) => {
                          const isSelected = activeProject?.id === proj.id;
                          return (
                            <div
                              key={`${group.label}-${proj.id}`}
                              className={`library-card ${isSelected ? 'selected' : ''}`}
                            >
                              <div className="row between" style={{ alignItems: 'flex-start' }}>
                                <div style={{ minWidth: 0 }}>
                                  <div className="row gap-1">
                                    {batchMode && (
                                      <input
                                        type="checkbox"
                                        className="lib-row-check"
                                        checked={batchSelectedIds.includes(proj.id)}
                                        onChange={() => toggleBatchSelect(proj.id)}
                                        aria-label={`${proj.name} auswählen`}
                                      />
                                    )}
                                    <button
                                      type="button"
                                      className={`star-btn ${proj.favorite ? 'filled' : ''}`}
                                      onClick={() => toggleFavorite(proj)}
                                    >
                                      <Star size={14} fill={proj.favorite ? 'currentColor' : 'none'} />
                                    </button>
                                    <strong className="library-card-title truncate">
                                      {proj.name}
                                    </strong>
                                  </div>
                                  <div className="muted small truncate">
                                    {proj.artist || 'Unbekannter Interpret'}
                                    {proj.genre ? ` · ${proj.genre}` : ''}
                                    {proj.musical_key ? ` · ${proj.musical_key}` : ''}
                                  </div>
                                </div>
                                <div className="row gap-1">
                                  <button
                                    className="btn-icon"
                                    onClick={() => setSetlistModalProjectId(proj.id)}
                                    title="Zu Setlist hinzufügen"
                                  >
                                    <ListMusic size={15} />
                                  </button>
                                  <button
                                    className="btn-icon danger-hover"
                                    title="Projekt löschen"
                                    onClick={() => requestDeleteProject(proj)}
                                  >
                                    <Trash2 size={15} />
                                  </button>
                                </div>
                              </div>

                              <div className="row gap-1 wrap">
                                {proj.pages.length > 0 ? (
                                  <span className="badge badge-pending">
                                    Vorlage ({proj.pages.length} S.)
                                  </span>
                                ) : (
                                  <span className="badge badge-pending">Ohne Vorlage</span>
                                )}
                                {proj.has_merged_musicxml ? (
                                  <span className="badge badge-done">
                                    <CheckCircle2 size={11} /> MusicXML ({proj.total_measures} T.)
                                  </span>
                                ) : (
                                  <span className="badge badge-warn">
                                    <Clock size={11} /> Noch nicht erkannt
                                  </span>
                                )}
                              </div>

                              {proj.tags.length > 0 && (
                                <div className="row gap-1 wrap">
                                  {proj.tags.map((t) => (
                                    <span key={t} className="mini-tag">
                                      {t}
                                    </span>
                                  ))}
                                </div>
                              )}

                              <div className="library-card-actions">
                                <button
                                  className="btn btn-primary btn-sm"
                                  disabled={!proj.has_merged_musicxml && proj.pages.length === 0}
                                  onClick={() => {
                                    setActiveSetlistId(null);
                                    openProjectOverlay(proj, null);
                                  }}
                                >
                                  <Play size={14} /> Öffnen
                                </button>
                                <button
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => openProjectOverlay(proj, 'detail')}
                                >
                                  <Edit3 size={14} /> Details
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {/* 2. NEUER SCAN & IMPORT OVERLAY */}
      {activeOverlay === 'scan' && (
        <div className="studio-sheet-backdrop" onClick={() => setActiveOverlay(null)}>
          <section
            className="studio-sheet-modal studio-scan-popup"
            onClick={(e) => e.stopPropagation()}
            aria-label="Neuer Scan & Import"
          >
            <div className="studio-sheet-header">
              <div className="row gap-2">
                <ScanLine size={18} className="text-sky" />
                <h2>Neuer Scan &amp; Import</h2>
              </div>
              <button
                type="button"
                className="btn-icon"
                onClick={() => setActiveOverlay(null)}
                title="Schließen"
              >
                <X size={18} />
              </button>
            </div>

            <div className="studio-sheet-body">
              <div
                className={`dropzone studio-dropzone ${isDragging ? 'dragging' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleNewScanDrop}
              >
                <p className="muted small" style={{ margin: 0 }}>
                  Sammle alle Seiten per Kamera, Bild oder PDF – danach startet die Erkennung in
                  einem Durchgang.
                </p>

                <input
                  type="text"
                  className="scan-title-input"
                  placeholder="Optional: Titel des Stücks (sonst automatisch)"
                  value={newScanTitle}
                  onChange={(e) => setNewScanTitle(e.target.value)}
                />

                <div className="scan-cta-grid">
                  <button
                    className="btn btn-primary scan-big-btn"
                    onClick={() => setCameraMode('new')}
                    disabled={!!busyMessage}
                  >
                    <Camera size={20} />
                    <div>
                      <strong>
                        {stagedPages.length > 0 ? '+ Weitere Seite (Kamera)' : 'Kamera-Scan'}
                      </strong>
                      <span className="tiny">Auto-Scan, Ausrichtungsraster &amp; Serie</span>
                    </div>
                  </button>

                  <button
                    className="btn btn-secondary scan-big-btn"
                    onClick={() => newScanFileInputRef.current?.click()}
                    disabled={!!busyMessage}
                  >
                    <ImagePlus size={20} />
                    <div>
                      <strong>
                        {stagedPages.length > 0 ? '+ Bilder / PDF ergänzen' : 'Bilder / PDF laden'}
                      </strong>
                      <span className="tiny">PNG, JPG oder mehrseitiges PDF</span>
                    </div>
                  </button>
                </div>

                <div className="row gap-1 wrap">
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => importInputRef.current?.click()}
                  >
                    <Download size={13} /> MusicXML / Archiv / Setlist importieren
                  </button>
                </div>
              </div>

              {stagedPages.length > 0 && (
                <div className="card">
                  <div className="row between wrap gap-2">
                    <div>
                      <h3>Scan-Stapel ({stagedPages.length})</h3>
                      <span className="muted tiny">
                        Alle Seiten prüfen und Erkennung starten.
                      </span>
                    </div>
                    <div className="row gap-1 wrap">
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={() => void commitStagedScan(true)}
                        disabled={!!busyMessage || !activeEngineInfo?.available}
                      >
                        <Play size={15} /> Jetzt erkennen ({stagedPages.length})
                      </button>
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => void commitStagedScan(false)}
                        disabled={!!busyMessage}
                      >
                        Nur speichern
                      </button>
                      <button
                        className="btn-icon danger-hover"
                        onClick={clearStagedPages}
                        disabled={!!busyMessage}
                        title="Stapel leeren"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>

                  <div
                    className={`staged-thumbs-grid ${
                      stagedPages.length === 1
                        ? 'cols-1'
                        : stagedPages.length === 2
                          ? 'cols-2'
                          : 'cols-many'
                    }`}
                  >
                    {stagedPages.map((sp, idx) => (
                      <div key={sp.id} className="staged-thumb-card" title={sp.file.name}>
                        {sp.previewUrl ? (
                          <img src={sp.previewUrl} alt={sp.file.name} />
                        ) : (
                          <FileMusic size={28} className="muted" />
                        )}
                        <span className="staged-thumb-badge">{idx + 1}</span>
                        {sp.previewUrl && (
                          <button
                            type="button"
                            className="staged-gear-btn"
                            onClick={() => openStagedImageEditor(sp)}
                            title={t(uiPrefs.lang, 'scan.pageGear')}
                          >
                            <Settings size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="staged-rm-btn"
                          onClick={() => removeStagedPage(sp.id)}
                          title="Seite entfernen"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {capabilities && (
                <div className="engine-grid">
                  {capabilities.engines.map((eng) => (
                    <button
                      key={eng.id}
                      type="button"
                      className={`engine-card ${selectedEngine === eng.id ? 'selected' : ''} ${
                        !eng.available ? 'unavailable' : ''
                      }`}
                      onClick={() => setSelectedEngine(eng.id)}
                    >
                      <div className="row between">
                        <div className="row gap-2">
                          {eng.id === 'hybrid' ? (
                            <Award size={15} className="text-green" />
                          ) : eng.id === 'handwriting' ? (
                            <Sparkles size={15} className="text-violet" />
                          ) : (
                            <Cpu size={15} className="text-sky" />
                          )}
                          <strong>{eng.name}</strong>
                        </div>
                        <span className={`badge ${eng.available ? 'badge-done' : 'badge-warn'}`}>
                          {eng.available ? 'Bereit' : 'Optional'}
                        </span>
                      </div>
                      <p className="muted tiny">{eng.description}</p>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* 3. PROJEKT-DETAILS OVERLAY (3 Sub-Tabs: Seiten & Scan | Infos & Heft | Export) */}
      {activeOverlay === 'detail' && activeProject && (
        <div className="studio-sheet-backdrop" onClick={() => setActiveOverlay(null)}>
          <section
            className="studio-sheet-modal"
            onClick={(e) => e.stopPropagation()}
            aria-label="Projekt-Details"
          >
            <div className="studio-sheet-header">
              <div style={{ minWidth: 0 }}>
                <h2 className="truncate">{activeProject.name}</h2>
                <span className="muted tiny">
                  {activeProject.pages.length} Seite(n)
                  {activeProject.has_merged_musicxml
                    ? ` · ${activeProject.total_measures} Takte erkannt`
                    : ' · Noch nicht erkannt'}
                </span>
              </div>
              <div className="row gap-1">
                {(activeProject.has_merged_musicxml || activeProject.pages.length > 0) && (
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    onClick={() => {
                      setPracticeStartPageIdx(0);
                      setActiveOverlay(null);
                    }}
                  >
                    <Headphones size={14} /> Ansehen
                  </button>
                )}
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => setActiveOverlay(null)}
                  title="Details schließen"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            <div className="studio-detail-tabs">
              <div className="segmented">
                <button
                  type="button"
                  className={detailSubTab === 'pages' ? 'active' : ''}
                  onClick={() => setDetailSubTab('pages')}
                >
                  Seiten &amp; Scan ({activeProject.pages.length})
                </button>
                <button
                  type="button"
                  className={detailSubTab === 'info' ? 'active' : ''}
                  onClick={() => setDetailSubTab('info')}
                >
                  Infos &amp; Heft
                </button>
                <button
                  type="button"
                  className={detailSubTab === 'export' ? 'active' : ''}
                  onClick={() => setDetailSubTab('export')}
                >
                  Export &amp; Verwalten
                </button>
              </div>
            </div>

            <div className="studio-sheet-body">
              {detailSubTab === 'pages' && (
                <>
                  <div className="row between wrap gap-2">
                    <div className="row gap-1 wrap">
                      <button
                        className="btn btn-secondary btn-xs"
                        onClick={() => setCameraMode('append')}
                        disabled={!!busyMessage}
                      >
                        <Plus size={13} /> <Camera size={13} /> Kamera
                      </button>
                      <button
                        className="btn btn-secondary btn-xs"
                        onClick={() => appendFileInputRef.current?.click()}
                        disabled={!!busyMessage}
                      >
                        <Plus size={13} /> <ImagePlus size={13} /> Datei/PDF
                      </button>
                      {!backendConnected && activeProject.pages.length >= 1 && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          onClick={() => void handleAutoCropAllPages()}
                          disabled={!!busyMessage}
                        >
                          <Crop size={13} /> Auto-Crop
                        </button>
                      )}
                      {!backendConnected && activeProject.pages.length >= 2 && (
                        <>
                          <button
                            type="button"
                            className={`btn btn-secondary btn-xs ${selectingPages ? 'active-chip' : ''}`}
                            onClick={() => {
                              setSelectingPages((v) => !v);
                              setSelectedPageIds([]);
                            }}
                            disabled={!!busyMessage}
                          >
                            <Check size={13} /> {selectingPages ? 'Abbrechen' : 'Seiten wählen'}
                          </button>
                          {selectingPages && selectedPageIds.length > 0 && (
                            <button
                              type="button"
                              className="btn btn-primary btn-xs"
                              onClick={() => void handleCloneSelectedPages()}
                              disabled={!!busyMessage}
                            >
                              <FolderPlus size={13} /> Extrahieren ({selectedPageIds.length})
                            </button>
                          )}
                        </>
                      )}
                    </div>

                    {activeProject.pages.length > 0 && (
                      <div className="row gap-1 wrap">
                        {capabilities && capabilities.engines.length > 1 && (
                          <div className="segmented">
                            {capabilities.engines.map((eng) => (
                              <button
                                key={eng.id}
                                type="button"
                                className={selectedEngine === eng.id ? 'active' : ''}
                                onClick={() => setSelectedEngine(eng.id)}
                                disabled={!!busyMessage || !eng.available}
                              >
                                {eng.short_label}
                              </button>
                            ))}
                          </div>
                        )}
                        {activeProject.has_merged_musicxml &&
                        activeProject.pages.every((p) => p.status === 'done') ? (
                          <>
                            <button
                              type="button"
                              className="btn btn-primary btn-xs"
                              onClick={() => {
                                setPracticeStartPageIdx(0);
                                setActiveOverlay(null);
                              }}
                            >
                              <Headphones size={13} /> Ansehen / Abspielen
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-xs"
                              onClick={() => void handleRecognizeAll(true)}
                              disabled={!!busyMessage || !activeEngineInfo?.available}
                            >
                              <RefreshCw size={13} /> Neu scannen
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              className="btn btn-primary btn-xs"
                              onClick={() => void handleRecognizeAll(false)}
                              disabled={!!busyMessage || !activeEngineInfo?.available}
                            >
                              <Play size={13} /> Erkennen
                            </button>
                            {activeProject.pages.some((p) => p.status === 'done') && (
                              <button
                                className="btn btn-secondary btn-xs"
                                onClick={() => void handleRecognizeAll(true)}
                                disabled={!!busyMessage || !activeEngineInfo?.available}
                              >
                                <RefreshCw size={13} /> Neu
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {activeProject.pages.length === 0 ? (
                    <div className="empty-state" style={{ padding: '1.25rem 1rem' }}>
                      <p className="muted small">
                        Dieses Projekt enthält noch keine Bild- oder PDF-Seiten.
                      </p>
                      <div className="row gap-2 wrap" style={{ justifyContent: 'center' }}>
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => setCameraMode('append')}
                        >
                          <Camera size={15} /> Seite fotografieren
                        </button>
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={() => appendFileInputRef.current?.click()}
                        >
                          <ImagePlus size={15} /> Bilder / PDF anhängen
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className={`pages-grid ${activeProject.pages.length === 1 ? 'single-page' : ''}`}>
                      {activeProject.pages.map((page, index) => {
                        const isPicked = selectedPageIds.includes(page.id);
                        const togglePick = () =>
                          setSelectedPageIds((prev) =>
                            prev.includes(page.id)
                              ? prev.filter((id) => id !== page.id)
                              : [...prev, page.id]
                          );
                        return (
                          <div
                            key={page.id}
                            className={`page-card ${
                              selectingPages
                                ? isPicked
                                  ? 'selected'
                                  : ''
                                : selectedPage?.id === page.id
                                  ? 'selected'
                                  : ''
                            }`}
                            onClick={() => (selectingPages ? togglePick() : setSelectedPageId(page.id))}
                          >
                            <div
                              className="page-thumb-wrap"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (selectingPages) {
                                  togglePick();
                                  return;
                                }
                                setSelectedPageId(page.id);
                                openLightboxAt(index);
                              }}
                            >
                              <span className="page-num">Seite {index + 1}</span>
                              {selectingPages ? (
                                <span className={`page-select-check ${isPicked ? 'checked' : ''}`}>
                                  {isPicked && <Check size={13} />}
                                </span>
                              ) : (
                                <span className="page-fs-badge">
                                  <Maximize2 size={12} />
                                </span>
                              )}
                              {pageImageUrls[page.id] && (
                                <img
                                  src={pageImageUrls[page.id]}
                                  alt={page.filename}
                                  className="page-thumb"
                                  loading="lazy"
                                />
                              )}
                            </div>
                            <div className="page-meta">
                              <strong className="truncate">{page.filename}</strong>
                              <div className="row gap-1 wrap">
                                {page.status === 'done' && (
                                  <span className="badge badge-done">
                                    <CheckCircle2 size={12} /> {page.measure_count} T.
                                  </span>
                                )}
                                {page.status === 'pending' && (
                                  <span className="badge badge-pending">
                                    <Clock size={12} /> Bereit
                                  </span>
                                )}
                                {page.status === 'error' && (
                                  <span className="badge badge-error" title={page.error_message ?? ''}>
                                    <AlertCircle size={12} /> Fehler
                                  </span>
                                )}
                                {page.duration_sec !== null && (
                                  <span className="tiny muted">{page.duration_sec}s</span>
                                )}
                              </div>
                              <div className="page-actions" onClick={(e) => e.stopPropagation()}>
                                <div className="row gap-1">
                                  <button
                                    className="btn-icon"
                                    disabled={index === 0 || !!busyMessage}
                                    onClick={() => void handleMovePage(index, -1)}
                                  >
                                    <ArrowUp size={14} />
                                  </button>
                                  <button
                                    className="btn-icon"
                                    disabled={
                                      index === activeProject.pages.length - 1 || !!busyMessage
                                    }
                                    onClick={() => void handleMovePage(index, 1)}
                                  >
                                    <ArrowDown size={14} />
                                  </button>
                                </div>
                                <div className="row gap-1">
                                  {!backendConnected && (
                                    <button
                                      className="btn btn-secondary btn-xs"
                                      disabled={!!busyMessage}
                                      onClick={() => void openPageImageEditor(page)}
                                    >
                                      <SlidersHorizontal size={12} /> Bearbeiten
                                    </button>
                                  )}
                                  <button
                                    className="btn btn-secondary btn-xs"
                                    disabled={!!busyMessage || !activeEngineInfo?.available}
                                    onClick={() => void handleRecognizeSingle(page)}
                                  >
                                    <RefreshCw size={12} /> {page.status === 'done' ? 'Neu' : 'Scan'}
                                  </button>
                                  <button
                                    className="btn-icon danger-hover"
                                    disabled={!!busyMessage}
                                    onClick={() => void handleDeletePage(page.id)}
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}

              {detailSubTab === 'info' && (
                <>
                  {libraryFolders.length > 0 && (
                    <div className="row gap-2 wrap" style={{ marginBottom: '0.35rem' }}>
                      <span className="tiny muted row gap-1">
                        <Folder size={13} /> {t(uiPrefs.lang, 'det.folderAssign')}:
                      </span>
                      <select
                        className="audio-select"
                        value={projectFolders[activeProject.id] || ''}
                        onChange={(e) =>
                          handleAssignProjectFolder(activeProject.id, e.target.value)
                        }
                      >
                        <option value="">{t(uiPrefs.lang, 'lib.unfiled')}</option>
                        {libraryFolders.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <ProjectMetadataEditor
                    project={activeProject}
                    taxonomy={taxonomy}
                    onSave={async (patch) => {
                      const { musical_key, difficulty, notes, voice_label, ...basePatch } = patch;
                      scoreLibraryStore.saveProjectMeta(activeProject.id, {
                        musical_key,
                        difficulty,
                        notes,
                        voice_label,
                      });
                      const updated = backendConnected
                        ? await api.updateProject(activeProject.id, basePatch)
                        : await localStore.updateProject(activeProject.id, basePatch);
                      syncProject(updated);
                      void refreshTaxonomy(backendConnected);
                    }}
                  />

                  {activeProject.pages.length >= 2 && (
                    <div className="card" style={{ marginTop: '0.65rem' }}>
                      <div className="row between wrap gap-2" style={{ marginBottom: '0.5rem' }}>
                        <div>
                          <h3>Lesezeichen / Stücke im Heft</h3>
                          <span className="muted tiny">
                            Markiere Sätze oder Nummern für direkten Sprung.
                          </span>
                        </div>
                        <div className="row gap-1">
                          <input
                            ref={bookmarkCsvInputRef}
                            type="file"
                            accept=".csv,.txt"
                            style={{ display: 'none' }}
                            onChange={handleImportBookmarksCsv}
                          />
                          <button
                            type="button"
                            className="btn btn-secondary btn-xs"
                            onClick={() => bookmarkCsvInputRef.current?.click()}
                          >
                            <Upload size={12} /> CSV Import
                          </button>
                          {bookmarks.length > 0 && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-xs"
                              onClick={handleExportBookmarksCsv}
                            >
                              <Download size={12} /> CSV Export
                            </button>
                          )}
                        </div>
                      </div>
                      <form className="row gap-1 wrap" onSubmit={handleAddBookmark}>
                        <input
                          type="text"
                          placeholder="Titel / Satz (z. B. Allegro, Nr. 4)…"
                          value={newBookmarkTitle}
                          onChange={(e) => setNewBookmarkTitle(e.target.value)}
                          style={{ flex: '1 1 180px' }}
                        />
                        <label className="row gap-1 tiny muted">
                          Ab S.
                          <input
                            type="number"
                            min={1}
                            max={activeProject.pages.length}
                            value={newBookmarkPage}
                            onChange={(e) =>
                              setNewBookmarkPage(Math.max(1, parseInt(e.target.value, 10) || 1))
                            }
                            style={{ width: 64 }}
                          />
                        </label>
                        <button
                          type="submit"
                          className="btn btn-secondary btn-sm"
                          disabled={!newBookmarkTitle.trim()}
                        >
                          <Bookmark size={14} /> Merken
                        </button>
                      </form>

                      {bookmarks.length > 0 && (
                        <div className="bookmark-list">
                          {bookmarks.map((bm) => (
                            <div key={bm.id} className="bookmark-item">
                              <button
                                type="button"
                                className="btn btn-secondary btn-xs"
                                style={{ flex: 1, justifyContent: 'space-between' }}
                                onClick={() =>
                                  openProjectOverlay(activeProject, null, bm.startPage - 1)
                                }
                              >
                                <span className="row gap-1">
                                  <Bookmark size={13} className="text-sky" />
                                  <strong>{bm.title}</strong>
                                </span>
                                <span className="tiny muted">S. {bm.startPage} →</span>
                              </button>
                              <button
                                type="button"
                                className="btn-icon danger-hover"
                                onClick={() => handleDeleteBookmark(bm.id)}
                                title="Lesezeichen löschen"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {detailSubTab === 'export' && (
                <div className="studio-popup-section">
                  <div className="row gap-2 wrap">
                    {activeUrls.mergedXml && (
                      <>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void handleExportScorePdf(activeProject)}
                          disabled={!!busyMessage || exportingPdf}
                        >
                          <FileDown size={14} />{' '}
                          {exportingPdf ? 'Erstelle PDF…' : t(uiPrefs.lang, 'det.exportScorePdf')}
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void handleExportProjectWav(activeProject)}
                          disabled={!!busyMessage || exportingWav}
                        >
                          <FileAudio size={14} />{' '}
                          {exportingWav ? 'Rendere…' : t(uiPrefs.lang, 'det.exportWav')}
                        </button>
                        <a
                          className="btn btn-secondary btn-sm"
                          href={activeUrls.mergedXml}
                          download={`${activeProject.name.replace(/[^\w\däöüÄÖÜß-]+/g, '_')}.musicxml`}
                        >
                          <Download size={14} /> MusicXML
                        </a>
                      </>
                    )}
                    {activeUrls.mergedMidi && (
                      <a
                        className="btn btn-secondary btn-sm"
                        href={activeUrls.mergedMidi}
                        download={`${activeProject.name.replace(/[^\w\däöüÄÖÜß-]+/g, '_')}.mid`}
                      >
                        <Download size={14} /> MIDI
                      </a>
                    )}
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => void handleExportProjectArchive(activeProject)}
                      disabled={!!busyMessage}
                    >
                      <Download size={14} /> .musiscan.json
                    </button>
                    {activeProject.pages.length > 0 && (
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => void handlePrintAnnotatedProject(activeProject)}
                        disabled={!!busyMessage}
                      >
                        <Printer size={14} /> {t(uiPrefs.lang, 'det.exportPrint')}
                      </button>
                    )}
                  </div>
                  <div className="row gap-2 wrap" style={{ marginTop: '0.35rem' }}>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => setSetlistModalProjectId(activeProject.id)}
                    >
                      <ListMusic size={14} /> Setlists verwalten
                    </button>
                    <button
                      className="btn btn-danger btn-sm"
                      onClick={() => requestDeleteProject(activeProject)}
                      disabled={!!busyMessage}
                    >
                      <Trash2 size={14} /> Projekt dauerhaft löschen
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* 4. SYSTEM, DESIGN, SPRACHE & MIDI POP-UP (Unified Single View) */}
      {activeOverlay === 'theme' && (() => {
        const themeIdx = Math.max(0, THEME_CATALOG.findIndex((tm) => tm.id === uiPrefs.theme));
        const selectThemeWithDefaultAccent = (nextThemeId: UiThemeMode) => {
          const meta = getThemeMeta(nextThemeId);
          setUiPrefs((p) => ({
            ...p,
            theme: nextThemeId,
            accentHex: meta.defaultAccentHex,
          }));
        };
        const cycleTheme = (dir: -1 | 1) => {
          const nextIdx = (themeIdx + dir + THEME_CATALOG.length) % THEME_CATALOG.length;
          selectThemeWithDefaultAccent(THEME_CATALOG[nextIdx].id);
        };
        return (
          <div className="studio-sheet-backdrop" onClick={() => setActiveOverlay(null)}>
            <section
              className="studio-sheet-modal studio-scan-popup"
              onClick={(e) => e.stopPropagation()}
              aria-label={t(uiPrefs.lang, 'sys.title')}
            >
              <div className="studio-sheet-header">
                <div className="row gap-2">
                  <Settings size={18} className="text-sky" />
                  <h2>{t(uiPrefs.lang, 'sys.title')}</h2>
                </div>
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => setActiveOverlay(null)}
                  title="Schließen"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="studio-sheet-body">
                {/* Sprache */}
                <div className="row between wrap gap-2">
                  <span className="tiny muted">{t(uiPrefs.lang, 'sys.langLabel')}</span>
                  <div className="segmented">
                    {(
                      [
                        { id: 'de', label: 'Deutsch' },
                        { id: 'en', label: 'English' },
                      ] as Array<{ id: UiLanguage; label: string }>
                    ).map((ln) => (
                      <button
                        key={ln.id}
                        type="button"
                        className={uiPrefs.lang === ln.id ? 'active' : ''}
                        onClick={() => setUiPrefs((p) => ({ ...p, lang: ln.id }))}
                      >
                        {ln.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Unified Design-Thema + Akzentfarbe Card */}
                <div className="studio-popup-section" style={{ gap: '0.5rem' }}>
                  <span className="popup-section-label">Design-Thema &amp; Akzentfarbe (13 Designs)</span>
                  <div className="row gap-1" style={{ alignItems: 'center' }}>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => cycleTheme(-1)}
                      title="Vorheriges Design"
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <select
                      className="audio-select"
                      style={{ flex: 1, minWidth: 0 }}
                      value={uiPrefs.theme}
                      onChange={(e) => selectThemeWithDefaultAccent(e.target.value as UiThemeMode)}
                    >
                      <optgroup label="Dunkel & Studio / Akzent">
                        {THEME_CATALOG.filter((tm) => tm.tone === 'dark').map((tm) => (
                          <option key={tm.id} value={tm.id}>
                            {uiPrefs.lang === 'en' ? tm.labelEn : tm.labelDe}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Pastell & Hell">
                        {THEME_CATALOG.filter((tm) => tm.tone === 'light').map((tm) => (
                          <option key={tm.id} value={tm.id}>
                            {uiPrefs.lang === 'en' ? tm.labelEn : tm.labelDe}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => cycleTheme(1)}
                      title="Nächstes Design"
                    >
                      <ChevronRight size={16} />
                    </button>
                    <ColorDotPickerButton
                      wheelSize={156}
                      value={uiPrefs.accentHex || getThemeMeta(uiPrefs.theme).defaultAccentHex}
                      onChange={(hex) => setUiPrefs((p) => ({ ...p, accentHex: hex }))}
                      presets={ACCENT_PRESETS.map((ac) => ac.hex)}
                      title="Akzentfarbe per Farbrad wählen"
                      extraRight={
                        <button
                          type="button"
                          className="ab-btn"
                          onClick={() =>
                            setUiPrefs((p) => ({
                              ...p,
                              accentHex: getThemeMeta(p.theme).defaultAccentHex,
                            }))
                          }
                          title="Design-Standardfarbe wiederherstellen"
                        >
                          Standard
                        </button>
                      }
                    />
                  </div>
                </div>

                {/* MIDI Geräte & Blättern */}
                <div className="midi-settings-block">
                  <div className="row between wrap gap-1">
                    <span className="tiny row gap-1" style={{ fontWeight: 600 }}>
                      <Cable size={14} className="text-sky" /> {t(uiPrefs.lang, 'sys.midiTitle')}
                    </span>
                    <button
                      type="button"
                      className="ab-btn"
                      onClick={() => void refreshSystemMidiPorts()}
                    >
                      {t(uiPrefs.lang, 'sys.midiScan')}
                    </button>
                  </div>
                  {!midiSupported ? (
                    <span className="tiny muted">
                      Web MIDI in dieser WebView nicht aktiv (CoreMIDI vorbereitet).
                    </span>
                  ) : (
                    <>
                      <div className="row gap-1 wrap">
                        <select
                          className="audio-select"
                          value={midiInId}
                          onChange={(e) => {
                            setMidiInId(e.target.value);
                            saveMidiPortSelection(e.target.value, midiOutId);
                            window.dispatchEvent(new CustomEvent('musiscan:midi-changed'));
                          }}
                        >
                          <option value="">{t(uiPrefs.lang, 'sys.midiIn')}: Aus</option>
                          {midiInputs.map((p) => (
                            <option key={p.id} value={p.id}>
                              In: {p.name}
                            </option>
                          ))}
                        </select>
                        <select
                          className="audio-select"
                          value={midiOutId}
                          onChange={(e) => {
                            setMidiOutId(e.target.value);
                            saveMidiPortSelection(midiInId, e.target.value);
                            window.dispatchEvent(new CustomEvent('musiscan:midi-changed'));
                          }}
                        >
                          <option value="">{t(uiPrefs.lang, 'sys.midiOut')}: Aus</option>
                          {midiOutputs.map((p) => (
                            <option key={p.id} value={p.id}>
                              Out: {p.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      {midiInId && (
                        <div className="row gap-1 wrap">
                          {(
                            [
                              { id: 'prev', label: t(uiPrefs.lang, 'sys.midiPrev') },
                              { id: 'next', label: t(uiPrefs.lang, 'sys.midiNext') },
                              { id: 'playPause', label: t(uiPrefs.lang, 'sys.midiPlay') },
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

                {/* Server / Erkennungs-Engine */}
                <div className="card" style={{ marginTop: '0.15rem' }}>
                  <div className="row gap-2 small" style={{ marginBottom: '0.45rem' }}>
                    <Globe size={15} className="text-sky" />
                    <span>{t(uiPrefs.lang, 'sys.serverLabel')}</span>
                  </div>
                  <form onSubmit={handleSaveBackendUrl} className="row gap-2 wrap">
                    <input
                      type="url"
                      placeholder="http://localhost:8000"
                      value={backendUrlInput}
                      onChange={(e) => setBackendUrlInput(e.target.value)}
                      className="url-input"
                      style={{ flex: 1, padding: '0.35rem 0.6rem', fontSize: '0.82rem' }}
                    />
                    <button type="submit" className="btn btn-primary btn-xs">
                      {t(uiPrefs.lang, 'sys.save')}
                    </button>
                  </form>
                </div>

                {/* Native Offline-Erkennungspakete (Desktop / Android / iOS) */}
                {isTauriNative() && (
                  <div className="card" style={{ marginTop: '0.15rem' }}>
                    <div className="row between wrap gap-2" style={{ marginBottom: '0.45rem' }}>
                      <div className="row gap-2 small">
                        <Download size={15} className="text-sky" />
                        <strong>Offline-Erkennungspakete</strong>
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() =>
                          void getTauriModelStatus().then((st) => st && setNativeModelStatus(st))
                        }
                        disabled={!!downloadingModelMode}
                      >
                        <RefreshCw size={12} /> Prüfen
                      </button>
                    </div>
                    <div className="model-mgr-list">
                      <div className="model-mgr-row">
                        <div className="model-mgr-info">
                          <span className="small">
                            <strong>Drucknoten (Standard)</strong>
                          </span>
                          <span className="tiny muted">
                            {nativeModelStatus?.standard_installed
                              ? `Installiert · ${nativeModelStatus.standard_size_mb} MB`
                              : 'Noch nicht geladen (~160 MB)'}
                          </span>
                        </div>
                        <button
                          type="button"
                          className={`btn btn-xs ${
                            nativeModelStatus?.standard_installed ? 'btn-secondary' : 'btn-primary'
                          }`}
                          onClick={() => void handleDownloadNativeModel('standard')}
                          disabled={!!downloadingModelMode}
                        >
                          {downloadingModelMode === 'standard'
                            ? `${modelDownloadPct}%`
                            : nativeModelStatus?.standard_installed
                              ? 'Prüfen'
                              : 'Laden'}
                        </button>
                      </div>
                      <div className="model-mgr-row">
                        <div className="model-mgr-info">
                          <span className="small">
                            <strong>Handschrift-Paket v7</strong>
                          </span>
                          <span className="tiny muted">
                            {nativeModelStatus?.handwriting_v7_installed
                              ? `Installiert · ${nativeModelStatus.handwriting_v7_size_mb} MB${nativeModelStatus.segnet_hw_v2_installed ? ' (inkl. SegNet-HW v2)' : ''}`
                              : 'Noch nicht geladen (~261 MB inkl. SegNet-HW v2)'}
                          </span>
                        </div>
                        <button
                          type="button"
                          className={`btn btn-xs ${
                            nativeModelStatus?.handwriting_v7_installed
                              ? 'btn-secondary'
                              : 'btn-primary'
                          }`}
                          onClick={() => void handleDownloadNativeModel('handwriting')}
                          disabled={!!downloadingModelMode}
                        >
                          {downloadingModelMode === 'handwriting'
                            ? `${modelDownloadPct}%`
                            : nativeModelStatus?.handwriting_v7_installed
                              ? 'Prüfen'
                              : 'v7 laden'}
                        </button>
                      </div>
                    </div>
                    {modelDownloadMsg && (
                      <div className="batch-progress-wrap" style={{ marginTop: '0.5rem' }}>
                        <div className="batch-progress-bar">
                          <div
                            className="batch-progress-fill"
                            style={{ width: `${Math.max(4, Math.min(100, modelDownloadPct))}%` }}
                          />
                        </div>
                        <span className="tiny muted">{modelDownloadMsg}</span>
                      </div>
                    )}
                    {modelDownloadError && (
                      <div
                        className="tiny"
                        style={{
                          marginTop: '0.45rem',
                          color: '#ef4444',
                          wordBreak: 'break-word',
                        }}
                      >
                        {modelDownloadError}
                      </div>
                    )}
                  </div>
                )}

                {/* Über MusiScan & Open-Source Lizenzen */}
                <details className="card licenses-card">
                  <summary className="licenses-summary">
                    <span className="row gap-2 small">
                      <Info size={15} className="text-sky" />
                      <strong>{t(uiPrefs.lang, 'sys.aboutLicenses')}</strong>
                    </span>
                    <span className="badge">v0.9.22</span>
                  </summary>
                  <div className="licenses-body">
                    <p className="tiny muted">
                      MusiScan – Lokales Noten-OCR-, Editions- und Übe-Studio (Offline-First).
                    </p>
                    <div className="licenses-block">
                      <div className="tiny">
                        <strong>OMR-Erkennung &amp; Modelle</strong>
                      </div>
                      <p className="tiny muted">
                        Uses homr (https://github.com/liebharc/homr), licensed under AGPL-3.0 (with
                        homr app permission).
                      </p>
                      <p className="tiny muted">
                        homr model weights by the homr contributors,
                        https://github.com/liebharc/homr, licensed under CC BY-SA 4.0.
                      </p>
                    </div>
                    <div className="licenses-block">
                      <div className="tiny">
                        <strong>Kernbibliotheken (MIT / BSD / Apache-2.0 / ISC)</strong>
                      </div>
                      <ul className="licenses-list tiny muted">
                        <li>Tauri (MIT / Apache-2.0)</li>
                        <li>React &amp; Vite (MIT)</li>
                        <li>OpenSheetMusicDisplay (BSD-3-Clause)</li>
                        <li>VexFlow (MIT)</li>
                        <li>@tonejs/midi &amp; Tone.js (MIT)</li>
                        <li>ONNX Runtime / onnxruntime-web (MIT)</li>
                        <li>XNNPACK (BSD-3-Clause)</li>
                        <li>pdfjs-dist (Apache-2.0)</li>
                        <li>smplr &amp; lucide-react (MIT / ISC)</li>
                      </ul>
                    </div>
                  </div>
                </details>

                {installPrompt && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={handleInstallPwa}
                  >
                    <Smartphone size={15} /> {t(uiPrefs.lang, 'sys.appInstall')}
                  </button>
                )}
              </div>
            </section>
          </div>
        );
      })()}

      {/* Fullscreen Original-Vorlage (Image / Multi-Page PDF) Lightbox */}
      {lightboxPageIdx !== null && originalPages[lightboxPageIdx] && (
        <div className="lightbox-fullscreen">
          <div className="lightbox-bar">
            <strong className="truncate" style={{ flex: 1 }}>
              Seite {lightboxPageIdx + 1} / {originalPages.length} ·{' '}
              {originalPages[lightboxPageIdx].filename}
            </strong>
            <div className="row gap-1">
              <button
                className="btn-icon"
                onClick={() => setLightboxZoom((z) => Math.max(0.5, +(z - 0.2).toFixed(2)))}
                title="Verkleinern"
              >
                <ZoomOut size={16} />
              </button>
              <span className="tiny muted">{Math.round(lightboxZoom * 100)}%</span>
              <button
                className="btn-icon"
                onClick={() => setLightboxZoom((z) => Math.min(2.5, +(z + 0.2).toFixed(2)))}
                title="Vergrößern"
              >
                <ZoomIn size={16} />
              </button>
              {originalPages.length > 1 && (
                <>
                  <button
                    className="btn btn-secondary btn-xs"
                    disabled={lightboxPageIdx === 0}
                    onClick={() => setLightboxPageIdx((i) => Math.max(0, (i ?? 0) - 1))}
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    className="btn btn-secondary btn-xs"
                    disabled={lightboxPageIdx >= originalPages.length - 1}
                    onClick={() =>
                      setLightboxPageIdx((i) =>
                        Math.min(originalPages.length - 1, (i ?? 0) + 1)
                      )
                    }
                  >
                    <ChevronRight size={14} />
                  </button>
                </>
              )}
              {!backendConnected && activeProject && (
                <button
                  className="btn btn-secondary btn-xs"
                  onClick={() => {
                    const p = activeProject.pages[lightboxPageIdx];
                    setLightboxPageIdx(null);
                    if (p) void openPageImageEditor(p);
                  }}
                  title="Seite zuschneiden, entzerren, Schatten entfernen & Kontrast anpassen"
                >
                  <SlidersHorizontal size={14} /> Bearbeiten
                </button>
              )}
              <button
                className="btn btn-secondary btn-xs"
                onClick={() => setLightboxPageIdx(null)}
              >
                <X size={15} /> Schließen
              </button>
            </div>
          </div>
          <div ref={lightboxBodyRef} className={`lightbox-body ${lightboxZoom <= 1.01 ? 'fit-full' : ''}`}>
            <img
              src={originalPages[lightboxPageIdx].url}
              alt={originalPages[lightboxPageIdx].filename}
              className={lightboxZoom <= 1.01 ? 'lightbox-img-fit' : ''}
              style={
                lightboxZoom <= 1.01
                  ? undefined
                  : { width: `${Math.round(lightboxZoom * 100)}%`, maxWidth: 'none' }
              }
            />
          </div>
        </div>
      )}

      {/* Retroactive Page Crop & Shadow/Contrast Editor Modal */}
      {editingPage && (
        <div className="camera-fullscreen">
          <div className="camera-top-bar">
            <div className="row gap-2" style={{ minWidth: 0 }}>
              <Crop size={18} className="text-sky" />
              <strong className="truncate">Bild zuschneiden · {editingPage.page.filename}</strong>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={savingPageEdit}
              onClick={() => setEditingPage(null)}
            >
              <X size={16} /> Abbrechen
            </button>
          </div>

          <div className="camera-viewport-lg">
            <ImageCropEnhanceEditor
              sourceBlob={editingPage.blob}
              state={pageEditorState}
              onChange={setPageEditorState}
              disabled={savingPageEdit}
            />
          </div>

          <div className="camera-bottom-bar" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
            <div>
              {editingPageHasBackup && (
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={savingPageEdit}
                  onClick={() => void handleRestoreOriginalPage()}
                  title="Ursprüngliches ungeschnittenes Originalbild wiederherstellen"
                >
                  <RotateCcw size={13} /> Original
                </button>
              )}
            </div>
            <div className="row gap-1 wrap">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={savingPageEdit}
                onClick={() => void savePageImageEdit(false)}
              >
                <Check size={15} />{' '}
                {savingPageEdit
                  ? 'Speichere…'
                  : editingPage.projectId === '__staged__'
                    ? 'Übernehmen'
                    : 'Nur speichern'}
              </button>
              {editingPage.projectId !== '__staged__' && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={savingPageEdit}
                  onClick={() => void savePageImageEdit(true)}
                >
                  <RefreshCw size={15} /> Speichern &amp; neu scannen
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Setlist Quick-Assign Modal (inline create) */}
      {setlistModalProjectId && (
        <div
          className="modal-backdrop"
          onClick={() => {
            setSetlistModalProjectId(null);
            setShowSetlistQuickCreate(false);
            setSetlistQuickName('');
          }}
        >
          <div className="modal-card picker-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <strong>Zu Setlist hinzufügen</strong>
              <div className="row gap-1">
                <button
                  type="button"
                  className={`btn-icon ${showSetlistQuickCreate ? 'active-chip' : ''}`}
                  onClick={() => setShowSetlistQuickCreate((v) => !v)}
                  title="Neue Setlist erstellen"
                >
                  <Plus size={17} />
                </button>
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => {
                    setSetlistModalProjectId(null);
                    setShowSetlistQuickCreate(false);
                    setSetlistQuickName('');
                  }}
                >
                  <X size={18} />
                </button>
              </div>
            </div>
            {showSetlistQuickCreate && (
              <form
                className="new-project-form"
                style={{ padding: '0.6rem 0.9rem', borderBottom: '1px solid var(--border)' }}
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = setlistQuickName.trim();
                  if (!clean) return;
                  setSetlists(scoreLibraryStore.upsertSetlist(clean, [setlistModalProjectId]));
                  setSetlistQuickName('');
                  setShowSetlistQuickCreate(false);
                }}
              >
                <input
                  type="text"
                  placeholder="Name der neuen Setlist…"
                  value={setlistQuickName}
                  onChange={(e) => setSetlistQuickName(e.target.value)}
                  autoFocus
                />
                <button type="submit" className="btn btn-primary btn-xs">
                  <Plus size={13} /> Erstellen
                </button>
              </form>
            )}
            <div className="picker-list">
              {setlists.length === 0 ? (
                <p className="muted tiny" style={{ padding: '0.8rem' }}>
                  Noch keine Setlist – tippe oben auf + zum Anlegen.
                </p>
              ) : (
                setlists.map((sl) => {
                  const included = sl.project_ids.includes(setlistModalProjectId);
                  return (
                    <button
                      key={sl.id}
                      type="button"
                      className={`picker-item ${included ? 'active' : ''}`}
                      onClick={() =>
                        setSetlists(
                          scoreLibraryStore.toggleProjectInSetlist(sl.id, setlistModalProjectId)
                        )
                      }
                    >
                      <div className="row gap-2">
                        <ListMusic size={16} className="text-sky" />
                        <strong>{sl.name}</strong>
                        <span className="tiny muted">({sl.project_ids.length})</span>
                      </div>
                      {included && <CheckCircle2 size={16} className="text-green" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Selective Project Share Scope Modal */}
      {shareModalProject && (
        <div
          className="modal-backdrop"
          onClick={() => !isSharingProject && setShareModalProject(null)}
        >
          <div className="modal-card delete-confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="row gap-2">
                <Share2 size={18} className="text-sky" />
                <strong>Projekt teilen · {shareModalProject.name}</strong>
              </div>
              <button
                type="button"
                className="btn-icon"
                onClick={() => !isSharingProject && setShareModalProject(null)}
                disabled={isSharingProject}
              >
                <X size={18} />
              </button>
            </div>
            <div className="delete-confirm-body" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <div className="studio-popup-section">
                <span className="popup-section-label">Format auswählen</span>
                <div className="segmented" style={{ width: '100%' }}>
                  <button
                    type="button"
                    className={shareFormat === 'musiscan' ? 'active' : ''}
                    onClick={() => setShareFormat('musiscan')}
                  >
                    MusiScan
                  </button>
                  <button
                    type="button"
                    className={shareFormat === 'musicxml' ? 'active' : ''}
                    onClick={() => setShareFormat('musicxml')}
                    disabled={!shareModalProject.has_merged_musicxml}
                  >
                    MusicXML
                  </button>
                  <button
                    type="button"
                    className={shareFormat === 'midi' ? 'active' : ''}
                    onClick={() => setShareFormat('midi')}
                    disabled={!shareModalProject.has_merged_midi && !shareModalProject.has_merged_musicxml}
                  >
                    MIDI
                  </button>
                  <button
                    type="button"
                    className={shareFormat === 'scorePdf' ? 'active' : ''}
                    onClick={() => setShareFormat('scorePdf')}
                    disabled={!shareModalProject.has_merged_musicxml}
                  >
                    Partitur-PDF
                  </button>
                  <button
                    type="button"
                    className={shareFormat === 'print' ? 'active' : ''}
                    onClick={() => setShareFormat('print')}
                    disabled={shareModalProject.pages.length === 0}
                  >
                    Druck
                  </button>
                </div>
              </div>

              {shareFormat === 'musiscan' && (
                <div className="studio-popup-section">
                  <span className="popup-section-label">Umfang des geteilten Projekts</span>
                  <label className="row gap-2 small">
                    <input
                      type="checkbox"
                      checked={shareOpts.includePages}
                      onChange={(e) => setShareOpts((o) => ({ ...o, includePages: e.target.checked }))}
                    />
                    Vorlagenbilder / PDF-Seiten ({shareModalProject.pages.length})
                  </label>
                  <label className="row gap-2 small">
                    <input
                      type="checkbox"
                      checked={shareOpts.includeXml}
                      onChange={(e) => setShareOpts((o) => ({ ...o, includeXml: e.target.checked }))}
                    />
                    Erkannte Noten (MusicXML)
                  </label>
                  <label className="row gap-2 small">
                    <input
                      type="checkbox"
                      checked={shareOpts.includeAnnotations}
                      onChange={(e) =>
                        setShareOpts((o) => ({ ...o, includeAnnotations: e.target.checked }))
                      }
                    />
                    Notizen, Marker &amp; Ebenen
                  </label>
                  <label className="row gap-2 small">
                    <input
                      type="checkbox"
                      checked={shareOpts.includeBookmarks}
                      onChange={(e) =>
                        setShareOpts((o) => ({ ...o, includeBookmarks: e.target.checked }))
                      }
                    />
                    Lesezeichen / Heft-Einträge
                  </label>
                </div>
              )}

              <div className="row gap-2" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShareModalProject(null)}
                  disabled={isSharingProject}
                >
                  Abbrechen
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void handleConfirmShareProject()}
                  disabled={isSharingProject}
                >
                  <Share2 size={14} /> {isSharingProject ? 'Teile…' : 'Jetzt teilen'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Folder Batch Import & Convert Queue Modal */}
      {batchImportQueue && (
        <div
          className="modal-backdrop"
          onClick={() => !batchImportRunning && setBatchImportQueue(null)}
        >
          <div className="modal-card batch-import-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="row gap-2">
                <FolderInput size={18} className="text-sky" />
                <strong>{t(uiPrefs.lang, 'lib.batchImport')}</strong>
                <span className="badge">{batchImportQueue.length} Projekt(e)</span>
              </div>
              <button
                type="button"
                className="btn-icon"
                onClick={() => !batchImportRunning && setBatchImportQueue(null)}
                disabled={batchImportRunning}
              >
                <X size={18} />
              </button>
            </div>

            <div className="batch-import-body">
              <div className="studio-popup-section">
                <span className="popup-section-label">Erkennungs-Modus</span>
                <div className="segmented" style={{ width: '100%' }}>
                  <button
                    type="button"
                    className={batchImportEngine === 'handwriting' ? 'active' : ''}
                    onClick={() => setBatchImportEngine('handwriting')}
                    disabled={batchImportRunning}
                  >
                    Handschrift (v6)
                  </button>
                  <button
                    type="button"
                    className={batchImportEngine === 'standard' ? 'active' : ''}
                    onClick={() => setBatchImportEngine('standard')}
                    disabled={batchImportRunning}
                  >
                    Drucknoten
                  </button>
                  <button
                    type="button"
                    className={batchImportEngine === 'none' ? 'active' : ''}
                    onClick={() => setBatchImportEngine('none')}
                    disabled={batchImportRunning}
                  >
                    Nur importieren
                  </button>
                </div>
              </div>

              <div className="batch-item-list">
                {batchImportQueue.map((item) => (
                  <label key={item.id} className={`batch-item-row is-${item.status}`}>
                    <input
                      type="checkbox"
                      checked={item.selected}
                      disabled={batchImportRunning}
                      onChange={(e) =>
                        setBatchImportQueue((prev) =>
                          prev
                            ? prev.map((q) =>
                                q.id === item.id ? { ...q, selected: e.target.checked } : q
                              )
                            : prev
                        )
                      }
                    />
                    <div className="batch-item-info">
                      <div className="row gap-1 wrap">
                        <strong className="small">{item.projectName}</strong>
                        {item.folder && (
                          <span className="badge tiny">
                            <Folder size={10} /> {item.folder}
                          </span>
                        )}
                      </div>
                      <span className="tiny muted">
                        {item.files.length} Datei(en)
                        {item.note ? ` · ${item.note}` : ''}
                      </span>
                    </div>
                    {item.status === 'running' && <Loader2 size={15} className="spin text-sky" />}
                    {item.status === 'done' && <CheckCircle2 size={15} className="text-green" />}
                    {item.status === 'error' && <AlertCircle size={15} className="text-red" />}
                  </label>
                ))}
              </div>

              {batchImportProgress && (
                <div className="batch-progress-wrap">
                  <div className="row between tiny muted">
                    <span>
                      Projekt {batchImportProgress.projIdx} / {batchImportProgress.projTotal}
                    </span>
                    <span>{batchImportProgress.percent}%</span>
                  </div>
                  <div className="batch-progress-bar">
                    <div
                      className="batch-progress-fill"
                      style={{ width: `${Math.max(2, Math.min(100, batchImportProgress.percent))}%` }}
                    />
                  </div>
                  <div className="tiny muted truncate">{batchImportProgress.label}</div>
                </div>
              )}

              {batchImportSummary && (
                <div className="batch-summary tiny">{batchImportSummary}</div>
              )}

              <div className="row gap-2" style={{ justifyContent: 'flex-end' }}>
                {batchImportRunning ? (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => {
                      batchCancelRef.current = true;
                    }}
                  >
                    Abbrechen
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setBatchImportQueue(null)}
                    >
                      Schließen
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void handleRunBatchImport()}
                      disabled={!batchImportQueue.some((it) => it.selected)}
                    >
                      <FolderInput size={14} /> Starten (
                      {batchImportQueue.filter((it) => it.selected).length})
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* In-App Delete Project Confirmation Modal (works reliably on Android WebView & Desktop) */}
      {deleteConfirmProject && (
        <div
          className="modal-backdrop"
          onClick={() => !isDeletingProject && setDeleteConfirmProject(null)}
        >
          <div className="modal-card delete-confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="row gap-2">
                <Trash2 size={18} className="text-red" />
                <strong>Projekt löschen?</strong>
              </div>
              <button
                className="btn-icon"
                onClick={() => !isDeletingProject && setDeleteConfirmProject(null)}
                disabled={isDeletingProject}
              >
                <X size={18} />
              </button>
            </div>
            <div className="delete-confirm-body">
              <p className="small">
                Möchtest du <strong>„{deleteConfirmProject.name}“</strong> inklusive aller{' '}
                {deleteConfirmProject.pages.length} Seite(n), MusicXML- und MIDI-Daten dauerhaft
                löschen?
              </p>
              <div className="row gap-2" style={{ justifyContent: 'flex-end', marginTop: '1rem' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setDeleteConfirmProject(null)}
                  disabled={isDeletingProject}
                >
                  Abbrechen
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => void confirmDeleteProject()}
                  disabled={isDeletingProject}
                >
                  <Trash2 size={14} /> {isDeletingProject ? 'Lösche…' : 'Endgültig löschen'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {cameraMode && (
        <CameraModal
          initialPagesCount={cameraMode === 'new' ? stagedPages.length : 0}
          onCapture={(file) =>
            cameraMode === 'append'
              ? appendFilesToActiveProject([file])
              : stageNewScanFiles([file])
          }
          onClose={() => setCameraMode(null)}
        />
      )}

      {exitHintVisible && (
        <div className="exit-toast" role="status" aria-live="polite">
          Erneut Zurück drücken, um MusiScan zu schließen
        </div>
      )}
    </div>
  );
};

export default App;
