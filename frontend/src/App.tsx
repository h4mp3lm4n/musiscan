import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Cpu,
  FileMusic,
  FolderPlus,
  ImagePlus,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  Clock,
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
} from 'lucide-react';
import { api, getBackendOrigin, setBackendOrigin } from './api';
import { localStore } from './browser/localStore';
import { forscoreStore } from './browser/forscoreStore';
import {
  exportBookmarksCsv,
  exportSetlistCsv,
  openAnnotatedPrintWindow,
  parseBookmarksCsv,
  parseProjectArchive,
  parseSetlistBundle,
  serializeProjectArchive,
  serializeSetlistBundle,
} from './browser/scoreTools';
import { isTauriNative, type OmrCvProgress } from './native/tauriBridge';
import { CameraModal } from './components/CameraModal';
import {
  ImageCropEnhanceEditor,
  type ImageCropEnhanceState,
} from './components/ImageCropEnhanceEditor';
import { ProjectMetadataEditor } from './components/ProjectMetadataEditor';
import { ScorePreview, type OriginalPageAsset } from './components/ScorePreview';
import { ScanProgressOverlay, type LiveCvState } from './components/ScanProgressOverlay';
import {
  cropRectBlob,
  DEFAULT_ENHANCE,
  DEFAULT_QUAD_CORNERS,
  DEFAULT_RECT_CROP,
  detectSheetBoundsRect,
  processPageImageBlob,
} from './utils/imageEnhance';
import { usePinchZoom } from './utils/usePinchZoom';
import {
  applyUiPreferences,
  loadUiPreferences,
  saveUiPreferences,
  type UiAccentId,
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

type AppTab = 'library' | 'scan' | 'detail' | 'practice';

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
  const [activeTab, setActiveTab] = useState<AppTab>('library');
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

  // Resolved URLs for active project
  const [pageImageUrls, setPageImageUrls] = useState<Record<string, string>>({});
  const [activeUrls, setActiveUrls] = useState<{
    mergedXml: string | null;
    mergedMidi: string | null;
    pageXml: string | null;
    pageMidi: string | null;
  }>({ mergedXml: null, mergedMidi: null, pageXml: null, pageMidi: null });

  // Library filtering, forScore Setlists & view mode
  const [groupBy, setGroupBy] = useState<GroupByMode>('none');
  const [libraryLayout, setLibraryLayout] = useState<'list' | 'grid'>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [newProjectName, setNewProjectName] = useState('');
  const [setlists, setSetlists] = useState<SetlistInfo[]>(() => forscoreStore.listSetlists());
  const [newSetlistName, setNewSetlistName] = useState('');
  const [activeSetlistId, setActiveSetlistId] = useState<string | null>(null);
  const [setlistModalProjectId, setSetlistModalProjectId] = useState<string | null>(null);
  const [deleteConfirmProject, setDeleteConfirmProject] = useState<ProjectInfo | null>(null);
  const [isDeletingProject, setIsDeletingProject] = useState(false);

  // Dedicated New-Scan multi-page staging queue (never mutates existing project or blocks between pages!)
  const [newScanTitle, setNewScanTitle] = useState('');
  const [stagedPages, setStagedPages] = useState<
    Array<{ id: string; file: File; previewUrl: string | null }>
  >([]);

  // Modals & Overlays
  const [cameraMode, setCameraMode] = useState<'new' | 'append' | null>(null);
  const [showProjectPicker, setShowProjectPicker] = useState(false);
  const [drawerSearch, setDrawerSearch] = useState('');
  const [drawerTab, setDrawerTab] = useState<'all' | 'fav' | 'bookmarks'>('all');
  const [uiPrefs, setUiPrefs] = useState<UiPreferences>(() => loadUiPreferences());
  const [showThemeMenu, setShowThemeMenu] = useState(false);
  const [lightboxPageIdx, setLightboxPageIdx] = useState<number | null>(null);
  const [lightboxZoom, setLightboxZoom] = useState(1.0);
  const [showNewProjectForm, setShowNewProjectForm] = useState(false);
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
  const [showServerSettings, setShowServerSettings] = useState(false);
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
    activeTab,
    practiceDirty,
    cameraMode,
    editingPage,
    savingPageEdit,
    lightboxPageIdx,
    deleteConfirmProject,
    isDeletingProject,
    setlistModalProjectId,
    showProjectPicker,
    showServerSettings,
  });

  useEffect(() => {
    backStateRef.current = {
      activeTab,
      practiceDirty,
      cameraMode,
      editingPage,
      savingPageEdit,
      lightboxPageIdx,
      deleteConfirmProject,
      isDeletingProject,
      setlistModalProjectId,
      showProjectPicker,
      showServerSettings,
    };
  }, [
    activeTab,
    practiceDirty,
    cameraMode,
    editingPage,
    savingPageEdit,
    lightboxPageIdx,
    deleteConfirmProject,
    isDeletingProject,
    setlistModalProjectId,
    showProjectPicker,
    showServerSettings,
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
    if (activeTab !== 'library') {
      clearExitHint();
    }
  }, [activeTab, clearExitHint]);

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
      if (s.showProjectPicker) {
        setShowProjectPicker(false);
        clearExitHint();
        return 'handled';
      }
      if (s.showServerSettings) {
        setShowServerSettings(false);
        clearExitHint();
        return 'handled';
      }
      if (typeof document !== 'undefined' && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
        clearExitHint();
        return 'handled';
      }

      if (s.activeTab !== 'library') {
        if (s.activeTab === 'practice' && s.practiceDirty) {
          if (!window.confirm('Es gibt ungespeicherte Änderungen an den Noten. Verwerfen?')) {
            clearExitHint();
            return 'handled';
          }
          setPracticeDirty(false);
        }
        setActiveTab('library');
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
        const enriched = forscoreStore.enrichProjects(list);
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
    const enriched = forscoreStore.enrichProjects(list);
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
    setBookmarks(activeProject ? forscoreStore.getBookmarks(activeProject.id) : []);
    setNewBookmarkTitle('');
    setNewBookmarkPage(1);
    setSelectingPages(false);
    setSelectedPageIds([]);
  }, [activeProject?.id]);

  useEffect(() => {
    let cancelled = false;
    const resolveUrls = async () => {
      if (!activeProject) {
        setPageImageUrls({});
        setActiveUrls({ mergedXml: null, mergedMidi: null, pageXml: null, pageMidi: null });
        return;
      }

      if (backendConnected) {
        const imgs: Record<string, string> = {};
        for (const p of activeProject.pages) {
          imgs[p.id] = api.pageImageUrl(activeProject.id, p.id);
        }
        if (cancelled) return;
        setPageImageUrls(imgs);
        setActiveUrls({
          mergedXml: activeProject.has_merged_musicxml
            ? api.mergedMusicXmlUrl(activeProject.id)
            : null,
          mergedMidi: activeProject.has_merged_midi ? api.mergedMidiUrl(activeProject.id) : null,
          pageXml: selectedPage?.has_musicxml
            ? api.pageMusicXmlUrl(activeProject.id, selectedPage.id)
            : null,
          pageMidi: selectedPage?.has_midi
            ? api.pageMidiUrl(activeProject.id, selectedPage.id)
            : null,
        });
      } else {
        const imgs: Record<string, string> = {};
        for (const p of activeProject.pages) {
          const u = await localStore.getPageImageUrl(activeProject.id, p.id);
          if (u) imgs[p.id] = u;
        }
        const [mergedXml, mergedMidi, pageXml, pageMidi] = await Promise.all([
          activeProject.has_merged_musicxml
            ? localStore.getMergedMusicXmlUrl(activeProject.id)
            : Promise.resolve(null),
          activeProject.has_merged_midi
            ? localStore.getMergedMidiUrl(activeProject.id)
            : Promise.resolve(null),
          selectedPage?.has_musicxml
            ? localStore.getPageMusicXmlUrl(activeProject.id, selectedPage.id)
            : Promise.resolve(null),
          selectedPage?.has_midi
            ? localStore.getPageMidiUrl(activeProject.id, selectedPage.id)
            : Promise.resolve(null),
        ]);
        if (cancelled) return;
        setPageImageUrls(imgs);
        setActiveUrls({ mergedXml, mergedMidi, pageXml, pageMidi });
      }
    };
    void resolveUrls();
    return () => {
      cancelled = true;
    };
  }, [activeProject, selectedPage?.id, backendConnected]);

  const handleSaveBackendUrl = (e: React.FormEvent) => {
    e.preventDefault();
    setBackendOrigin(backendUrlInput);
    setShowServerSettings(false);
    void loadInitial();
  };

  const syncProject = (raw: ProjectInfo) => {
    const updated = forscoreStore.enrichProjects([raw])[0];
    setActiveProject(updated);
    setProjects((prev) => {
      const exists = prev.some((p) => p.id === updated.id);
      if (!exists) return [updated, ...prev];
      return prev.map((p) => (p.id === updated.id ? updated : p));
    });
  };

  const toggleFavorite = (proj: ProjectInfo) => {
    const nextFav = !proj.favorite;
    forscoreStore.saveProjectMeta(proj.id, { favorite: nextFav });
    setProjects((prev) => prev.map((p) => (p.id === proj.id ? { ...p, favorite: nextFav } : p)));
    if (activeProject?.id === proj.id) {
      setActiveProject((prev) => (prev ? { ...prev, favorite: nextFav } : null));
    }
  };

  const handleCreateSetlist = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSetlistName.trim()) return;
    setSetlists(forscoreStore.createSetlist(newSetlistName));
    setNewSetlistName('');
  };

  const startSetlistPractice = (sl: SetlistInfo, startProjectId?: string) => {
    const validIds = sl.project_ids.filter((id) => projects.some((p) => p.id === id));
    if (validIds.length === 0) return;
    const firstId = startProjectId && validIds.includes(startProjectId) ? startProjectId : validIds[0];
    const target = projects.find((p) => p.id === firstId);
    if (!target) return;
    setActiveSetlistId(sl.id);
    openProjectIn(target, 'practice');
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
      forscoreStore.savePageTransform(editingPage.projectId, editingPage.page.id, null);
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
      const updated = await localStore.replacePageImage(
        editingPage.projectId,
        editingPage.page.id,
        nextBlob
      );
      syncProject(updated);
      forscoreStore.savePageTransform(editingPage.projectId, editingPage.page.id, {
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
            annotations: forscoreStore.getAnnotations(p.id),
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
          forscoreStore.saveProjectMeta(targetId, {
            musical_key: item.musical_key,
            difficulty: item.difficulty,
            notes: item.notes,
            voice_label: item.voice_label,
          });
          if (Array.isArray(item.annotations) && item.annotations.length > 0) {
            forscoreStore.saveAnnotations(targetId, item.annotations);
          }
          importedIds.push(targetId);
        }
      }
      setSetlists(forscoreStore.upsertSetlist(bundle.setlist_name, importedIds));
      const all = await localStore.listProjects();
      setProjects(forscoreStore.enrichProjects(all));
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

  const handleCreateProject = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const name = newProjectName.trim() || `Partitur ${projects.length + 1}`;
    setErrorBanner(null);
    try {
      const created = backendConnected
        ? await api.createProject(name)
        : await localStore.createProject(name);
      syncProject(created);
      setNewProjectName('');
      setSelectedPageId(null);
      setActiveTab('detail');
      void refreshTaxonomy(backendConnected);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Projekt konnte nicht erstellt werden.');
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
      setSetlists(forscoreStore.removeProjectReferences(projectId));
      const remaining = projects.filter((p) => p.id !== projectId);
      setProjects(remaining);
      if (activeProject?.id === projectId) {
        setActiveProject(remaining[0] ?? null);
        setSelectedPageId(remaining[0]?.pages[0]?.id ?? null);
        if (activeTab === 'detail' || activeTab === 'practice') {
          setActiveTab('library');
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
    setActiveTab('scan');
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
        setActiveTab(recognized.has_merged_musicxml ? 'practice' : 'detail');
      } else {
        setActiveTab('detail');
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
          annotations: forscoreStore.getAnnotations(proj.id),
          stamps: forscoreStore.getStamps(proj.id),
          layers: forscoreStore.getLayers(proj.id),
          jumpLinks: forscoreStore.getJumpLinks(proj.id),
          bookmarks: forscoreStore.getBookmarks(proj.id),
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
      const printLayers = forscoreStore.getLayers(proj.id);
      const layerVisible = (id?: number) =>
        printLayers.find((l) => l.id === (id ?? 1))?.visible ?? true;
      openAnnotatedPrintWindow(
        proj.name,
        urls,
        forscoreStore.getAnnotations(proj.id).filter((a) => layerVisible(a.layer)),
        forscoreStore.getStamps(proj.id).filter((s) => layerVisible(s.layer))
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
    forscoreStore.saveBookmarks(activeProject.id, next);
    setBookmarks(next);
    setNewBookmarkTitle('');
  };

  const handleDeleteBookmark = (bookmarkId: string) => {
    if (!activeProject) return;
    const next = bookmarks.filter((b) => b.id !== bookmarkId);
    forscoreStore.saveBookmarks(activeProject.id, next);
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
      forscoreStore.saveBookmarks(activeProject.id, merged);
      setBookmarks(merged);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'CSV-Import fehlgeschlagen.');
    }
  };

  const handleAutoCropAllPages = async () => {
    if (!activeProject || backendConnected || activeProject.pages.length === 0) return;
    setErrorBanner(null);
    setBusyMessage('Blattränder werden non-destruktiv zugeschnitten…');
    try {
      let latest = activeProject;
      let changedCount = 0;
      for (let i = 0; i < latest.pages.length; i++) {
        const p = latest.pages[i];
        const blob = await localStore.getPageImageBlob(latest.id, p.id);
        if (!blob) continue;
        const bmp = await createImageBitmap(blob);
        const rect = detectSheetBoundsRect(bmp, 0);
        bmp.close();
        if (rect.x <= 0.005 && rect.y <= 0.005 && rect.w >= 0.99 && rect.h >= 0.99) continue;
        const cropped = await cropRectBlob(blob, rect);
        latest = await localStore.replacePageImage(latest.id, p.id, cropped);
        forscoreStore.savePageTransform(latest.id, p.id, {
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

  const safeSwitchTab = (nextTab: AppTab) => {
    if (
      activeTab === 'practice' &&
      practiceDirty &&
      nextTab !== 'practice' &&
      !window.confirm('Es gibt ungespeicherte Änderungen an den Noten. Verwerfen?')
    ) {
      return;
    }
    if (nextTab !== 'practice' && practiceDirty) {
      setPracticeDirty(false);
    }
    setActiveTab(nextTab);
  };

  const handleImportScoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.name.toLowerCase().endsWith('.json')) {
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

        forscoreStore.saveProjectMeta(updated.id, {
          musical_key: ap.musical_key,
          difficulty: ap.difficulty,
          notes: ap.notes,
          voice_label: ap.voice_label,
        });
        if (ap.annotations && ap.annotations.length > 0) {
          forscoreStore.saveAnnotations(updated.id, ap.annotations);
        }
        if (ap.stamps && ap.stamps.length > 0) {
          forscoreStore.saveStamps(updated.id, ap.stamps);
        }
        if (ap.layers && ap.layers.length > 0) {
          forscoreStore.saveLayers(updated.id, ap.layers);
        }
        if (ap.jumpLinks && ap.jumpLinks.length > 0) {
          forscoreStore.saveJumpLinks(updated.id, ap.jumpLinks);
        }
        if (ap.bookmarks && ap.bookmarks.length > 0) {
          forscoreStore.saveBookmarks(updated.id, ap.bookmarks);
        }
        syncProject(updated);
        setPracticeStartPageIdx(0);
        setActiveTab(updated.has_merged_musicxml || updated.pages.length > 0 ? 'practice' : 'detail');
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
      setActiveTab('practice');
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
        setActiveTab('practice');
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
  }, [projects, searchQuery, groupBy]);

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

  const openProjectIn = (proj: ProjectInfo, tab: AppTab, startPageIdx = 0) => {
    if (
      activeTab === 'practice' &&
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
    setActiveTab(tab);
  };

  const originalPages: OriginalPageAsset[] = useMemo(() => {
    if (!activeProject) return [];
    return activeProject.pages
      .map((p) => ({
        id: p.id,
        url: pageImageUrls[p.id] ?? '',
        filename: p.filename,
      }))
      .filter((p) => !!p.url);
  }, [activeProject, pageImageUrls]);

  const openLightboxAt = (idx: number) => {
    setLightboxZoom(1.0);
    setLightboxPageIdx(idx);
  };

  return (
    <div className="app-shell">
      {/* Compact Fixed Top Bar */}
      <header className="topbar">
        <div className="brand" onClick={() => setActiveTab('library')} style={{ cursor: 'pointer' }}>
          <img src="./icon.png" alt="MusiScan Logo" className="brand-logo-img" />
          <div>
            <h1>MusiScan</h1>
            <span className="subtitle hide-xs">Noten-OCR &amp; Übe-Studio</span>
          </div>
        </div>

        {/* Desktop 3-Tab Navigation */}
        <nav className="desktop-nav" aria-label="Hauptnavigation">
          <button
            className={`nav-pill ${activeTab === 'library' || activeTab === 'detail' ? 'active' : ''}`}
            onClick={() => safeSwitchTab('library')}
          >
            <Library size={15} /> Bibliothek
          </button>
          <button
            className={`nav-pill ${activeTab === 'scan' ? 'active' : ''}`}
            onClick={() => safeSwitchTab('scan')}
          >
            <ScanLine size={15} /> Neuer Scan
          </button>
          <button
            className={`nav-pill ${activeTab === 'practice' ? 'active' : ''}`}
            onClick={() => safeSwitchTab('practice')}
          >
            <Headphones size={15} /> Üben
          </button>
        </nav>

        <div className="row gap-1">
          <button
            className="btn btn-primary btn-xs"
            onClick={() => setCameraMode('new')}
            disabled={!!busyMessage}
            title="Neues Stück direkt mit der Kamera scannen"
          >
            <Camera size={15} /> <span className="hide-sm">Neuer Scan</span>
          </button>

          <button
            type="button"
            className={`btn-icon ${showThemeMenu ? 'text-sky' : ''}`}
            onClick={() => {
              setShowThemeMenu((v) => !v);
              setShowServerSettings(false);
            }}
            title="Design, Farben & Nacht-Invertierung anpassen"
          >
            <Palette size={17} />
          </button>

          <button
            className="btn-icon"
            onClick={() => {
              setShowServerSettings((v) => !v);
              setShowThemeMenu(false);
            }}
            title={
              backendConnected
                ? 'Backend aktiv'
                : isTauriNative()
                  ? 'Nativ (Rust + ONNX) aktiv'
                  : 'Browser-Modus aktiv (Einstellungen)'
            }
          >
            {backendConnected || isTauriNative() ? (
              <Cpu size={17} className="text-green" />
            ) : (
              <Settings size={17} />
            )}
          </button>

          {installPrompt && (
            <button
              className="btn btn-secondary btn-xs hide-xs"
              onClick={handleInstallPwa}
              title="Als App installieren"
            >
              <Smartphone size={14} /> Installieren
            </button>
          )}
        </div>
      </header>

      {/* UI Customization Overlay Popover (Theme, Accent, Sheet Invert) */}
      {showThemeMenu && (
        <div className="theme-popover studio-overlay-sheet">
          <div className="row between gap-2">
            <strong className="small row gap-1">
              <Palette size={14} className="text-sky" /> Studio-Design
            </strong>
            <button type="button" className="btn-icon" onClick={() => setShowThemeMenu(false)}>
              <X size={15} />
            </button>
          </div>
          <div className="row gap-1 wrap">
            {(
              [
                { id: 'obsidian', label: 'Obsidian' },
                { id: 'concert', label: 'Konzertsaal' },
                { id: 'daylight', label: 'Daylight' },
              ] as Array<{ id: UiThemeMode; label: string }>
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                className={`btn btn-secondary btn-xs ${uiPrefs.theme === t.id ? 'active-chip' : ''}`}
                onClick={() => setUiPrefs((p) => ({ ...p, theme: t.id }))}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="row gap-2 wrap">
            <span className="tiny muted">Akzent:</span>
            {(
              [
                { id: 'emerald', hex: '#34d399', label: 'Smaragd' },
                { id: 'gold', hex: '#d4a259', label: 'Messing' },
                { id: 'sky', hex: '#38bdf8', label: 'Blau' },
                { id: 'violet', hex: '#a78bfa', label: 'Violett' },
                { id: 'coral', hex: '#fb7185', label: 'Koralle' },
              ] as Array<{ id: UiAccentId; hex: string; label: string }>
            ).map((ac) => (
              <button
                key={ac.id}
                type="button"
                title={ac.label}
                onClick={() => setUiPrefs((p) => ({ ...p, accent: ac.id }))}
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: '50%',
                  backgroundColor: ac.hex,
                  border: uiPrefs.accent === ac.id ? '2.5px solid #fff' : '1px solid rgba(148,163,184,0.45)',
                  cursor: 'pointer',
                }}
                aria-label={ac.label}
              />
            ))}
          </div>
          <button
            type="button"
            className={`btn btn-secondary btn-xs ${uiPrefs.invertSheet ? 'active-chip' : ''}`}
            onClick={() => setUiPrefs((p) => ({ ...p, invertSheet: !p.invertSheet }))}
            style={{ justifyContent: 'center' }}
          >
            {uiPrefs.invertSheet ? <Sun size={13} /> : <Moon size={13} />}
            Notenblatt invertieren (OLED Nachtmodus)
          </button>
        </div>
      )}

      {/* Optional Server / Mode Settings Drawer */}
      {showServerSettings && (
        <div className="banner-busy" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div className="row gap-2 small">
            <Globe size={15} className="text-sky" />
            <span>
              {backendConnected
                ? 'Verbunden mit lokalem Backend.'
                : isTauriNative()
                  ? 'Native Erkennungs-Engine aktiv.'
                  : 'Browser-Modus aktiv. Optional eigenes Backend verbinden:'}
            </span>
          </div>
          <form onSubmit={handleSaveBackendUrl} className="row gap-2">
            <input
              type="url"
              placeholder="Leer = Lokal/Nativ, oder http://localhost:8000"
              value={backendUrlInput}
              onChange={(e) => setBackendUrlInput(e.target.value)}
              className="url-input"
              style={{ padding: '0.28rem 0.55rem', fontSize: '0.8rem' }}
            />
            <button type="submit" className="btn btn-primary btn-xs">
              Speichern
            </button>
          </form>
        </div>
      )}

      {errorBanner && (
        <div className="banner-error">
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
        accept=".musicxml,.mxl,.xml,.mid,.midi,.json,.musiscan.json"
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

      {/* ==================== VIEW 1: BIBLIOTHEK ==================== */}
      {activeTab === 'library' && (
        <main className="view-scroll">
          <div className="view-container">
            <section className="card library-header-card">
              <div className="row between wrap gap-2">
                <div className="row gap-2">
                  <h2>Bibliothek</h2>
                  <span className="badge badge-pending">{projects.length}</span>
                </div>
                <div className="row gap-1 wrap">
                  <button
                    className="btn btn-primary btn-xs"
                    onClick={() => setActiveTab('scan')}
                  >
                    <ScanLine size={14} /> Neuer Scan
                  </button>
                  <button
                    className="btn btn-secondary btn-xs"
                    onClick={() => importInputRef.current?.click()}
                  >
                    <Upload size={14} /> Import
                  </button>
                  <button
                    type="button"
                    className={`btn btn-secondary btn-xs ${showNewProjectForm ? 'active-chip' : ''}`}
                    onClick={() => setShowNewProjectForm((v) => !v)}
                    title="Leeres Projekt anlegen"
                  >
                    <FolderPlus size={14} /> <span className="hide-xs">Leer</span>
                  </button>
                  {!backendConnected && (
                    <button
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
                </div>
              </div>

              <div className="library-toolbar-compact">
                <div className="search-box library-search-box">
                  <Search size={15} className="muted" />
                  <input
                    type="text"
                    placeholder="Stück, Komponist oder Tag suchen…"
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
                  )}
                </div>
              </div>

              {showNewProjectForm && (
                <form
                  onSubmit={(e) => {
                    void handleCreateProject(e);
                    setShowNewProjectForm(false);
                  }}
                  className="new-project-form"
                >
                  <input
                    type="text"
                    placeholder="Name für neues leeres Projekt…"
                    value={newProjectName}
                    onChange={(e) => setNewProjectName(e.target.value)}
                    autoFocus
                  />
                  <button type="submit" className="btn btn-primary btn-xs">
                    <FolderPlus size={14} /> Anlegen
                  </button>
                </form>
              )}
            </section>

            {groupBy === 'setlist' ? (
              <section className="card">
                <div className="row between wrap gap-2">
                  <div>
                    <h3>Setlists &amp; Konzertprogramme</h3>
                    <p className="muted tiny">
                      Wie in forScore: Stücke zu Programmen bündeln und nahtlos nacheinander üben.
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

                <div className="setlist-stack">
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
                              onClick={() => void handleExportSetlistBundle(sl)}
                              title="Komplette Konzertmappe als .musiscan.json teilen/sichern"
                            >
                              <Download size={13} /> Exportieren
                            </button>
                            <button
                              className="btn btn-secondary btn-xs"
                              disabled={slProjs.length === 0}
                              onClick={() => handleExportSetlistCsv(sl, slProjs)}
                              title="Programm-Ablauf als CSV-Tabelle für Probe/Konzert exportieren"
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
                              onClick={() => setSetlists(forscoreStore.deleteSetlist(sl.id))}
                              title="Setlist löschen"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </div>

                        {slProjs.length === 0 ? (
                          <p className="muted tiny">
                            Noch leer – wähle unten Stücke aus oder nutze das Setlist-Symbol in der
                            Bibliothek.
                          </p>
                        ) : (
                          <div className="forscore-list">
                            {slProjs.map((sp, sIdx) => (
                              <div key={sp.id} className="forscore-row">
                                <span className="tiny muted" style={{ width: 20 }}>
                                  {sIdx + 1}.
                                </span>
                                <div
                                  className="forscore-row-main"
                                  onClick={() => startSetlistPractice(sl, sp.id)}
                                >
                                  <strong className="truncate">{sp.name}</strong>
                                  <span className="tiny muted truncate">
                                    {sp.artist || 'Unbekannt'}
                                    {sp.musical_key ? ` · ${sp.musical_key}` : ''}
                                  </span>
                                </div>
                                <div className="row gap-1">
                                  <button
                                    className="btn-icon"
                                    disabled={sIdx === 0}
                                    onClick={() =>
                                      setSetlists(forscoreStore.moveProjectInSetlist(sl.id, sIdx, -1))
                                    }
                                  >
                                    <ArrowUp size={13} />
                                  </button>
                                  <button
                                    className="btn-icon"
                                    disabled={sIdx === slProjs.length - 1}
                                    onClick={() =>
                                      setSetlists(forscoreStore.moveProjectInSetlist(sl.id, sIdx, 1))
                                    }
                                  >
                                    <ArrowDown size={13} />
                                  </button>
                                  <button
                                    className="btn-icon danger-hover"
                                    onClick={() =>
                                      setSetlists(forscoreStore.toggleProjectInSetlist(sl.id, sp.id))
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

                        {/* Quick-add pieces dropdown */}
                        <div className="row gap-1 wrap">
                          <select
                            className="audio-select"
                            value=""
                            onChange={(e) => {
                              if (e.target.value) {
                                setSetlists(
                                  forscoreStore.toggleProjectInSetlist(sl.id, e.target.value)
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
              </section>
            ) : projects.length === 0 ? (
              <section className="card empty-state">
                <FileMusic size={38} className="muted" />
                <h3>Noch keine Noten gespeichert</h3>
                <p className="muted small">
                  Starte einen neuen Scan (Kamera, Bild oder PDF) oder importiere MusicXML.
                </p>
                <div className="row gap-2 wrap" style={{ justifyContent: 'center' }}>
                  <button className="btn btn-primary" onClick={() => setActiveTab('scan')}>
                    <ScanLine size={16} /> Neuen Scan starten
                  </button>
                  <button
                    className="btn btn-secondary"
                    onClick={() => importInputRef.current?.click()}
                  >
                    <Upload size={16} /> MusicXML importieren
                  </button>
                </div>
              </section>
            ) : (
              groupedProjects.map((group) => (
                <section key={group.label} className="library-section">
                  {groupBy !== 'none' && <h3 className="group-heading-lg">{group.label}</h3>}
                  {group.items.length === 0 ? (
                    <p className="muted small" style={{ padding: '0.5rem' }}>
                      Keine Stücke in dieser Ansicht gefunden.
                    </p>
                  ) : libraryLayout === 'list' ? (
                    <div className="forscore-list-card">
                      {group.items.map((proj) => {
                        const isSelected = activeProject?.id === proj.id;
                        return (
                          <div
                            key={`${group.label}-${proj.id}`}
                            className={`forscore-row ${isSelected ? 'selected' : ''}`}
                          >
                            <button
                              type="button"
                              className={`star-btn ${proj.favorite ? 'filled' : ''}`}
                              onClick={() => toggleFavorite(proj)}
                              title={proj.favorite ? 'Aus Favoriten entfernen' : 'Als Favorit markieren'}
                            >
                              <Star size={16} fill={proj.favorite ? 'currentColor' : 'none'} />
                            </button>

                            <div
                              className="forscore-row-main"
                              onClick={() => {
                                setActiveSetlistId(null);
                                openProjectIn(proj, 'practice');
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
                                {proj.has_merged_musicxml ? (
                                  <span className="text-green">· {proj.total_measures} T.</span>
                                ) : (
                                  <span className="text-amber">· Vorlage</span>
                                )}
                                {proj.difficulty && proj.difficulty > 0 ? (
                                  <span className="text-amber">
                                    · {'★'.repeat(proj.difficulty)}
                                  </span>
                                ) : null}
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
                                className="btn-icon"
                                onClick={() => openProjectIn(proj, 'detail')}
                                title="Details, Seiten & Metadaten"
                              >
                                <Edit3 size={15} />
                              </button>
                              <button
                                className="btn-icon danger-hover"
                                onClick={() => requestDeleteProject(proj)}
                                title="Projekt löschen"
                              >
                                <Trash2 size={15} />
                              </button>
                              <button
                                className="btn btn-primary btn-xs"
                                disabled={!proj.has_merged_musicxml && proj.pages.length === 0}
                                onClick={() => {
                                  setActiveSetlistId(null);
                                  openProjectIn(proj, 'practice');
                                }}
                                title="Üben"
                              >
                                <Play size={13} />
                              </button>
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
                              {proj.has_merged_midi && <span className="badge badge-done">MIDI</span>}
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
                                  openProjectIn(proj, 'practice');
                                }}
                              >
                                <Play size={14} /> Üben
                              </button>
                              <button
                                className="btn btn-secondary btn-sm"
                                onClick={() => openProjectIn(proj, 'detail')}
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
        </main>
      )}

      {/* ==================== VIEW 2: NEUER SCAN (IMMER NEUES PROJEKT!) ==================== */}
      {activeTab === 'scan' && (
        <main className="view-scroll">
          <div className="view-container">
            <section
              className={`card dropzone ${isDragging ? 'dragging' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleNewScanDrop}
            >
              <div className="scan-hero">
                <h2>Neues Stück scannen</h2>
                <p className="muted small">
                  Sammle erst <strong>alle Seiten</strong> per Kamera, Bild oder PDF – erst danach
                  startet die Erkennung für das komplette neue Projekt in einem Durchgang.
                </p>

                <div className="scan-title-row">
                  <input
                    type="text"
                    className="scan-title-input"
                    placeholder="Optional: Titel des Stücks (sonst automatisch aus Datei / Datum)"
                    value={newScanTitle}
                    onChange={(e) => setNewScanTitle(e.target.value)}
                  />
                </div>

                <div className="scan-cta-grid">
                  <button
                    className="btn btn-primary scan-big-btn"
                    onClick={() => setCameraMode('new')}
                    disabled={!!busyMessage}
                  >
                    <Camera size={22} />
                    <div>
                      <strong>
                        {stagedPages.length > 0 ? '+ Weitere Seite (Kamera)' : 'Kamera-Scan'}
                      </strong>
                      <span className="tiny">
                        Ausrichtungsraster, Blitz-LED &amp; Serienaufnahme
                      </span>
                    </div>
                  </button>

                  <button
                    className="btn btn-secondary scan-big-btn"
                    onClick={() => newScanFileInputRef.current?.click()}
                    disabled={!!busyMessage}
                  >
                    <ImagePlus size={22} />
                    <div>
                      <strong>
                        {stagedPages.length > 0 ? '+ Bilder / PDF ergänzen' : 'Bilder / PDF laden'}
                      </strong>
                      <span className="tiny">PNG, JPG oder mehrseitige PDF-Partitur</span>
                    </div>
                  </button>
                </div>
              </div>
            </section>

            {/* Multi-Page Scan Queue BEFORE running OMR */}
            {stagedPages.length > 0 && (
              <section className="card">
                <div className="row between wrap gap-2">
                  <div>
                    <h3>Scan-Stapel ({stagedPages.length} Datei(en) bereit)</h3>
                    <span className="muted tiny">
                      Füge erst alle gewünschten Seiten hinzu und starte dann die Erkennung.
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

                <div className={`pages-grid ${stagedPages.length === 1 ? 'single-page' : ''}`}>
                  {stagedPages.map((sp, idx) => (
                    <div key={sp.id} className="page-card">
                      <div className="page-thumb-wrap">
                        <span className="page-num">Seite {idx + 1}</span>
                        {sp.previewUrl ? (
                          <img src={sp.previewUrl} alt={sp.file.name} className="page-thumb" />
                        ) : (
                          <FileMusic size={34} className="muted" />
                        )}
                      </div>
                      <div className="page-meta">
                        <strong className="truncate">{sp.file.name}</strong>
                        <div className="page-actions">
                          <div className="row gap-1">
                            <button
                              className="btn-icon"
                              disabled={idx === 0}
                              onClick={() => moveStagedPage(idx, -1)}
                            >
                              <ArrowUp size={14} />
                            </button>
                            <button
                              className="btn-icon"
                              disabled={idx === stagedPages.length - 1}
                              onClick={() => moveStagedPage(idx, 1)}
                            >
                              <ArrowDown size={14} />
                            </button>
                          </div>
                          <button
                            className="btn-icon danger-hover"
                            onClick={() => removeStagedPage(sp.id)}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Compact OMR Mode Picker (Gedruckte Noten vs Handschrift) */}
            {capabilities && (
              <section className="card">
                <h3>Vorlagen-Typ &amp; Erkennungsmodus</h3>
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
                            <Award size={16} className="text-green" />
                          ) : eng.id === 'handwriting' ? (
                            <Sparkles size={16} className="text-violet" />
                          ) : eng.id === 'standard' ? (
                            <Cpu size={16} className="text-sky" />
                          ) : (
                            <Sparkles size={16} className="text-violet" />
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
              </section>
            )}
          </div>
        </main>
      )}

      {/* ==================== VIEW 3: PROJEKT-DETAILS (SEITEN ANHÄNGEN & VOLLBILD) ==================== */}
      {activeTab === 'detail' && activeProject && (
        <main className="view-scroll">
          <div className="view-container">
            <section className="card">
              <div className="row between wrap gap-2">
                <div className="row gap-2" style={{ minWidth: 0 }}>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => setActiveTab('library')}
                  >
                    <ArrowLeft size={15} /> Bibliothek
                  </button>
                  <div style={{ minWidth: 0 }}>
                    <h2 className="truncate">{activeProject.name}</h2>
                    <span className="muted tiny">
                      {activeProject.pages.length} Seite(n)
                      {activeProject.has_merged_musicxml
                        ? ` · ${activeProject.total_measures} Takte erkannt`
                        : ' · Noch nicht erkannt'}
                    </span>
                  </div>
                </div>

                <div className="row gap-1 wrap">
                  {(activeProject.has_merged_musicxml || activeProject.pages.length > 0) && (
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setPracticeStartPageIdx(0);
                        setActiveTab('practice');
                      }}
                    >
                      <Headphones size={15} /> Üben
                    </button>
                  )}
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => void handleExportProjectArchive(activeProject)}
                    disabled={!!busyMessage}
                    title="Komplettes Stück (Seiten, Noten & Annotationen) als .musiscan.json sichern/teilen"
                  >
                    <Download size={14} /> Export
                  </button>
                  {activeProject.pages.length > 0 && (
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => void handlePrintAnnotatedProject(activeProject)}
                      disabled={!!busyMessage}
                      title="Vorlagen inkl. aller Annotationen & Stempel drucken oder als PDF speichern"
                    >
                      <Printer size={14} /> Druck / PDF
                    </button>
                  )}
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => setCameraMode('append')}
                    disabled={!!busyMessage}
                    title="Weitere Seite mit Kamera an dieses Projekt anhängen"
                  >
                    <Plus size={14} /> <Camera size={14} /> Seite
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => appendFileInputRef.current?.click()}
                    disabled={!!busyMessage}
                    title="Weitere Bilder oder PDF-Seiten an dieses Projekt anhängen"
                  >
                    <Plus size={14} /> <ImagePlus size={14} /> Datei/PDF
                  </button>
                  <button
                    className="btn btn-danger btn-sm"
                    onClick={() => requestDeleteProject(activeProject)}
                    disabled={!!busyMessage}
                    title="Dieses Projekt dauerhaft löschen"
                  >
                    <Trash2 size={14} /> Löschen
                  </button>
                </div>
              </div>
            </section>

            {/* Pages Gallery with Fullscreen Original Lightbox & OMR Actions */}
            <section className="card">
              <div className="row between wrap gap-2">
                <div>
                  <h3>Vorlagen &amp; Seiten ({activeProject.pages.length})</h3>
                  <span className="muted tiny">
                    Auf eine Vorschau tippen, um die Original-Vorlage im Vollbild zu betrachten.
                  </span>
                </div>

                {activeProject.pages.length > 0 && (
                  <div className="row gap-1 wrap">
                    {capabilities && capabilities.engines.length > 1 && (
                      <div className="segmented" title="Vorlagen-Typ für die Erkennung wählen">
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
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => void handleRecognizeAll(false)}
                      disabled={!!busyMessage || !activeEngineInfo?.available}
                    >
                      <Play size={14} /> Erkennen
                    </button>
                    {activeProject.pages.some((p) => p.status === 'done') && (
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => void handleRecognizeAll(true)}
                        disabled={!!busyMessage || !activeEngineInfo?.available}
                      >
                        <RefreshCw size={14} /> Neu erkennen
                      </button>
                    )}
                    {!backendConnected && activeProject.pages.length >= 1 && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => void handleAutoCropAllPages()}
                        disabled={!!busyMessage}
                        title="Weiße/dunkle Ränder aller Seiten automatisch beschneiden (Original bleibt als Backup erhalten)"
                      >
                        <Crop size={14} /> Auto-Crop
                      </button>
                    )}
                    {!backendConnected && activeProject.pages.length >= 2 && (
                      <>
                        <button
                          type="button"
                          className={`btn btn-secondary btn-sm ${selectingPages ? 'active-chip' : ''}`}
                          onClick={() => {
                            setSelectingPages((v) => !v);
                            setSelectedPageIds([]);
                          }}
                          disabled={!!busyMessage}
                          title="Einzelne Seiten aus einem PDF/Scan als neues Projekt extrahieren"
                        >
                          <Check size={14} /> {selectingPages ? 'Abbrechen' : 'Seiten wählen'}
                        </button>
                        {selectingPages && selectedPageIds.length > 0 && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => void handleCloneSelectedPages()}
                            disabled={!!busyMessage}
                          >
                            <FolderPlus size={14} /> Als neues Projekt ({selectedPageIds.length})
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>

              {activeProject.pages.length === 0 ? (
                <div className="empty-state" style={{ padding: '1.5rem 1rem' }}>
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
                        selectingPages ? (isPicked ? 'selected' : '') : selectedPage?.id === page.id ? 'selected' : ''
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
                        title={
                          selectingPages
                            ? 'Seite für neues Projekt aus-/abwählen'
                            : 'Original-Vorlage im Vollbild öffnen'
                        }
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
                              <CheckCircle2 size={12} /> {page.measure_count} Takte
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
                        {page.error_message && (
                          <p className="tiny text-red truncate" title={page.error_message}>
                            {page.error_message}
                          </p>
                        )}
                        <div className="page-actions" onClick={(e) => e.stopPropagation()}>
                          <div className="row gap-1">
                            <button
                              className="btn-icon"
                              disabled={index === 0 || !!busyMessage}
                              onClick={() => void handleMovePage(index, -1)}
                              title="Nach vorne"
                            >
                              <ArrowUp size={14} />
                            </button>
                            <button
                              className="btn-icon"
                              disabled={index === activeProject.pages.length - 1 || !!busyMessage}
                              onClick={() => void handleMovePage(index, 1)}
                              title="Nach hinten"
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
                                title="Bild nachträglich zuschneiden, entzerren, Schatten entfernen & Kontrast erhöhen"
                              >
                                <SlidersHorizontal size={12} /> Bearbeiten
                              </button>
                            )}
                            <button
                              className="btn btn-secondary btn-xs"
                              disabled={!!busyMessage || !activeEngineInfo?.available}
                              onClick={() => void handleRecognizeSingle(page)}
                            >
                              <RefreshCw size={12} /> {page.status === 'done' ? 'Neu' : 'Erkennen'}
                            </button>
                            <button
                              className="btn-icon danger-hover"
                              disabled={!!busyMessage}
                              onClick={() => void handleDeletePage(page.id)}
                              title="Seite löschen"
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
            </section>

            {/* Metadata & Smart Tags */}
            <section className="card">
              <h3>Stück-Details, Interpret &amp; Tags</h3>
              <ProjectMetadataEditor
                project={activeProject}
                taxonomy={taxonomy}
                onSave={async (patch) => {
                  const { musical_key, difficulty, notes, voice_label, ...basePatch } = patch;
                  forscoreStore.saveProjectMeta(activeProject.id, {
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
            </section>

            {/* Lesezeichen / Stücke im Heft (for multi-page scores & books) */}
            {activeProject.pages.length >= 2 && (
              <section className="card">
                <div className="row between wrap gap-2" style={{ marginBottom: '0.5rem' }}>
                  <div>
                    <h3>Lesezeichen / Stücke im Heft</h3>
                    <span className="muted tiny">
                      Markiere einzelne Stücke oder Sätze in einem mehrseitigen Notenheft für
                      direkten Sprung beim Üben.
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
                      title="Lesezeichen aus CSV-Liste (Titel;Startseite) importieren"
                    >
                      <Upload size={12} /> CSV Import
                    </button>
                    {bookmarks.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={handleExportBookmarksCsv}
                        title="Lesezeichen als CSV-Datei exportieren"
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
                    Ab Seite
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
                          onClick={() => openProjectIn(activeProject, 'practice', bm.startPage - 1)}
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
              </section>
            )}
          </div>
        </main>
      )}

      {/* ==================== VIEW 4: ÜBEN & ABSPIELEN (FIXIERTES LAYOUT!) ==================== */}
      {activeTab === 'practice' && (
        <main className="practice-shell">
          {activeProject && (activeUrls.mergedXml || originalPages.length > 0) ? (
            <ScorePreview
              projectId={activeProject.id}
              title={
                activeProject.artist
                  ? `${activeProject.name} – ${activeProject.artist}`
                  : activeProject.name
              }
              musicXmlUrl={activeUrls.mergedXml}
              midiUrl={activeUrls.mergedMidi}
              originalPages={originalPages}
              initialScanPageIdx={practiceStartPageIdx}
              cacheKey={`${activeProject.updated_at}-practice`}
              canSwitchProject={projects.length > 1}
              onOpenProjectPicker={() => {
                setDrawerSearch('');
                setShowProjectPicker(true);
              }}
              onOpenDetails={() => safeSwitchTab('detail')}
              onDirtyChange={setPracticeDirty}
              invertSheet={uiPrefs.invertSheet}
              onToggleInvertSheet={() => setUiPrefs((p) => ({ ...p, invertSheet: !p.invertSheet }))}
              onSaveMusicXml={!backendConnected ? handleSaveCorrectedMusicXml : undefined}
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
                      onPrev: () => {
                        const prev = activeSetlistProjects[activeSetlistIndex - 1];
                        if (prev) openProjectIn(prev, 'practice');
                      },
                      onNext: () => {
                        const next = activeSetlistProjects[activeSetlistIndex + 1];
                        if (next) openProjectIn(next, 'practice');
                      },
                      onExit: () => setActiveSetlistId(null),
                    }
                  : null
              }
            />
          ) : (
            <div className="view-scroll">
              <div className="view-container">
                <section className="card empty-state">
                  <Headphones size={40} className="muted" />
                  <h3>Kein Stück zum Üben geöffnet</h3>
                  <p className="muted small">
                    Wähle ein Stück aus deiner Bibliothek, starte einen neuen Scan oder importiere
                    MusicXML.
                  </p>
                  <div className="row gap-2 wrap" style={{ justifyContent: 'center' }}>
                    <button className="btn btn-primary" onClick={() => setActiveTab('library')}>
                      <Library size={16} /> Zur Bibliothek
                    </button>
                    <button className="btn btn-secondary" onClick={() => setActiveTab('scan')}>
                      <ScanLine size={16} /> Neuer Scan
                    </button>
                  </div>
                </section>
              </div>
            </div>
          )}
        </main>
      )}

      {/* Mobile Bottom Tab Bar (Flex Footer — NEVER overlaps or causes outer scroll!) */}
      <nav className="mobile-bottom-nav" aria-label="Mobile Navigation">
        <button
          className={activeTab === 'library' || activeTab === 'detail' ? 'active' : ''}
          onClick={() => safeSwitchTab('library')}
        >
          <Library size={19} />
          <span>Bibliothek</span>
        </button>
        <button
          className={activeTab === 'scan' ? 'active' : ''}
          onClick={() => safeSwitchTab('scan')}
        >
          <ScanLine size={19} />
          <span>Neuer Scan</span>
        </button>
        <button
          className={activeTab === 'practice' ? 'active' : ''}
          onClick={() => safeSwitchTab('practice')}
        >
          <Headphones size={19} />
          <span>Üben</span>
        </button>
      </nav>

      {/* Slide-Over Library / Search / Bookmarks Drawer */}
      {showProjectPicker && (
        <div className="library-slide-backdrop" onClick={() => setShowProjectPicker(false)}>
          <aside className="library-slide-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <strong className="row gap-1">
                <Library size={16} className="text-sky" /> Bibliothek &amp; Suche
              </strong>
              <button className="btn-icon" onClick={() => setShowProjectPicker(false)}>
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: '0.5rem 0.65rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              <div className="search-box">
                <Search size={14} className="muted" />
                <input
                  type="search"
                  placeholder="Stück, Komponist, Tonart…"
                  value={drawerSearch}
                  onChange={(e) => setDrawerSearch(e.target.value)}
                />
              </div>
              <div className="row gap-1 wrap">
                <button
                  type="button"
                  className={`btn btn-secondary btn-xs ${drawerTab === 'all' ? 'active-chip' : ''}`}
                  onClick={() => setDrawerTab('all')}
                >
                  Alle ({projects.length})
                </button>
                <button
                  type="button"
                  className={`btn btn-secondary btn-xs ${drawerTab === 'fav' ? 'active-chip' : ''}`}
                  onClick={() => setDrawerTab('fav')}
                >
                  <Star size={12} /> Favoriten
                </button>
                {bookmarks.length > 0 && (
                  <button
                    type="button"
                    className={`btn btn-secondary btn-xs ${drawerTab === 'bookmarks' ? 'active-chip' : ''}`}
                    onClick={() => setDrawerTab('bookmarks')}
                  >
                    <Bookmark size={12} /> Heft ({bookmarks.length})
                  </button>
                )}
              </div>
            </div>
            <div className="picker-list" style={{ flex: 1 }}>
              {drawerTab === 'bookmarks' && activeProject ? (
                bookmarks
                  .filter(
                    (b) =>
                      !drawerSearch.trim() ||
                      b.title.toLowerCase().includes(drawerSearch.trim().toLowerCase())
                  )
                  .map((bm) => (
                    <button
                      key={bm.id}
                      type="button"
                      className="picker-item"
                      onClick={() => {
                        openProjectIn(activeProject, 'practice', bm.startPage - 1);
                        setShowProjectPicker(false);
                      }}
                    >
                      <span className="row gap-1">
                        <Bookmark size={14} className="text-sky" />
                        <strong>{bm.title}</strong>
                      </span>
                      <span className="tiny muted">S. {bm.startPage}</span>
                    </button>
                  ))
              ) : (
                projects
                  .filter((p) => (drawerTab === 'fav' ? !!p.favorite : true))
                  .filter((p) => {
                    const q = drawerSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      p.name.toLowerCase().includes(q) ||
                      (p.artist || '').toLowerCase().includes(q) ||
                      (p.musical_key || '').toLowerCase().includes(q)
                    );
                  })
                  .map((p) => {
                    const isCurrent = activeProject?.id === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`picker-item ${isCurrent ? 'active' : ''}`}
                        onClick={() => {
                          openProjectIn(p, 'practice');
                          setShowProjectPicker(false);
                        }}
                      >
                        <div style={{ minWidth: 0, textAlign: 'left' }}>
                          <div className="truncate">
                            <strong>{p.name}</strong>
                          </div>
                          <div className="tiny muted truncate">
                            {p.artist || 'Unbekannter Interpret'}
                            {p.has_merged_musicxml
                              ? ` · ${p.total_measures} Takte`
                              : ` · ${p.pages.length} S.`}
                          </div>
                        </div>
                        {isCurrent && <CheckCircle2 size={16} className="text-sky" />}
                      </button>
                    );
                  })
              )}
            </div>
            <div style={{ padding: '0.55rem 0.65rem', borderTop: '1px solid var(--border)' }} className="row gap-1">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                style={{ flex: 1 }}
                onClick={() => {
                  setShowProjectPicker(false);
                  safeSwitchTab('library');
                }}
              >
                <Library size={13} /> Alle verwalten
              </button>
              <button
                type="button"
                className="btn btn-primary btn-xs"
                onClick={() => {
                  setShowProjectPicker(false);
                  setCameraMode('new');
                }}
              >
                <Camera size={13} /> Scan
              </button>
            </div>
          </aside>
        </div>
      )}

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
                <Check size={15} /> {savingPageEdit ? 'Speichere…' : 'Nur speichern'}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={savingPageEdit}
                onClick={() => void savePageImageEdit(true)}
              >
                <RefreshCw size={15} /> Speichern &amp; neu scannen
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Setlist Quick-Assign Modal (forScore style) */}
      {setlistModalProjectId && (
        <div className="modal-backdrop" onClick={() => setSetlistModalProjectId(null)}>
          <div className="modal-card picker-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <strong>Zu Setlist hinzufügen</strong>
              <button className="btn-icon" onClick={() => setSetlistModalProjectId(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="picker-list">
              {setlists.map((sl) => {
                const included = sl.project_ids.includes(setlistModalProjectId);
                return (
                  <button
                    key={sl.id}
                    type="button"
                    className={`picker-item ${included ? 'active' : ''}`}
                    onClick={() =>
                      setSetlists(
                        forscoreStore.toggleProjectInSetlist(sl.id, setlistModalProjectId)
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
              })}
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
