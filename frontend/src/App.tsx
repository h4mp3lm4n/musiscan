import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Cpu,
  FileMusic,
  FolderPlus,
  ImagePlus,
  Loader2,
  Music2,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
  ArrowUp,
  ArrowDown,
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
} from 'lucide-react';
import { api, getBackendOrigin, setBackendOrigin } from './api';
import { localStore } from './browser/localStore';
import { isTauriNative } from './native/tauriBridge';
import { CameraModal } from './components/CameraModal';
import { ProjectMetadataEditor } from './components/ProjectMetadataEditor';
import { ScorePreview } from './components/ScorePreview';
import type {
  EngineMode,
  GroupByMode,
  LibraryTaxonomy,
  PageInfo,
  ProjectInfo,
  SystemCapabilities,
} from './types';

type AppTab = 'library' | 'scan' | 'practice';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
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

  // Resolved URLs for active project
  const [pageImageUrls, setPageImageUrls] = useState<Record<string, string>>({});
  const [activeUrls, setActiveUrls] = useState<{
    mergedXml: string | null;
    mergedMidi: string | null;
    pageXml: string | null;
    pageMidi: string | null;
  }>({ mergedXml: null, mergedMidi: null, pageXml: null, pageMidi: null });

  // Library filtering & grouping
  const [groupBy, setGroupBy] = useState<GroupByMode>('none');
  const [searchQuery, setSearchQuery] = useState('');
  const [newProjectName, setNewProjectName] = useState('');

  // Modals & UI state
  const [showCamera, setShowCamera] = useState(false);
  const [showServerSettings, setShowServerSettings] = useState(false);
  const [backendUrlInput, setBackendUrlInput] = useState(getBackendOrigin());
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [busyPercent, setBusyPercent] = useState<number | null>(null);
  const [busyElapsedSec, setBusyElapsedSec] = useState(0);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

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

    // Only probe HTTP backend if explicitly configured or running on localhost (avoids 404 spam on GitHub Pages)
    if (configuredOrigin || isLocalHost) {
      try {
        const [caps, list, tax] = await Promise.all([
          api.getCapabilities(),
          api.listProjects(),
          api.getTaxonomy(),
        ]);
        setBackendConnected(true);
        setCapabilities(caps);
        setSelectedEngine(caps.recommended_engine);
        setProjects(list);
        setTaxonomy(tax);
        setActiveProject(list[0] ?? null);
        setSelectedPageId(list[0]?.pages[0]?.id ?? null);
        return;
      } catch {
        // Fallback to standalone Browser/WASM + IndexedDB mode
      }
    }

    setBackendConnected(false);
    const [localCaps, list, tax] = await Promise.all([
      localStore.getCapabilitiesAsync(),
      localStore.listProjects(),
      localStore.getTaxonomy(),
    ]);
    setCapabilities(localCaps);
    setSelectedEngine(localCaps.recommended_engine);
    setProjects(list);
    setTaxonomy(tax);
    setActiveProject(list[0] ?? null);
    setSelectedPageId(list[0]?.pages[0]?.id ?? null);
  }, []);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  const selectedPage =
    activeProject?.pages.find((p) => p.id === selectedPageId) ?? activeProject?.pages[0] ?? null;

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

  const syncProject = (updated: ProjectInfo) => {
    setActiveProject(updated);
    setProjects((prev) => {
      const exists = prev.some((p) => p.id === updated.id);
      if (!exists) return [updated, ...prev];
      return prev.map((p) => (p.id === updated.id ? updated : p));
    });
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
      setActiveTab('scan');
      void refreshTaxonomy(backendConnected);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Projekt konnte nicht erstellt werden.');
    }
  };

  const handleDeleteProject = async (projectId: string) => {
    if (!window.confirm('Dieses Projekt inklusive aller Seiten wirklich löschen?')) return;
    setErrorBanner(null);
    try {
      if (backendConnected) await api.deleteProject(projectId);
      else await localStore.deleteProject(projectId);
      const remaining = projects.filter((p) => p.id !== projectId);
      setProjects(remaining);
      if (activeProject?.id === projectId) {
        setActiveProject(remaining[0] ?? null);
        setSelectedPageId(remaining[0]?.pages[0]?.id ?? null);
      }
      void refreshTaxonomy(backendConnected);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Löschen fehlgeschlagen.');
    }
  };

  const ensureProjectAndUpload = async (files: File[]) => {
    if (files.length === 0) return;
    setErrorBanner(null);
    setBusyMessage(`${files.length} Datei(en) werden hinzugefügt…`);
    try {
      let target = activeProject;
      if (!target) {
        const baseName = files[0].name.replace(/\.[^.]+$/, '') || 'Neuer Scan';
        target = backendConnected
          ? await api.createProject(baseName)
          : await localStore.createProject(baseName);
      }
      const updated = backendConnected
        ? await api.uploadPages(target.id, files)
        : await localStore.uploadPages(target.id, files);
      syncProject(updated);
      if (!selectedPageId && updated.pages.length > 0) {
        setSelectedPageId(updated.pages[0].id);
      }
      setActiveTab('scan');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Upload fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleImportScoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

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
      setActiveTab('practice');
      void refreshTaxonomy(backendConnected);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Import fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    void ensureProjectAndUpload(list);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const list = Array.from(e.dataTransfer.files).filter(
      (f) =>
        f.type.startsWith('image/') ||
        f.type === 'application/pdf' ||
        f.name.toLowerCase().endsWith('.pdf')
    );
    void ensureProjectAndUpload(list);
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
    setBusyPercent(5);
    setBusyMessage(`Starte Erkennung (${activeProject.pages.length} Seite(n))…`);
    try {
      const updated = backendConnected
        ? await api.recognizeProjectStream(activeProject.id, selectedEngine, force, (pct, step) => {
            setBusyPercent(pct);
            setBusyMessage(step);
          })
        : await localStore.recognizeProject(
            activeProject.id,
            selectedEngine,
            force,
            (msg) => {
              const m = msg.match(/(\d+)\s*%/);
              if (m) setBusyPercent(parseInt(m[1], 10));
              setBusyMessage(msg);
            }
          );
      syncProject(updated);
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
    try {
      const updated = backendConnected
        ? await api.recognizePageStream(activeProject.id, page.id, selectedEngine, (pct, step) => {
            setBusyPercent(pct);
            setBusyMessage(step);
          })
        : await localStore.recognizePage(
            activeProject.id,
            page.id,
            selectedEngine,
            (msg) => {
              const m = msg.match(/(\d+)\s*%/);
              if (m) setBusyPercent(parseInt(m[1], 10));
              setBusyMessage(msg);
            }
          );
      syncProject(updated);
      setSelectedPageId(page.id);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Erkennung fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
      setBusyPercent(null);
    }
  };

  const groupedProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = projects.filter((p) => {
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.artist.toLowerCase().includes(q) ||
        p.genre.toLowerCase().includes(q) ||
        p.tags.some((t) => t.toLowerCase().includes(q))
      );
    });

    if (groupBy === 'none') {
      return [{ label: `Alle Stücke (${filtered.length})`, items: filtered }];
    }

    const map = new Map<string, ProjectInfo[]>();
    const pushTo = (key: string, proj: ProjectInfo) => {
      const list = map.get(key) ?? [];
      list.push(proj);
      map.set(key, list);
    };

    for (const p of filtered) {
      if (groupBy === 'artist') pushTo(p.artist.trim() || 'Ohne Interpret', p);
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

  const activeEngineInfo = capabilities?.engines.find((e) => e.id === selectedEngine);

  const openProjectIn = (proj: ProjectInfo, tab: AppTab) => {
    setActiveProject(proj);
    setSelectedPageId(proj.pages[0]?.id ?? null);
    setActiveTab(tab);
  };

  const practiceOriginalImg = selectedPage ? pageImageUrls[selectedPage.id] ?? null : null;

  return (
    <div className="app-shell">
      {/* Sleek Top Bar */}
      <header className="topbar">
        <div className="brand" onClick={() => setActiveTab('library')} style={{ cursor: 'pointer' }}>
          <div className="brand-icon">
            <Music2 size={20} />
          </div>
          <div>
            <h1>MusiScan</h1>
            <span className="subtitle hide-xs">Noten-OCR &amp; Übe-Studio</span>
          </div>
        </div>

        {/* Desktop 3-Tab Navigation */}
        <nav className="desktop-nav" aria-label="Hauptnavigation">
          <button
            className={`nav-pill ${activeTab === 'library' ? 'active' : ''}`}
            onClick={() => setActiveTab('library')}
          >
            <Library size={16} /> Bibliothek
          </button>
          <button
            className={`nav-pill ${activeTab === 'scan' ? 'active' : ''}`}
            onClick={() => setActiveTab('scan')}
          >
            <ScanLine size={16} /> Scannen
          </button>
          <button
            className={`nav-pill ${activeTab === 'practice' ? 'active' : ''}`}
            onClick={() => setActiveTab('practice')}
          >
            <Headphones size={16} /> Üben
          </button>
        </nav>

        <div className="row gap-1">
          <button
            className="btn btn-primary btn-sm"
            onClick={() => setShowCamera(true)}
            title="Direkt mit Kamera scannen"
          >
            <Camera size={16} /> <span className="hide-sm">Kamera</span>
          </button>

          <button
            className="btn-icon"
            onClick={() => setShowServerSettings((v) => !v)}
            title={backendConnected ? 'Backend aktiv' : 'Browser-WASM aktiv (Einstellungen)'}
          >
            {backendConnected ? <Cpu size={18} className="text-green" /> : <Settings size={18} />}
          </button>

          {installPrompt && (
            <button
              className="btn btn-secondary btn-sm hide-xs"
              onClick={handleInstallPwa}
              title="Als App installieren"
            >
              <Smartphone size={15} /> Installieren
            </button>
          )}
        </div>
      </header>

      {/* Optional Server / Mode Settings Drawer */}
      {showServerSettings && (
        <div className="banner-busy" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div className="row gap-2 small">
            <Globe size={16} className="text-sky" />
            <span>
              {backendConnected
                ? 'Verbunden mit Python-Hybrid-Backend.'
                : 'Läuft 100 % eigenständig im Browser (WASM + IndexedDB). Optional lokales Backend verbinden:'}
            </span>
          </div>
          <form onSubmit={handleSaveBackendUrl} className="row gap-2">
            <input
              type="url"
              placeholder="Leer = Browser-Modus, oder http://localhost:8000"
              value={backendUrlInput}
              onChange={(e) => setBackendUrlInput(e.target.value)}
              className="url-input"
              style={{ padding: '0.32rem 0.6rem', fontSize: '0.82rem' }}
            />
            <button type="submit" className="btn btn-primary btn-xs">
              Speichern
            </button>
          </form>
        </div>
      )}

      {errorBanner && (
        <div className="banner-error">
          <AlertCircle size={18} />
          <span>{errorBanner}</span>
          <button className="btn-link" onClick={() => setErrorBanner(null)}>
            Schließen
          </button>
        </div>
      )}

      {busyMessage && (
        <div className="banner-busy" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '0.45rem' }}>
          <div className="row between gap-2">
            <div className="row gap-2">
              <Loader2 size={16} className="spin" />
              <span>{busyMessage}</span>
            </div>
            <span className="tiny" style={{ fontVariantNumeric: 'tabular-nums', opacity: 0.85 }}>
              {busyPercent !== null ? `${busyPercent} % · ` : ''}
              {busyElapsedSec} s
            </span>
          </div>
          {busyPercent !== null && (
            <div className="audio-progress-track" style={{ height: 5 }}>
              <div className="audio-progress-fill" style={{ width: `${busyPercent}%` }} />
            </div>
          )}
        </div>
      )}

      {/* Hidden global MusicXML/MIDI import input */}
      <input
        ref={importInputRef}
        type="file"
        accept=".musicxml,.mxl,.xml,.mid,.midi"
        style={{ display: 'none' }}
        onChange={handleImportScoreFile}
      />

      {/* ==================== VIEW 1: BIBLIOTHEK ==================== */}
      {activeTab === 'library' && (
        <main className="view-container">
          <section className="card">
            <div className="row between wrap gap-2">
              <div>
                <h2>Deine Noten-Bibliothek</h2>
                <p className="muted small">
                  Scans, MusicXML &amp; MIDI geordnet nach Interpret, Art oder eigenen Tags.
                </p>
              </div>
              <div className="row gap-2 wrap">
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => setShowCamera(true)}
                >
                  <Camera size={15} /> Kamera-Scan
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => importInputRef.current?.click()}
                >
                  <Upload size={15} /> Importieren
                </button>
                {!backendConnected && (
                  <button
                    className="btn btn-secondary btn-sm"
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
                    title="Alle Demo-Vorlagen auf den Ausgangszustand zurücksetzen"
                  >
                    <RefreshCw size={14} /> Demos zurücksetzen
                  </button>
                )}
              </div>
            </div>

            <div className="library-toolbar">
              <div className="search-box" style={{ flex: '1 1 220px' }}>
                <Search size={15} className="muted" />
                <input
                  type="text"
                  placeholder="Stück, Interpret, Kategorie oder Tag suchen…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>

              <div className="group-tabs">
                {(
                  [
                    ['none', 'Alle'],
                    ['artist', 'Interpret'],
                    ['genre', 'Art'],
                    ['tag', 'Tags'],
                  ] as [GroupByMode, string][]
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={groupBy === mode ? 'active' : ''}
                    onClick={() => setGroupBy(mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <form onSubmit={handleCreateProject} className="new-project-form">
                <input
                  type="text"
                  placeholder="Neues Projekt anlegen…"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                />
                <button type="submit" className="btn btn-secondary btn-icon-only" title="Anlegen">
                  <FolderPlus size={17} />
                </button>
              </form>
            </div>
          </section>

          {projects.length === 0 ? (
            <section className="card empty-state">
              <FileMusic size={40} className="muted" />
              <h3>Noch keine Noten gespeichert</h3>
              <p className="muted small">
                Starte einen Kamera-Scan, lade Bilder/PDFs hoch oder importiere eine MusicXML-Datei.
              </p>
              <div className="row gap-2 wrap" style={{ justifyContent: 'center' }}>
                <button className="btn btn-primary" onClick={() => setShowCamera(true)}>
                  <Camera size={16} /> Kamera-Scan starten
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
                            <strong className="library-card-title truncate">{proj.name}</strong>
                            <div className="muted small truncate">
                              {proj.artist || 'Unbekannter Interpret'}
                              {proj.genre ? ` · ${proj.genre}` : ''}
                            </div>
                          </div>
                          <button
                            className="btn-icon danger-hover"
                            title="Löschen"
                            onClick={() => void handleDeleteProject(proj.id)}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>

                        <div className="row gap-1 wrap">
                          {proj.pages.length > 0 ? (
                            <span className="badge badge-pending">
                              Vorlage ({proj.pages.length} S.)
                            </span>
                          ) : (
                            <span className="badge badge-pending">Ohne Bild-Vorlage</span>
                          )}
                          {proj.has_merged_musicxml ? (
                            <span className="badge badge-done">
                              <CheckCircle2 size={11} /> MusicXML ({proj.total_measures} Takte)
                            </span>
                          ) : (
                            <span className="badge badge-warn">
                              <Clock size={11} /> Noch nicht erkannt
                            </span>
                          )}
                          {proj.has_merged_midi && (
                            <span className="badge badge-done">MIDI</span>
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
                            onClick={() => openProjectIn(proj, 'practice')}
                          >
                            <Play size={14} /> Üben
                          </button>
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={() => openProjectIn(proj, 'scan')}
                          >
                            <Edit3 size={14} /> Scannen / Details
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </main>
      )}

      {/* ==================== VIEW 2: SCANNEN & BEARBEITEN ==================== */}
      {activeTab === 'scan' && (
        <main className="view-container">
          {/* Upload & Camera Dropzone */}
          <section
            className={`card dropzone ${isDragging ? 'dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
          >
            <div className="dropzone-content">
              <div className="dropzone-info">
                <h2>
                  {activeProject ? `Scannen: ${activeProject.name}` : 'Neues Stück scannen'}
                </h2>
                <p className="muted small">
                  Fotografiere einzelne Seiten mit der Kamera oder lade Bilder &amp; mehrseitige
                  PDFs hoch. Alle Seiten werden automatisch zusammengefügt.
                </p>
              </div>

              <div className="row gap-2 wrap">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="image/*,application/pdf,.pdf"
                  style={{ display: 'none' }}
                  onChange={handleFileChange}
                />
                <button
                  className="btn btn-primary"
                  onClick={() => setShowCamera(true)}
                  disabled={!!busyMessage}
                >
                  <Camera size={18} /> Kamera-Scan
                </button>
                <button
                  className="btn btn-secondary"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!!busyMessage}
                >
                  <ImagePlus size={18} /> Bilder / PDF
                </button>
              </div>
            </div>
          </section>

          {/* Pages Gallery & OMR Recognition */}
          {activeProject && activeProject.pages.length > 0 && (
            <section className="card">
              <div className="row between wrap gap-2">
                <div>
                  <h3>Seiten ({activeProject.pages.length})</h3>
                  <span className="muted small">
                    Reihenfolge bestimmt die Zusammenführung in MusicXML &amp; MIDI.
                  </span>
                </div>

                <div className="row gap-2 wrap">
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => void handleRecognizeAll(false)}
                    disabled={!!busyMessage || !activeEngineInfo?.available}
                  >
                    <Play size={15} /> Erkennen
                  </button>
                  {activeProject.pages.some((p) => p.status === 'done') && (
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => void handleRecognizeAll(true)}
                      disabled={!!busyMessage || !activeEngineInfo?.available}
                      title="Alle Seiten erneut durch die Erkennung laufen lassen"
                    >
                      <RefreshCw size={14} /> Neu erkennen
                    </button>
                  )}
                  {activeProject.has_merged_musicxml && (
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => setActiveTab('practice')}
                    >
                      <Headphones size={15} /> Zum Übe-Player
                    </button>
                  )}
                </div>
              </div>

              <div className="pages-grid">
                {activeProject.pages.map((page, index) => (
                  <div
                    key={page.id}
                    className={`page-card ${selectedPage?.id === page.id ? 'selected' : ''}`}
                    onClick={() => setSelectedPageId(page.id)}
                  >
                    <div className="page-thumb-wrap">
                      <span className="page-num">Seite {index + 1}</span>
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
                          >
                            <ArrowUp size={14} />
                          </button>
                          <button
                            className="btn-icon"
                            disabled={index === activeProject.pages.length - 1 || !!busyMessage}
                            onClick={() => void handleMovePage(index, 1)}
                          >
                            <ArrowDown size={14} />
                          </button>
                        </div>
                        <div className="row gap-1">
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
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Active Project Metadata & Smart Tags */}
          {activeProject && (
            <section className="card">
              <h3>Stück-Details, Interpret &amp; Tags</h3>
              <ProjectMetadataEditor
                project={activeProject}
                taxonomy={taxonomy}
                onSave={async (patch) => {
                  const updated = backendConnected
                    ? await api.updateProject(activeProject.id, patch)
                    : await localStore.updateProject(activeProject.id, patch);
                  syncProject(updated);
                  void refreshTaxonomy(backendConnected);
                }}
              />
            </section>
          )}

          {/* Compact OMR Engine Picker */}
          {capabilities && (
            <section className="card">
              <h3>OMR-Engine</h3>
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
        </main>
      )}

      {/* ==================== VIEW 3: ÜBEN & ABSPIELEN ==================== */}
      {activeTab === 'practice' && (
        <main className="view-container practice-view">
          {projects.length > 1 && (
            <div className="practice-switcher">
              <span className="tiny muted">Aktives Stück:</span>
              <select
                className="audio-select"
                value={activeProject?.id ?? ''}
                onChange={(e) => {
                  const found = projects.find((p) => p.id === e.target.value);
                  if (found) openProjectIn(found, 'practice');
                }}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.artist ? ` – ${p.artist}` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {activeProject && (activeUrls.mergedXml || practiceOriginalImg) ? (
            <ScorePreview
              title={
                activeProject.artist
                  ? `${activeProject.name} – ${activeProject.artist}`
                  : activeProject.name
              }
              musicXmlUrl={activeUrls.mergedXml}
              midiUrl={activeUrls.mergedMidi}
              originalImageUrl={practiceOriginalImg}
              cacheKey={`${activeProject.updated_at}-practice`}
            />
          ) : (
            <section className="card empty-state">
              <Headphones size={40} className="muted" />
              <h3>Kein Stück zum Üben geöffnet</h3>
              <p className="muted small">
                Wähle ein Stück aus deiner Bibliothek, scanne ein Notenblatt oder importiere eine
                MusicXML-Datei.
              </p>
              <div className="row gap-2 wrap" style={{ justifyContent: 'center' }}>
                <button className="btn btn-primary" onClick={() => setActiveTab('library')}>
                  <Library size={16} /> Zur Bibliothek
                </button>
                <button className="btn btn-secondary" onClick={() => setActiveTab('scan')}>
                  <ScanLine size={16} /> Jetzt scannen
                </button>
              </div>
            </section>
          )}
        </main>
      )}

      {/* Mobile Bottom Tab Bar */}
      <nav className="mobile-bottom-nav" aria-label="Mobile Navigation">
        <button
          className={activeTab === 'library' ? 'active' : ''}
          onClick={() => setActiveTab('library')}
        >
          <Library size={20} />
          <span>Bibliothek</span>
        </button>
        <button
          className={activeTab === 'scan' ? 'active' : ''}
          onClick={() => setActiveTab('scan')}
        >
          <ScanLine size={20} />
          <span>Scannen</span>
        </button>
        <button
          className={activeTab === 'practice' ? 'active' : ''}
          onClick={() => setActiveTab('practice')}
        >
          <Headphones size={20} />
          <span>Üben</span>
        </button>
      </nav>

      {showCamera && (
        <CameraModal
          onCapture={(file) => ensureProjectAndUpload([file])}
          onClose={() => setShowCamera(false)}
        />
      )}
    </div>
  );
};

export default App;
