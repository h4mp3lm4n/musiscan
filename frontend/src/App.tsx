import React, { useCallback, useEffect, useRef, useState } from 'react';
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
} from 'lucide-react';
import { api, getBackendOrigin, setBackendOrigin } from './api';
import { CameraModal } from './components/CameraModal';
import { ScorePreview } from './components/ScorePreview';
import type { EngineMode, PageInfo, ProjectInfo, SystemCapabilities } from './types';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const App: React.FC = () => {
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectInfo | null>(null);
  const [selectedEngine, setSelectedEngine] = useState<EngineMode>('standard');
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<'merged' | 'page'>('merged');

  const [newProjectName, setNewProjectName] = useState('');
  const [showCamera, setShowCamera] = useState(false);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [backendConnected, setBackendConnected] = useState(true);
  const [backendUrlInput, setBackendUrlInput] = useState(getBackendOrigin());
  const [showDemo, setShowDemo] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const loadInitial = useCallback(async () => {
    setErrorBanner(null);
    try {
      const [caps, list] = await Promise.all([api.getCapabilities(), api.listProjects()]);
      setCapabilities(caps);
      setSelectedEngine(caps.recommended_engine);
      setProjects(list);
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

  const handleSaveBackendUrl = (e: React.FormEvent) => {
    e.preventDefault();
    setBackendOrigin(backendUrlInput);
    void loadInitial();
  };

  useEffect(() => {
    loadInitial();
  }, [loadInitial]);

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
    const name = newProjectName.trim() || `Partitur ${projects.length + 1}`;
    setErrorBanner(null);
    try {
      const created = await api.createProject(name);
      syncProject(created);
      setNewProjectName('');
      setSelectedPageId(null);
      setPreviewMode('merged');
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
        const baseName = files[0].name.replace(/\.[^.]+$/, '') || 'Neues Notenprojekt';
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

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    void ensureProjectAndUpload(list);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const list = Array.from(e.dataTransfer.files).filter(
      (f) => f.type.startsWith('image/') || f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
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
      setErrorBanner(err instanceof Error ? err.message : 'Reihenfolge konnte nicht geändert werden.');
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
    const engineLabel =
      selectedEngine === 'standard' ? 'Standard (homr)' : 'Handschrift / Pro (SMT++)';
    setBusyMessage(
      `Erkenne ${activeProject.pages.length} Seite(n) mit ${engineLabel}… Das kann pro Seite ca. 10–30 Sekunden dauern.`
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

  const selectedPage =
    activeProject?.pages.find((p) => p.id === selectedPageId) ?? activeProject?.pages[0] ?? null;

  const activeEngineInfo = capabilities?.engines.find((e) => e.id === selectedEngine);

  return (
    <div className="app-shell">
      {/* Top Header */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <Music2 size={22} />
          </div>
          <div>
            <h1>MusiScan</h1>
            <span className="subtitle">Noten-OCR zu MusicXML &amp; MIDI</span>
          </div>
        </div>

        <div className="row gap-2 wrap">
          {capabilities && (
            <div className="chip" title="Hardware-Status des OMR-Backends">
              <Cpu size={14} />
              {capabilities.has_gpu ? `GPU: ${capabilities.gpu_name}` : 'CPU-Modus (ONNX)'}
            </div>
          )}

          {installPrompt && (
            <button className="btn btn-primary btn-sm" onClick={handleInstallPwa}>
              <Smartphone size={15} /> Als App installieren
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
        {/* Sidebar: Multi-Page Projects */}
        <aside className="sidebar">
          <div className="sidebar-section">
            <h2>Projekte</h2>
            <form onSubmit={handleCreateProject} className="new-project-form">
              <input
                type="text"
                placeholder="Neues Stück / Projekt…"
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
              />
              <button type="submit" className="btn btn-primary btn-icon-only" title="Neues Projekt anlegen">
                <FolderPlus size={18} />
              </button>
            </form>
          </div>

          <div className="project-list">
            {projects.length === 0 ? (
              <p className="muted small">
                Noch kein Projekt vorhanden. Lege eins an oder lade direkt Notenbilder / PDFs hoch.
              </p>
            ) : (
              projects.map((proj) => {
                const isActive = activeProject?.id === proj.id;
                const doneCount = proj.pages.filter((p) => p.status === 'done').length;
                return (
                  <div
                    key={proj.id}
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
                          {proj.pages.length} Seite(n) · {doneCount} erkannt
                          {proj.total_measures > 0 ? ` · ${proj.total_measures} Takte` : ''}
                        </span>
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
              })
            )}
          </div>
        </aside>

        {/* Main Workspace */}
        <main className="main">
          {/* GitHub Pages / Offline-Backend Helper & Demo */}
          {!backendConnected && (
            <section className="card">
              <div className="card-header">
                <h3>OMR-Backend verbinden oder Live-Demo testen</h3>
                <p className="muted small">
                  GitHub Pages hostet die installierbare Web-App (PWA). Für eigene Scans verbinde
                  dein lokales MusiScan-Backend (z. B. <code>http://localhost:8000</code> via{' '}
                  <code>.\start.ps1</code>) – oder teste direkt unten unseren echten{' '}
                  <strong>homr</strong>-Scan von Bachs Fuge (28 Takte, 695 Noten) inkl. Audio-Player!
                </p>
              </div>
              <form onSubmit={handleSaveBackendUrl} className="row gap-2 wrap">
                <input
                  type="url"
                  placeholder="http://localhost:8000"
                  value={backendUrlInput}
                  onChange={(e) => setBackendUrlInput(e.target.value)}
                  style={{
                    flex: '1 1 240px',
                    background: 'var(--bg)',
                    border: '1px solid var(--border)',
                    color: 'var(--text)',
                    borderRadius: 8,
                    padding: '0.5rem 0.7rem',
                  }}
                />
                <button type="submit" className="btn btn-primary btn-sm">
                  Backend verbinden
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowDemo((v) => !v)}
                >
                  {showDemo ? 'Demo ausblenden' : 'Bach-Demo anzeigen'}
                </button>
              </form>
            </section>
          )}

          {showDemo && !backendConnected && (
            <section className="card">
              <div className="card-header">
                <h3>Demo-Ergebnis: J. S. Bach – Wohltemperiertes Klavier II (Fuga in As-Dur)</h3>
                <span className="muted small">
                  Erkannt mit MusiScan Standard-Engine (homr ONNX): 2 Stimmen, 28 Takte, 695 Noten.
                </span>
              </div>
              <div className="compare-grid">
                <div className="original-pane">
                  <div className="pane-title">Original-Scan (Wikimedia Commons)</div>
                  <img
                    src="./demo/bach_fuga.jpg"
                    alt="Bach Fuga Original-Scan"
                    className="original-full-img"
                  />
                </div>
                <ScorePreview
                  title="Erkanntes Ergebnis (MusicXML + Audio)"
                  musicXmlUrl="./demo/bach_fuga.musicxml"
                  midiUrl="./demo/bach_fuga.mid"
                  cacheKey="demo-bach-v1"
                />
              </div>
            </section>
          )}

          {/* Engine Mode Selector (2-Modi-Konzept) */}
          {capabilities && (
            <section className="card">
              <div className="card-header">
                <h3>1. OMR-Erkennungsmodus wählen</h3>
                <span className="muted small">
                  Du kannst jederzeit einzelne Seiten mit dem jeweils anderen Modus neu erkennen.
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
                          {eng.id === 'standard' ? (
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
                  2. Notenblätter hinzufügen
                  {activeProject ? ` → „${activeProject.name}“` : ''}
                </h3>
                <p className="muted small">
                  Lade mehrere einzelne Bilder (JPG, PNG, WebP), mehrseitige PDFs oder fotografiere
                  Seiten direkt mit der Kamera. Alle Seiten werden zu einer Partitur zusammengeführt.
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
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!!busyMessage}
                >
                  <ImagePlus size={18} /> Bilder / PDF wählen
                </button>
                <button
                  className="btn btn-secondary"
                  onClick={() => setShowCamera(true)}
                  disabled={!!busyMessage}
                >
                  <Camera size={18} /> Kamera-Scan
                </button>
              </div>
            </div>
          </section>

          {/* Pages List + Recognize Action */}
          {activeProject && activeProject.pages.length > 0 && (
            <section className="card">
              <div className="card-header row between wrap gap-2">
                <div>
                  <h3>
                    3. Seiten im Projekt ({activeProject.pages.length})
                  </h3>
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
                    <Play size={16} /> Alle Seiten erkennen ({activeEngineInfo?.short_label})
                  </button>
                  {activeProject.pages.some((p) => p.status === 'done') && (
                    <button
                      className="btn btn-secondary"
                      onClick={() => void handleRecognizeAll(true)}
                      disabled={!!busyMessage || !activeEngineInfo?.available}
                      title="Alle Seiten mit dem aktuell gewählten Modus erneut erkennen"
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
                              <CheckCircle2 size={12} /> {page.measure_count} Takte · {page.note_count} Noten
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
                              title="Nach vorne verschieben"
                            >
                              <ArrowUp size={14} />
                            </button>
                            <button
                              className="btn-icon"
                              disabled={index === activeProject.pages.length - 1 || !!busyMessage}
                              onClick={() => void handleMovePage(index, 1)}
                              title="Nach hinten verschieben"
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

          {/* Result & Live MusicXML/MIDI Preview */}
          {activeProject &&
            (activeProject.has_merged_musicxml || selectedPage?.has_musicxml) && (
              <section className="card">
                <div className="card-header row between wrap gap-2">
                  <div className="row gap-2 wrap">
                    <h3>4. Ergebnis, Vorschau &amp; Export</h3>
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
                        <Eye size={14} /> Einzelseite + Originalvergleich
                      </button>
                    </div>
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
                    title={`${activeProject.name} (Zusammengeführt · ${activeProject.total_notes} Noten)`}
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
