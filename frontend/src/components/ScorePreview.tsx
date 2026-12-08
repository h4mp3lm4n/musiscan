import React, { useEffect, useRef, useState } from 'react';
import { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { Midi } from '@tonejs/midi';
import * as Tone from 'tone';
import { Play, Square, ZoomIn, ZoomOut, Download, Volume2, Loader2, Gauge } from 'lucide-react';
import { api } from '../api';

type SoundPreset = 'piano' | 'epiano' | 'organ';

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
  const synthRef = useRef<Tone.PolySynth | null>(null);
  const stopTimeoutRef = useRef<number | null>(null);
  const tickIntervalRef = useRef<number | null>(null);
  const playStartWallRef = useRef<number>(0);

  const [zoom, setZoom] = useState(0.85);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Audio playback state
  const [isPlaying, setIsPlaying] = useState(false);
  const [audioLoading, setAudioLoading] = useState(false);
  const [bpm, setBpm] = useState(120);
  const [soundPreset, setSoundPreset] = useState<SoundPreset>('piano');
  const [currentTime, setCurrentTime] = useState(0);
  const [totalDuration, setTotalDuration] = useState(0);

  const disposeSynth = () => {
    if (synthRef.current) {
      try {
        synthRef.current.releaseAll();
        synthRef.current.dispose();
      } catch {
        // ignore
      }
      synthRef.current = null;
    }
  };

  const stopPlayback = () => {
    if (stopTimeoutRef.current) {
      window.clearTimeout(stopTimeoutRef.current);
      stopTimeoutRef.current = null;
    }
    if (tickIntervalRef.current) {
      window.clearInterval(tickIntervalRef.current);
      tickIntervalRef.current = null;
    }
    try {
      Tone.getTransport().stop();
      Tone.getTransport().cancel();
      synthRef.current?.releaseAll();
    } catch {
      // ignore
    }
    setIsPlaying(false);
    setCurrentTime(0);
  };

  useEffect(() => {
    return () => {
      stopPlayback();
      disposeSynth();
    };
  }, []);

  useEffect(() => {
    stopPlayback();
    setTotalDuration(0);
    if (!musicXmlUrl || !containerRef.current) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    const renderScore = async () => {
      try {
        const xmlText = await api.fetchText(`${musicXmlUrl}?v=${encodeURIComponent(cacheKey)}`);
        if (cancelled || !containerRef.current) return;

        containerRef.current.innerHTML = '';
        const osmd = new OpenSheetMusicDisplay(containerRef.current, {
          autoResize: true,
          drawTitle: true,
          drawPartNames: true,
          drawMeasureNumbers: true,
          backend: 'svg',
        });
        osmdRef.current = osmd;
        await osmd.load(xmlText);
        if (cancelled) return;
        osmd.zoom = zoom;
        osmd.render();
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
        osmdRef.current.zoom = zoom;
        osmdRef.current.render();
      } catch {
        // ignore
      }
    }
  }, [zoom]);

  const buildSynth = (preset: SoundPreset): Tone.PolySynth => {
    disposeSynth();
    const synth =
      preset === 'piano'
        ? new Tone.PolySynth(Tone.Synth, {
            oscillator: { type: 'triangle8' },
            envelope: { attack: 0.008, decay: 0.35, sustain: 0.2, release: 0.85 },
          }).toDestination()
        : preset === 'epiano'
          ? new Tone.PolySynth(Tone.Synth, {
              oscillator: { type: 'sine' },
              envelope: { attack: 0.01, decay: 0.5, sustain: 0.3, release: 1.1 },
            }).toDestination()
          : new Tone.PolySynth(Tone.Synth, {
              oscillator: { type: 'sawtooth4' },
              envelope: { attack: 0.03, decay: 0.1, sustain: 0.75, release: 0.25 },
            }).toDestination();
    synth.volume.value = preset === 'organ' ? -14 : -8;
    synthRef.current = synth;
    return synth;
  };

  const handleTogglePlay = async () => {
    if (isPlaying) {
      stopPlayback();
      return;
    }
    if (!midiUrl) return;

    setAudioLoading(true);
    setError(null);
    try {
      await Tone.start();
      const buf = await api.fetchArrayBuffer(`${midiUrl}?v=${encodeURIComponent(cacheKey)}`);
      const midi = new Midi(buf);

      const synth = buildSynth(soundPreset);

      Tone.getTransport().stop();
      Tone.getTransport().cancel();

      let maxEnd = 0;
      const originalBpm = midi.header.tempos[0]?.bpm || 120;
      const scale = originalBpm / bpm;

      midi.tracks.forEach((track) => {
        track.notes.forEach((n) => {
          const startScaled = n.time * scale;
          const durScaled = Math.max(0.05, n.duration * scale);
          const end = startScaled + durScaled;
          if (end > maxEnd) maxEnd = end;
          Tone.getTransport().schedule((time) => {
            synth.triggerAttackRelease(n.name, durScaled, time, Math.min(1, n.velocity + 0.15));
          }, startScaled);
        });
      });

      if (maxEnd === 0) {
        setError('Keine spielbaren Noten in der MIDI-Spur gefunden.');
        return;
      }

      setTotalDuration(maxEnd);
      setCurrentTime(0);
      playStartWallRef.current = performance.now();

      Tone.getTransport().start();
      setIsPlaying(true);

      tickIntervalRef.current = window.setInterval(() => {
        const elapsed = (performance.now() - playStartWallRef.current) / 1000;
        setCurrentTime(Math.min(elapsed, maxEnd));
      }, 150);

      stopTimeoutRef.current = window.setTimeout(() => {
        stopPlayback();
      }, Math.ceil((maxEnd + 0.6) * 1000));
    } catch (err) {
      setError(
        err instanceof Error
          ? `Audio-Wiedergabe fehlgeschlagen: ${err.message}`
          : 'Audio-Wiedergabe fehlgeschlagen.'
      );
    } finally {
      setAudioLoading(false);
    }
  };

  const progressPct = totalDuration > 0 ? Math.min(100, (currentTime / totalDuration) * 100) : 0;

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
              onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.1).toFixed(2)))}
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

      {/* Dedicated Audio Verification Bar */}
      {midiUrl && (
        <div className="audio-bar">
          <button
            className={`btn ${isPlaying ? 'btn-danger' : 'btn-primary'} btn-sm`}
            onClick={handleTogglePlay}
            disabled={audioLoading}
          >
            {audioLoading ? (
              <Loader2 size={15} className="spin" />
            ) : isPlaying ? (
              <Square size={15} />
            ) : (
              <Play size={15} />
            )}
            {isPlaying ? 'Stopp' : 'Audio abspielen'}
          </button>

          <div className="audio-progress-wrap">
            <div className="audio-progress-track">
              <div className="audio-progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
            <span className="tiny muted audio-time">
              {formatTime(currentTime)} / {totalDuration > 0 ? formatTime(totalDuration) : '--:--'}
            </span>
          </div>

          <div className="row gap-2 wrap">
            <label className="audio-control" title="Wiedergabetempo in BPM einstellen">
              <Gauge size={14} className="muted" />
              <span className="tiny muted audio-bpm-label">{bpm} BPM</span>
              <input
                type="range"
                min={40}
                max={220}
                step={5}
                value={bpm}
                disabled={isPlaying}
                onChange={(e) => setBpm(parseInt(e.target.value, 10))}
              />
            </label>

            <select
              className="audio-select"
              value={soundPreset}
              disabled={isPlaying}
              onChange={(e) => setSoundPreset(e.target.value as SoundPreset)}
              title="Instrumentenklang wählen"
            >
              <option value="piano">Klavier</option>
              <option value="epiano">E-Piano</option>
              <option value="organ">Orgel</option>
            </select>
          </div>
        </div>
      )}

      <div className="score-canvas-wrap">
        {loading && (
          <div className="score-overlay">
            <Loader2 size={28} className="spin" />
            <span>Notenblatt wird gerendert…</span>
          </div>
        )}
        {error && <div className="alert-error">{error}</div>}
        <div ref={containerRef} className="osmd-container" />
      </div>
    </div>
  );
};
