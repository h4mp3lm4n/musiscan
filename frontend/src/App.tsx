import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Cpu,
  Download,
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
  Layers,
  Eye,
  Upload,
  Search,
  Award,
} from 'lucide-react';
import { api, getBackendOrigin, setBackendOrigin } from './api';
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

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const App: React.FC = () => {
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [taxonomy, setTaxonomy] = useState<LibraryTaxonomy>({
    artists: [],
    genres: ['Klassik', 'Pop', 'Jazz', 'Filmmusik', 'Etüde', 'Volkslied', 'Chor'],
    tags: [],
  });
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectInfo | null>(null);
  const [selectedEngine, setSelectedEngine] = useState<EngineMode>('hybrid');
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<'merged' | 'page'>('merged');

  // Library filtering & grouping
  const [groupBy, setGroupBy] = useState<GroupByMode>('none');
  const [searchQuery, setSearchQuery] = useState('');

  const [newProjectName, setNewProjectName] = useState('');
  const [showCamera, setShowCamera] = useState(false);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  // Offline / GitHub Pages mode + local practice import
  const [backendConnected, setBackendConnected] = useState(true);
  const [backendUrlInput, setBackendUrlInput] = useState(getBackendOrigin());
  const [showDemo, setShowDemo] = useState(false);
  const [localPracticeScore, setLocalPracticeScore] = useState<{
    title: string;
    xmlUrl: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const localImportInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const refreshTaxonomy = useCallback(async () => {
    try {
      const tax = await api.getTaxonomy();
      setTaxonomy(tax);
    } catch {
      // ignore
    }
  }, []);

  const loadInitial = useCallback(async () => {
    setErrorBanner(null);
    try {
      const [caps, list, tax] = await Promise.all([
        api.getCapabilities(),
        api.listProjects(),
        api.getTaxonomy(),
      ]);
      setCapabilities(caps);
      setSelectedEngine(caps.recommended_engine);
      setProjects(list);
      setTaxonomy(tax);
      setBackendConnected(true);
      setShowDemo(false);
      if (list.length > 0) {
        setActiveProject(list[0]);
      }
    } catch {
      setBackendConnected(false);
      setShowDemo(true);
    }
  }, []);

  useEffect(() => {
    loadInitial();
  }, [loadInitial]);

  const handleSaveBackendUrl = (e: React.FormEvent) => {
    e.preventDefault();
    setBackendOrigin(backendUrlInput);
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
    if (res.outcome === 'accepted') {
      setInstallPrompt(null);
    }
  };

  const handleCreateProject = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!backendConnected) {
      setErrorBanner('Bitte verbinde zuerst das lokale OMR-Backend, um Projekte anzulegen.');
      return;
    }
    const name = newProjectName.trim() || `Partitur ${projects.length + 1}`;
    setErrorBanner(null);
    try {
      const created = await api.createProject(name);
      syncProject(created);
      setNewProjectName('');
      setSelectedPageId(null);
      setPreviewMode('merged');
      void refreshTaxonomy();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Projekt konnte nicht erstellt werden.');
    }
  };

  const handleDeleteProject = async (projectId: string) => {
    if (!window.confirm('Dieses Projekt inklusive aller Seiten wirklich löschen?')) return;
    setErrorBanner(null);
    try {
      await api.deleteProject(projectId);
      const remaining = projects.filter((p) => p.id !== projectId);
      setProjects(remaining);
      if (activeProject?.id === projectId) {
        setActiveProject(remaining[0] ?? null);
        setSelectedPageId(null);
      }
      void refreshTaxonomy();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Löschen fehlgeschlagen.');
    }
  };

  const ensureProjectAndUpload = async (files: File[]) => {
    if (files.length === 0) return;
    if (!backendConnected) {
      setErrorBanner(
        'Für Kamera-Scans & Bilderkennung muss dein lokales MusiScan-Backend verbunden sein (z. B. http://localhost:8000).'
      );
      return;
    }
    setErrorBanner(null);
    setBusyMessage(`${files.length} Datei(en) werden hinzugefügt…`);
    try {
      let target = activeProject;
      if (!target) {
        const baseName = files[0].name.replace(/\.[^.]+$/, '') || 'Neuer Scan';
        target = await api.createProject(baseName);
      }
      const updated = await api.uploadPages(target.id, files);
      syncProject(updated);
      if (!selectedPageId && updated.pages.length > 0) {
        setSelectedPageId(updated.pages[0].id);
      }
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

    // If offline/GitHub Pages: allow direct browser-only MusicXML practice!
    if (!backendConnected) {
      if (!file.name.toLowerCase().endsWith('.xml') && !file.name.toLowerCase().endsWith('.musicxml')) {
        setErrorBanner('Im Browser-Modus ohne Backend werden .musicxml / .xml Dateien direkt unterstützt.');
        return;
      }
      if (localPracticeScore?.xmlUrl) URL.revokeObjectURL(localPracticeScore.xmlUrl);
      const url = URL.createObjectURL(file);
      setLocalPracticeScore({ title: file.name.replace(/\.[^.]+$/, ''), xmlUrl: url });
      return;
    }

    setErrorBanner(null);
    setBusyMessage(`Importiere „${file.name}“…`);
    try {
      const baseName = file.name.replace(/\.[^.]+$/, '') || 'Importiertes Stück';
      const target = await api.createProject(baseName, { source_type: 'import' });
      const updated = await api.importScore(target.id, file);
      syncProject(updated);
      setPreviewMode('merged');
      void refreshTaxonomy();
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
    try {
      const updated = await api.updateProject(activeProject.id, {
        page_order: pages.map((p) => p.id),
      });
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
      const updated = await api.deletePage(activeProject.id, pageId);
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
    const engineLabel = activeEngineInfo?.short_label ?? selectedEngine;
    setBusyMessage(
      `Erkenne ${activeProject.pages.length} Seite(n) mit ${engineLabel}… Bitte kurz warten.`
    );
    try {
      const updated = await api.recognizeProject(activeProject.id, selectedEngine, force);
      syncProject(updated);
      setPreviewMode('merged');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Erkennung fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleRecognizeSingle = async (page: PageInfo, engineOverride?: EngineMode) => {
    if (!activeProject) return;
    const engineToUse = engineOverride ?? selectedEngine;
    setErrorBanner(null);
    setBusyMessage(`Erkenne „${page.filename}“ (${engineToUse})…`);
    try {
      const updated = await api.recognizePage(activeProject.id, page.id, engineToUse);
      syncProject(updated);
      setSelectedPageId(page.id);
      setPreviewMode('page');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Erkennung fehlgeschlagen.');
    } finally {
      setBusyMessage(null);
    }
  };

  // Filtered & grouped library view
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
      if (groupBy === 'artist') {
        pushTo(p.artist.trim() || 'Ohne Interpret', p);
      } else if (groupBy === 'genre') {
        pushTo(p.genre.trim() || 'Ohne Kategorie', p);
      } else if (groupBy === 'tag') {
        if (p.tags.length === 0) {
          pushTo('Ohne Tag', p);
        } else {
          for (const t of p.tags) pushTo(t, p);
        }
      }
    }

    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b, 'de'))
      .map(([label, items]) => ({ label, items }));
  }, [projects, searchQuery, groupBy]);

  const selectedPage =
    activeProject?.pages.find((p) => p.id === selectedPageId) ?? activeProject?.pages[0] ?? null;

  const activeEngineInfo = capabilities?.engines.find((e) => e.id === selectedEngine);

  return (
    <div className="app-shell">
      {/* Top Header with Quick Camera Scan & Import */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <Music2 size={22} />
          </div>
          <div>
            <h1>MusiScan</h1>
            <span className="subtitle">Noten-OCR, Bibliothek &amp; Übe-Player</span>
          </div>
        </div>

        <div className="row gap-2 wrap">
          <button
            className="btn btn-primary btn-sm"
            onClick={() => setShowCamera(true)}
            title="Direkt mit der Kamera eine Partitur scannen"
          >
            <Camera size={16} /> Neuer Kamera-Scan
          </button>

          <input
            ref={importInputRef}
            type="file"
            accept=".musicxml,.mxl,.xml,.mid,.midi"
            style={{ display: 'none' }}
            onChange={handleImportScoreFile}
          />
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => importInputRef.current?.click()}
            title="Vorhandene MusicXML- oder MIDI-Datei zum Üben importieren"
          >
            <Upload size={15} /> MusicXML / MIDI importieren
          </button>

          {capabilities && (
            <div className="chip" title="Hardware-Status des OMR-Backends">
              <Cpu size={14} />
              {capabilities.has_gpu ? `GPU: ${capabilities.gpu_name}` : 'CPU'}
            </div>
          )}

          {installPrompt && (
            <button className="btn btn-secondary btn-sm" onClick={handleInstallPwa}>
              <Smartphone size={15} /> App installieren
            </button>
          )}
        </div>
      </header>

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
        <div className="banner-busy">
          <Loader2 size={18} className="spin" />
          <span>{busyMessage}</span>
        </div>
      )}

      <div className="layout">
        {/* Sidebar: Grouped Music Library */}
        <aside className="sidebar">
          <div className="sidebar-section">
            <h2>Noten-Bibliothek</h2>
            <form onSubmit={handleCreateProject} className="new-project-form">
              <input
                type="text"
                placeholder="Neues Stück anlegen…"
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-primary btn-icon-only"
                title="Neues Projekt anlegen"
              >
                <FolderPlus size={18} />
              </button>
            </form>
          </div>

          <div className="library-controls">
            <div className="search-box">
              <Search size={14} className="muted" />
              <input
                type="text"
                placeholder="Suchen (Titel, Interpret, Tag)…"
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
          </div>

          <div className="project-list">
            {projects.length === 0 ? (
              <p className="muted small">
                Noch kein Stück in der Bibliothek. Starte einen Kamera-Scan oder importiere
                Bilder/PDF/MusicXML.
              </p>
            ) : (
              groupedProjects.map((group) => (
                <div key={group.label} className="project-group">
                  {groupBy !== 'none' && <div className="group-heading">{group.label}</div>}
                  {group.items.map((proj) => {
                    const isActive = activeProject?.id === proj.id;
                    return (
                      <div
                        key={`${group.label}-${proj.id}`}
                        className={`project-item ${isActive ? 'active' : ''}`}
                        onClick={() => {
                          setActiveProject(proj);
                          setSelectedPageId(proj.pages[0]?.id ?? null);
                        }}
                      >
                        <div className="project-item-main">
                          <FileMusic size={17} className={isActive ? 'text-sky' : 'muted'} />
                          <div className="project-item-text">
                            <strong>{proj.name}</strong>
                            <span className="muted tiny">
                              {proj.artist ? `${proj.artist} · ` : ''}
                              {proj.source_type === 'import'
                                ? 'Import'
                                : `${proj.pages.length} Seite(n)`}
                              {proj.total_measures > 0 ? ` · ${proj.total_measures} Takte` : ''}
                            </span>
                            {proj.tags.length > 0 && (
                              <div className="row gap-1 wrap" style={{ marginTop: 3 }}>
                                {proj.tags.slice(0, 3).map((t) => (
                                  <span key={t} className="mini-tag">
                                    {t}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                        <button
                          className="btn-icon danger-hover"
                          title="Projekt löschen"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteProject(proj.id);
                          }}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </aside>

        {/* Main Workspace */}
        <main className="main">
          {/* GitHub Pages / Offline-Backend Helper & Practice Demo */}
          {!backendConnected && (
            <section className="card">
              <div className="card-header">
                <h3>OMR-Backend verbinden oder direkt im Browser üben</h3>
                <p className="muted small">
                  Für eigene <strong>Kamera-Scans &amp; PDF-OCR</strong> verbinde dein lokales
                  MusiScan-Backend (<code>.\start.ps1</code> → <code>http://localhost:8000</code>).
                  Du kannst aber auch <strong>ohne Backend</strong> sofort jede eigene{' '}
                  <code>.musicxml</code>-Datei zum Üben (mit laufendem Noten-Indikator &amp; BPM)
                  laden!
                </p>
              </div>
              <form onSubmit={handleSaveBackendUrl} className="row gap-2 wrap">
                <input
                  type="url"
                  placeholder="http://localhost:8000"
                  value={backendUrlInput}
                  onChange={(e) => setBackendUrlInput(e.target.value)}
                  className="url-input"
                />
                <button type="submit" className="btn btn-primary btn-sm">
                  Backend verbinden
                </button>
                <input
                  ref={localImportInputRef}
                  type="file"
                  accept=".musicxml,.xml"
                  style={{ display: 'none' }}
                  onChange={handleImportScoreFile}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => localImportInputRef.current?.click()}
                >
                  <Upload size={14} /> Eigene MusicXML im Browser üben
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowDemo((v) => !v)}
                >
                  {showDemo ? 'Demo ausblenden' : 'Demo anzeigen'}
                </button>
              </form>
            </section>
          )}

          {localPracticeScore && !backendConnected && (
            <section className="card">
              <ScorePreview
                title={`Übe-Modus: ${localPracticeScore.title}`}
                musicXmlUrl={localPracticeScore.xmlUrl}
                midiUrl={null}
                cacheKey={localPracticeScore.xmlUrl}
              />
            </section>
          )}

          {showDemo && !backendConnected && !localPracticeScore && (
            <section className="card">
              <div className="card-header">
                <h3>Demo-Vorschau &amp; Übe-Player: Beethoven – Für Elise (100 % MIDI-Abgleich)</h3>
                <span className="muted small">
                  Echter OMR-Scan von Seite 1 (abgeglichen gegen Original-MIDI: 100 % Tonhöhen-Treffer
                  auf den ersten 60 Noten). Teste den laufenden Noten-Cursor, Live-BPM und die
                  realistischen Instrumente!
                </span>
              </div>
              <div className="compare-grid">
                <div className="original-pane">
                  <div className="pane-title">Original-Scan: Beethoven – Für Elise (Seite 1)</div>
                  <img
                    src="./demo/fur_elise.png"
                    alt="Beethoven Für Elise Original-Scan"
                    className="original-full-img"
                  />
                </div>
                <ScorePreview
                  title="Erkanntes Ergebnis: Für Elise (MusicXML + Übe-Player)"
                  musicXmlUrl="./demo/fur_elise.musicxml"
                  midiUrl="./demo/fur_elise.mid"
                  cacheKey="demo-fur-elise-v1"
                />
              </div>
            </section>
          )}

          {/* Active Project Metadata & Smart Tagging */}
          {activeProject && backendConnected && (
            <section className="card">
              <div className="card-header row between wrap gap-2">
                <h3>Stück-Details &amp; Gruppierung</h3>
                <span className="muted tiny">
                  Alle Scans, MusicXML &amp; MIDI sind in diesem Projekt gebündelt.
                </span>
              </div>
              <ProjectMetadataEditor
                project={activeProject}
                taxonomy={taxonomy}
                onSave={async (patch) => {
                  const updated = await api.updateProject(activeProject.id, patch);
                  syncProject(updated);
                  void refreshTaxonomy();
                }}
              />
            </section>
          )}

          {/* Engine Mode Selector (Audiveris Precision + homr Fast + SMT++ Handwriting) */}
          {capabilities && (
            <section className="card">
              <div className="card-header">
                <h3>OMR-Erkennungsmodus</h3>
                <span className="muted small">
                  Für gedruckte Partituren &amp; hohe Tonhöhen-Genauigkeit empfehlen wir{' '}
                  <strong>Präzision (Audiveris)</strong>.
                </span>
              </div>
              <div className="engine-grid">
                {capabilities.engines.map((eng) => {
                  const selected = selectedEngine === eng.id;
                  return (
                    <button
                      key={eng.id}
                      type="button"
                      className={`engine-card ${selected ? 'selected' : ''} ${
                        !eng.available ? 'unavailable' : ''
                      }`}
                      onClick={() => setSelectedEngine(eng.id)}
                    >
                      <div className="row between">
                        <div className="row gap-2">
                          {eng.id === 'hybrid' ? (
                            <Award size={18} className="text-green" />
                          ) : eng.id === 'audiveris' ? (
                            <Award size={18} className="text-sky" />
                          ) : eng.id === 'standard' ? (
                            <Cpu size={18} className="text-sky" />
                          ) : (
                            <Sparkles size={18} className="text-violet" />
                          )}
                          <strong>{eng.name}</strong>
                        </div>
                        <span className={`badge ${eng.available ? 'badge-done' : 'badge-warn'}`}>
                          {eng.available ? 'Bereit' : 'Optional'}
                        </span>
                      </div>
                      <p className="muted small">{eng.description}</p>
                      <div className="tiny text-sky-soft">
                        Empfohlen für: {eng.recommended_for}
                      </div>
                      {!eng.available && (
                        <div className="tiny text-amber">{eng.status_message}</div>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Upload & Camera Dropzone */}
          {backendConnected && (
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
                  <h3>
                    Notenblätter hinzufügen
                    {activeProject ? ` → „${activeProject.name}“` : ''}
                  </h3>
                  <p className="muted small">
                    Mehrere Einzelbilder (JPG, PNG), mehrseitige PDFs oder direkt per Kamera
                    hinzufügen. Alle Seiten werden automatisch zu einer Partitur zusammengeführt.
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
                    <ImagePlus size={18} /> Bilder / PDF wählen
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Pages List + Recognize Action */}
          {activeProject && activeProject.pages.length > 0 && (
            <section className="card">
              <div className="card-header row between wrap gap-2">
                <div>
                  <h3>Seiten im Projekt ({activeProject.pages.length})</h3>
                  <span className="muted small">
                    Reihenfolge bestimmt die Zusammenführung in MusicXML &amp; MIDI.
                  </span>
                </div>

                <div className="row gap-2 wrap">
                  <button
                    className="btn btn-primary"
                    onClick={() => void handleRecognizeAll(false)}
                    disabled={!!busyMessage || !activeEngineInfo?.available}
                  >
                    <Play size={16} /> Alle erkennen ({activeEngineInfo?.short_label})
                  </button>
                  {activeProject.pages.some((p) => p.status === 'done') && (
                    <button
                      className="btn btn-secondary"
                      onClick={() => void handleRecognizeAll(true)}
                      disabled={!!busyMessage || !activeEngineInfo?.available}
                    >
                      <RefreshCw size={15} /> Alle neu erkennen
                    </button>
                  )}
                </div>
              </div>

              <div className="pages-grid">
                {activeProject.pages.map((page, index) => {
                  const isSelected = selectedPage?.id === page.id;
                  return (
                    <div
                      key={page.id}
                      className={`page-card ${isSelected ? 'selected' : ''}`}
                      onClick={() => {
                        setSelectedPageId(page.id);
                        if (page.has_musicxml) setPreviewMode('page');
                      }}
                    >
                      <div className="page-thumb-wrap">
                        <span className="page-num">Seite {index + 1}</span>
                        <img
                          src={api.pageImageUrl(activeProject.id, page.id)}
                          alt={page.filename}
                          className="page-thumb"
                          loading="lazy"
                        />
                      </div>

                      <div className="page-meta">
                        <strong className="truncate" title={page.filename}>
                          {page.filename}
                        </strong>

                        <div className="row gap-1 wrap">
                          {page.status === 'done' && (
                            <span className="badge badge-done">
                              <CheckCircle2 size={12} /> {page.measure_count} Takte ·{' '}
                              {page.note_count} Noten
                            </span>
                          )}
                          {page.status === 'pending' && (
                            <span className="badge badge-pending">
                              <Clock size={12} /> Bereit
                            </span>
                          )}
                          {page.status === 'processing' && (
                            <span className="badge badge-info">
                              <Loader2 size={12} className="spin" /> Läuft…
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
                              title="Seite entfernen"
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
            </section>
          )}

          {/* Result & Synchronized Practice Player */}
          {activeProject &&
            (activeProject.has_merged_musicxml || selectedPage?.has_musicxml) && (
              <section className="card">
                <div className="card-header row between wrap gap-2">
                  <div className="row gap-2 wrap">
                    <h3>Noten-Vorschau, Übe-Player &amp; Export</h3>
                    {activeProject.pages.length > 0 && (
                      <div className="segmented">
                        <button
                          className={previewMode === 'merged' ? 'active' : ''}
                          onClick={() => setPreviewMode('merged')}
                          disabled={!activeProject.has_merged_musicxml}
                        >
                          <Layers size={14} /> Gesamtes Stück ({activeProject.total_measures} Takte)
                        </button>
                        <button
                          className={previewMode === 'page' ? 'active' : ''}
                          onClick={() => setPreviewMode('page')}
                          disabled={!selectedPage?.has_musicxml}
                        >
                          <Eye size={14} /> Einzelseite + Original
                        </button>
                      </div>
                    )}
                  </div>

                  {activeProject.has_merged_musicxml && (
                    <div className="row gap-2 wrap">
                      <a
                        className="btn btn-primary btn-sm"
                        href={api.mergedMusicXmlUrl(activeProject.id)}
                        download
                      >
                        <Download size={15} /> Gesamt-MusicXML
                      </a>
                      {activeProject.has_merged_midi && (
                        <a
                          className="btn btn-secondary btn-sm"
                          href={api.mergedMidiUrl(activeProject.id)}
                          download
                        >
                          <Download size={15} /> Gesamt-MIDI
                        </a>
                      )}
                    </div>
                  )}
                </div>

                {previewMode === 'merged' && activeProject.has_merged_musicxml ? (
                  <ScorePreview
                    title={`${activeProject.name} (${activeProject.total_notes} Noten)`}
                    musicXmlUrl={api.mergedMusicXmlUrl(activeProject.id)}
                    midiUrl={
                      activeProject.has_merged_midi ? api.mergedMidiUrl(activeProject.id) : null
                    }
                    cacheKey={`${activeProject.updated_at}-merged`}
                  />
                ) : selectedPage && selectedPage.has_musicxml ? (
                  <div className="compare-grid">
                    <div className="original-pane">
                      <div className="pane-title">Original-Scan: {selectedPage.filename}</div>
                      <img
                        src={api.pageImageUrl(activeProject.id, selectedPage.id)}
                        alt={selectedPage.filename}
                        className="original-full-img"
                      />
                    </div>
                    <ScorePreview
                      title={`Erkannt: ${selectedPage.filename}`}
                      musicXmlUrl={api.pageMusicXmlUrl(activeProject.id, selectedPage.id)}
                      midiUrl={
                        selectedPage.has_midi
                          ? api.pageMidiUrl(activeProject.id, selectedPage.id)
                          : null
                      }
                      cacheKey={`${activeProject.updated_at}-${selectedPage.id}`}
                    />
                  </div>
                ) : null}
              </section>
            )}
        </main>
      </div>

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
