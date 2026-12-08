import React, { useEffect, useRef, useState } from 'react';
import { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { Soundfont } from 'smplr';
import * as Tone from 'tone';
import {
  Play,
  Pause,
  Square,
  ZoomIn,
  ZoomOut,
  Download,
  Volume2,
  Loader2,
  Gauge,
  RotateCcw,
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
  cacheKey: string;
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, '0')}`;
}

export const ScorePreview: React.FC<ScorePreviewProps> = ({
  title,
  musicXmlUrl,
  midiUrl,
  cacheKey,
}) => {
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

  const [zoom, setZoom] = useState(0.85);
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

  const stopPlayback = (resetCursor = true) => {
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
  };

  useEffect(() => {
    return () => {
      stopPlayback(false);
      fallbackSynthRef.current?.dispose();
      audioCtxRef.current?.close().catch(() => {});
    };
  }, []);

  const extractStepsFromOsmd = (osmd: OpenSheetMusicDisplay) => {
    const steps: PlaybackStep[] = [];
    const cursor = osmd.cursor;
    if (!cursor) return { steps, maxBeats: 0 };

    cursor.reset();
    let maxBeats = 0;
    let guard = 0;
    while (!cursor.Iterator.EndReached && guard < 12000) {
      guard++;
      const beat = cursor.Iterator.currentTimeStamp.RealValue * 4;
      const notesUnder = cursor.NotesUnderCursor();
      const stepNotes: StepNote[] = [];

      for (const n of notesUnder) {
        if (n.isRest()) continue;
        // Skip continuation notes of a tie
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

    if (!musicXmlUrl || !containerRef.current) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    const renderScore = async () => {
      try {
        const fetchUrl = musicXmlUrl.startsWith('blob:')
          ? musicXmlUrl
          : `${musicXmlUrl}?v=${encodeURIComponent(cacheKey)}`;
        const xmlText = await api.fetchText(fetchUrl);
        if (cancelled || !containerRef.current) return;

        containerRef.current.innerHTML = '';
        const osmd = new OpenSheetMusicDisplay(containerRef.current, {
          autoResize: true,
          drawTitle: true,
          drawPartNames: true,
          drawMeasureNumbers: true,
          followCursor: true,
          cursorsOptions: [
            {
              type: 0,
              color: '#0284c7',
              alpha: 0.45,
              follow: true,
            },
          ],
          backend: 'svg',
        });
        osmdRef.current = osmd;
        await osmd.load(xmlText);
        if (cancelled) return;
        osmd.zoom = zoom;
        osmd.render();

        // Read default BPM from score if available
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
  }, [musicXmlUrl, cacheKey]);

  useEffect(() => {
    if (osmdRef.current && musicXmlUrl && !loading && !error) {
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
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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
      // Offline fallback: warm Tone.js PolySynth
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

    // Play notes at this cursor position
    if (current.notes.length > 0) {
      triggerStepNotes(current.notes);
    }

    // Move visual OSMD cursor smoothly on mobile & desktop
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
      // Pause at current cursor position
      clearTimer();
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

  const secPerBeat = 60 / bpm;
  const elapsedSec = currentBeat * secPerBeat;
  const totalSec = totalBeats * secPerBeat;
  const progressPct = totalBeats > 0 ? Math.min(100, (currentBeat / totalBeats) * 100) : 0;

  return (
    <div className="score-panel">
      <div className="score-toolbar">
        <div className="row gap-2">
          <Volume2 size={18} className="text-sky" />
          <strong>{title}</strong>
        </div>

        <div className="row gap-2 wrap">
          <div className="zoom-group">
            <button
              className="btn-icon"
              onClick={() => setZoom((z) => Math.max(0.45, +(z - 0.1).toFixed(2)))}
              title="Verkleinern"
            >
              <ZoomOut size={16} />
            </button>
            <span className="zoom-label">{Math.round(zoom * 100)}%</span>
            <button
              className="btn-icon"
              onClick={() => setZoom((z) => Math.min(1.5, +(z + 0.1).toFixed(2)))}
              title="Vergrößern"
            >
              <ZoomIn size={16} />
            </button>
          </div>

          {musicXmlUrl && (
            <a className="btn btn-secondary btn-sm" href={musicXmlUrl} download>
              <Download size={15} /> MusicXML
            </a>
          )}
          {midiUrl && (
            <a className="btn btn-secondary btn-sm" href={midiUrl} download>
              <Download size={15} /> MIDI
            </a>
          )}
        </div>
      </div>

      {/* Synchronized Practice Player Bar (Cursor + BPM + Realistic Instruments) */}
      {musicXmlUrl && (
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
              {isPlaying ? 'Pause' : isPaused ? 'Weiter' : 'Üben / Abspielen'}
            </button>

            {(isPlaying || isPaused) && (
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => stopPlayback(true)}
                title="Zurück an den Anfang"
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
            <label className="audio-control" title="Übe-Tempo live in BPM anpassen">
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
              title="Realistisches Instrument wählen"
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
          </div>
        </div>
      )}

      <div className="score-canvas-wrap">
        {loading && (
          <div className="score-overlay">
            <Loader2 size={28} className="spin" />
            <span>Notenblatt &amp; Übe-Cursor werden vorbereitet…</span>
          </div>
        )}
        {error && <div className="alert-error">{error}</div>}
        <div ref={containerRef} className="osmd-container" />
      </div>
    </div>
  );
};
