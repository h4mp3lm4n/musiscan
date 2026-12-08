import React, { useCallback, useEffect, useRef, useState } from 'react';
import { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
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
} from 'lucide-react';
import { api } from '../api';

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

const ZOOM_PRESETS = [0.6, 0.75, 0.9, 1.0, 1.25, 1.5];

type DisplayMode = 'score' | 'scan' | 'split';

interface StepNote {
  midi: number;
  durationBeats: number;
  velocity: number;
}

interface PlaybackStep {
  beat: number;
  notes: StepNote[];
}

interface ScorePreviewProps {
  title: string;
  musicXmlUrl: string | null;
  midiUrl: string | null;
  originalImageUrl?: string | null;
  cacheKey: string;
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, '0')}`;
}

/** Remove broken/unmatched OMR repeat tags and hard system breaks on narrow mobile screens. */
function sanitizeUnbalancedRepeats(xmlText: string): string {
  try {
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    let modified = false;
    const parts = Array.from(doc.getElementsByTagName('part'));
    for (const part of parts) {
      const repeats = Array.from(part.getElementsByTagName('repeat'));
      const endings = Array.from(part.getElementsByTagName('ending'));
      const fwd = repeats.filter((r) => r.getAttribute('direction') === 'forward').length;
      const bwd = repeats.filter((r) => r.getAttribute('direction') === 'backward').length;
      if (fwd !== bwd || endings.length > 0) {
        repeats.forEach((r) => r.parentNode?.removeChild(r));
        endings.forEach((e) => e.parentNode?.removeChild(e));
        modified = true;
      }
    }
    // Strip fixed <print new-system="yes"/> so OSMD wraps measures cleanly on narrow Android screens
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
  if (width < 420) return 0.54;
  if (width < 600) return 0.66;
  if (width < 840) return 0.8;
  if (width < 1120) return 0.92;
  return 1.02;
}

export const ScorePreview: React.FC<ScorePreviewProps> = ({
  title,
  musicXmlUrl,
  midiUrl,
  originalImageUrl,
  cacheKey,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const stepsRef = useRef<PlaybackStep[]>([]);
  const totalBeatsRef = useRef<number>(0);

  // Audio engines
  const audioCtxRef = useRef<AudioContext | null>(null);
  const soundfontRef = useRef<Soundfont | null>(null);
  const loadedInstRef = useRef<InstrumentId | null>(null);
  const fallbackSynthRef = useRef<Tone.PolySynth | null>(null);

  // Playback scheduler refs
  const playingRef = useRef(false);
  const stepIndexRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const bpmRef = useRef(100);

  const [displayMode, setDisplayMode] = useState<DisplayMode>(musicXmlUrl ? 'score' : 'scan');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [zoomMode, setZoomMode] = useState<'auto' | 'manual'>('auto');
  const [zoom, setZoom] = useState(() => computeSmartZoom(window.innerWidth));

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [audioLoading, setAudioLoading] = useState(false);
  const [bpm, setBpm] = useState(100);
  const [instrument, setInstrument] = useState<InstrumentId>('acoustic_grand_piano');
  const [currentBeat, setCurrentBeat] = useState(0);
  const [totalBeats, setTotalBeats] = useState(0);
  const [stepCount, setStepCount] = useState(0);

  useEffect(() => {
    bpmRef.current = bpm;
  }, [bpm]);

  // Auto-switch displayMode if the active piece has only a scan (e.g. handwritten manuscript) or only MusicXML
  useEffect(() => {
    if (!musicXmlUrl && originalImageUrl) {
      setDisplayMode('scan');
    } else if (musicXmlUrl && !originalImageUrl) {
      setDisplayMode('score');
    }
  }, [musicXmlUrl, originalImageUrl]);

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

  // Sync browser native fullscreen exit (e.g. Escape key)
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
        // Best-effort landscape lock on mobile devices for wide sheet music view
        const orient = screen.orientation as unknown as { lock?: (m: string) => Promise<void> };
        await orient?.lock?.('landscape').catch(() => {});
      } else if (!next && document.fullscreenElement) {
        await document.exitFullscreen();
        const orient = screen.orientation as unknown as { unlock?: () => void };
        orient?.unlock?.();
      }
    } catch {
      // CSS fixed fullscreen still works seamlessly on iOS Safari!
    }
  };

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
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

  const stopPlayback = useCallback((resetCursor = true) => {
    clearTimer();
    playingRef.current = false;
    setIsPlaying(false);
    setIsPaused(false);
    stopAllSound();
    if (resetCursor) {
      stepIndexRef.current = 0;
      setCurrentBeat(0);
      try {
        osmdRef.current?.cursor?.reset();
        osmdRef.current?.cursor?.show();
      } catch {
        // ignore
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      stopPlayback(false);
      fallbackSynthRef.current?.dispose();
      audioCtxRef.current?.close().catch(() => {});
    };
  }, [stopPlayback]);

  const extractStepsFromOsmd = (osmd: OpenSheetMusicDisplay) => {
    const steps: PlaybackStep[] = [];
    const cursor = osmd.cursor;
    if (!cursor) return { steps, maxBeats: 0 };

    cursor.reset();
    let maxBeats = 0;
    let lastBeat = -1;
    let guard = 0;

    while (!cursor.Iterator.EndReached && guard < 12000) {
      guard++;
      const beat = cursor.Iterator.currentTimeStamp.RealValue * 4;
      // Guard against any broken repeat loop jumping backwards
      if (beat < lastBeat) break;
      lastBeat = beat;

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
        if (beat + durBeats > maxBeats) {
          maxBeats = beat + durBeats;
        }
        stepNotes.push({ midi, durationBeats: durBeats, velocity: 90 });
      }

      steps.push({ beat, notes: stepNotes });
      cursor.next();
    }

    cursor.reset();
    cursor.show();
    return { steps, maxBeats };
  };

  useEffect(() => {
    stopPlayback(false);
    stepsRef.current = [];
    totalBeatsRef.current = 0;
    setTotalBeats(0);
    setStepCount(0);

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
        const xmlText = sanitizeUnbalancedRepeats(rawXml);
        if (cancelled || !containerRef.current) return;

        containerRef.current.innerHTML = '';
        const osmd = new OpenSheetMusicDisplay(containerRef.current, {
          autoResize: true,
          drawTitle: true,
          drawSubtitle: true,
          drawComposer: true,
          drawPartNames: true,
          drawMeasureNumbers: true,
          drawMeasureNumbersOnlyAtSystemStart: true,
          followCursor: true,
          cursorsOptions: [
            {
              type: 0,
              color: '#0284c7',
              alpha: 0.4,
              follow: true,
            },
          ],
          backend: 'svg',
        });

        // Apply noble classical engraving styling (Henle/Peters-inspired)
        osmd.EngravingRules.DefaultFontFamily = 'Georgia, "Times New Roman", serif';
        osmd.EngravingRules.PageTopMargin = 3.5;
        osmd.EngravingRules.PageLeftMargin = 2.5;
        osmd.EngravingRules.PageRightMargin = 2.5;
        osmd.EngravingRules.StaffDistance = 7.0;
        osmd.EngravingRules.BetweenStaffDistance = 6.0;
        osmd.EngravingRules.MinSkyBottomDistBetweenSystems = 4.5;

        osmdRef.current = osmd;
        await osmd.load(xmlText);
        if (cancelled || !containerRef.current) return;
        // Wait a frame if container has not been laid out yet to prevent OSMD width=0 errors
        if (containerRef.current.clientWidth === 0) {
          await new Promise((r) => requestAnimationFrame(r));
        }
        if (cancelled || !containerRef.current || containerRef.current.clientWidth === 0) return;
        osmd.zoom = zoom;
        osmd.render();

        const scoreBpm = osmd.Sheet?.DefaultStartTempoInBpm;
        if (scoreBpm && scoreBpm >= 40 && scoreBpm <= 220) {
          setBpm(Math.round(scoreBpm));
        }

        const { steps, maxBeats } = extractStepsFromOsmd(osmd);
        stepsRef.current = steps;
        totalBeatsRef.current = maxBeats;
        setTotalBeats(maxBeats);
        setStepCount(steps.length);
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
        const wasPlaying = playingRef.current;
        if (wasPlaying) stopPlayback(true);
        osmdRef.current.zoom = zoom;
        osmdRef.current.render();
        osmdRef.current.cursor?.reset();
        osmdRef.current.cursor?.show();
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
    const secPerBeat = 60 / bpmRef.current;
    const sf = soundfontRef.current;

    if (sf && audioCtxRef.current) {
      const now = audioCtxRef.current.currentTime;
      for (const n of notes) {
        sf.start({
          note: n.midi,
          velocity: n.velocity,
          time: now,
          duration: Math.max(0.08, n.durationBeats * secPerBeat),
        });
      }
    } else if (fallbackSynthRef.current) {
      for (const n of notes) {
        const freq = Tone.Frequency(n.midi, 'midi').toFrequency();
        fallbackSynthRef.current.triggerAttackRelease(
          freq,
          Math.max(0.08, n.durationBeats * secPerBeat)
        );
      }
    }
  };

  const scheduleNextStep = () => {
    if (!playingRef.current) return;
    const steps = stepsRef.current;
    const idx = stepIndexRef.current;

    if (idx >= steps.length) {
      stopPlayback(true);
      return;
    }

    const current = steps[idx];
    setCurrentBeat(current.beat);

    if (current.notes.length > 0) {
      triggerStepNotes(current.notes);
    }

    const cursor = osmdRef.current?.cursor;
    if (cursor) {
      if (idx === 0) {
        cursor.reset();
        cursor.show();
      } else {
        cursor.next();
      }
    }

    stepIndexRef.current = idx + 1;

    const nextStep = steps[idx + 1];
    const secPerBeat = 60 / bpmRef.current;
    const deltaBeats = nextStep
      ? Math.max(0.05, nextStep.beat - current.beat)
      : Math.max(0.5, totalBeatsRef.current - current.beat);

    timerRef.current = window.setTimeout(() => {
      scheduleNextStep();
    }, Math.round(deltaBeats * secPerBeat * 1000));
  };

  const handlePlayPause = async () => {
    if (isPlaying) {
      clearTimer();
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

    if (!isPaused) {
      stepIndexRef.current = 0;
      osmdRef.current?.cursor?.reset();
      osmdRef.current?.cursor?.show();
    }

    playingRef.current = true;
    setIsPlaying(true);
    setIsPaused(false);
    scheduleNextStep();
  };

  const handleInstrumentChange = async (newInst: InstrumentId) => {
    setInstrument(newInst);
    if (isPlaying) {
      await ensureInstrumentLoaded(newInst);
    }
  };

  const handleZoomSelect = (val: string) => {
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
    setZoomMode('manual');
    setZoom((z) => Math.max(0.45, Math.min(1.6, +(z + delta).toFixed(2))));
  };

  const secPerBeat = 60 / bpm;
  const elapsedSec = currentBeat * secPerBeat;
  const totalSec = totalBeats * secPerBeat;
  const progressPct = totalBeats > 0 ? Math.min(100, (currentBeat / totalBeats) * 100) : 0;

  return (
    <div ref={stageRef} className={`practice-stage ${isFullscreen ? 'is-fullscreen' : ''}`}>
      {/* Compact Unified Stage Header & Controls */}
      <div className="stage-controls">
        <div className="stage-row-top">
          <div className="stage-title truncate" title={title}>
            <strong>{title}</strong>
          </div>

          <div className="row gap-1 wrap">
            {/* View Mode Switcher: MusicXML / Scan / Split */}
            <div className="segmented">
              <button
                type="button"
                className={displayMode === 'score' ? 'active' : ''}
                onClick={() => setDisplayMode('score')}
                disabled={!musicXmlUrl}
                title="Nobler Notensatz (MusicXML)"
              >
                <Music size={14} /> <span className="hide-xs">Notensatz</span>
              </button>
              {originalImageUrl && (
                <button
                  type="button"
                  className={displayMode === 'scan' ? 'active' : ''}
                  onClick={() => setDisplayMode('scan')}
                  title="Original-Scan anzeigen"
                >
                  <FileText size={14} /> <span className="hide-xs">Original</span>
                </button>
              )}
              {originalImageUrl && musicXmlUrl && (
                <button
                  type="button"
                  className={`hide-sm ${displayMode === 'split' ? 'active' : ''}`}
                  onClick={() => setDisplayMode('split')}
                  title="Original & Notensatz nebeneinander"
                >
                  <Columns2 size={14} /> Vergleich
                </button>
              )}
            </div>

            {/* Smart Zoom Controls */}
            <div className="zoom-group">
              <button className="btn-icon" onClick={() => nudgeZoom(-0.1)} title="Verkleinern">
                <ZoomOut size={15} />
              </button>
              <select
                className="zoom-select"
                value={zoomMode === 'auto' ? 'auto' : String(zoom)}
                onChange={(e) => handleZoomSelect(e.target.value)}
                title="Zoomstufe wählen"
              >
                <option value="auto">Auto ({Math.round(zoom * 100)}%)</option>
                {ZOOM_PRESETS.map((p) => (
                  <option key={p} value={String(p)}>
                    {Math.round(p * 100)}%
                  </option>
                ))}
              </select>
              <button className="btn-icon" onClick={() => nudgeZoom(0.1)} title="Vergrößern">
                <ZoomIn size={15} />
              </button>
            </div>

            {/* Fullscreen / Landscape Maximize Button */}
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => void toggleFullscreen()}
              title={isFullscreen ? 'Vollbild beenden' : 'Vollbild / Breitbild maximieren'}
            >
              {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              <span className="hide-xs">{isFullscreen ? 'Beenden' : 'Vollbild'}</span>
            </button>
          </div>
        </div>

        {/* Playback Transport Bar */}
        {musicXmlUrl && displayMode !== 'scan' && (
          <div className="audio-bar">
            <div className="row gap-1">
              <button
                className={`btn ${isPlaying ? 'btn-secondary' : 'btn-primary'} btn-sm`}
                onClick={() => void handlePlayPause()}
                disabled={audioLoading || loading || stepCount === 0}
              >
                {audioLoading ? (
                  <Loader2 size={15} className="spin" />
                ) : isPlaying ? (
                  <Pause size={15} />
                ) : (
                  <Play size={15} />
                )}
                {isPlaying ? 'Pause' : isPaused ? 'Weiter' : 'Abspielen'}
              </button>

              {(isPlaying || isPaused) && (
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => stopPlayback(true)}
                  title="An den Anfang"
                >
                  <RotateCcw size={14} />
                </button>
              )}
            </div>

            <div className="audio-progress-wrap">
              <div className="audio-progress-track">
                <div className="audio-progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
              <span className="tiny muted audio-time">
                {formatTime(elapsedSec)} / {totalSec > 0 ? formatTime(totalSec) : '--:--'}
              </span>
            </div>

            <div className="row gap-2 wrap">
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

              {!isFullscreen && (
                <div className="row gap-1">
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
              )}
            </div>
          </div>
        )}
      </div>

      {/* Main Sheet / Scan Canvas */}
      <div className={`stage-body ${displayMode === 'split' ? 'is-split' : ''}`}>
        {(displayMode === 'scan' || displayMode === 'split') && originalImageUrl && (
          <div className="scan-canvas-wrap">
            <img
              src={originalImageUrl}
              alt="Original-Scan"
              className="scan-zoom-img"
              style={{ width: `${Math.round(zoom * 100)}%` }}
            />
          </div>
        )}

        {(displayMode === 'score' || displayMode === 'split') && (
          <div className="score-canvas-wrap noble-paper">
            {loading && (
              <div className="score-overlay">
                <Loader2 size={28} className="spin" />
                <span>Notensatz wird gestochen…</span>
              </div>
            )}
            {error && <div className="alert-error">{error}</div>}
            <div ref={containerRef} className="osmd-container" />
          </div>
        )}
      </div>
    </div>
  );
};
