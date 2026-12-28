import React, { useMemo, useState } from 'react';
import { X, ZoomIn, ZoomOut } from 'lucide-react';

export interface PlaybackKeyHighlight {
  midi: number;
  color: string;
}

interface KeyboardRollProps {
  playbackNotes: PlaybackKeyHighlight[];
  midiInNotes: number[];
  onKeyPress?: (midi: number) => void;
  onClose: () => void;
  stepInputAvailable?: boolean;
  stepInputActive?: boolean;
  onToggleStepInput?: () => void;
}

const BLACK_SEMITONES = new Set([1, 3, 6, 8, 10]);

export const KeyboardRoll: React.FC<KeyboardRollProps> = ({
  playbackNotes,
  midiInNotes,
  onKeyPress,
  onClose,
  stepInputAvailable = false,
  stepInputActive = false,
  onToggleStepInput,
}) => {
  const [keyScale, setKeyScale] = useState(1.25);

  const keys = useMemo(() => {
    const whites: Array<{ midi: number; label: string }> = [];
    const blacks: Array<{ midi: number; whiteIdx: number }> = [];
    for (let midi = 36; midi <= 96; midi++) {
      const semi = midi % 12;
      const oct = Math.floor(midi / 12) - 1;
      if (BLACK_SEMITONES.has(semi)) {
        blacks.push({ midi, whiteIdx: whites.length - 1 });
      } else {
        whites.push({
          midi,
          label: semi === 0 ? `C${oct}` : '',
        });
      }
    }
    return { whites, blacks };
  }, []);

  const playbackMap = useMemo(() => {
    const map = new Map<number, string>();
    for (const n of playbackNotes) {
      if (!map.has(n.midi)) map.set(n.midi, n.color);
    }
    return map;
  }, [playbackNotes]);

  const midiInSet = useMemo(() => new Set(midiInNotes), [midiInNotes]);

  const whiteW = Math.round(22 * keyScale);
  const blackW = Math.round(whiteW * 0.62);
  const totalWidth = keys.whites.length * whiteW;

  const getKeyHighlight = (midi: number): { color?: string; className: string } => {
    const isIn = midiInSet.has(midi);
    const pbColor = playbackMap.get(midi);
    if (isIn) {
      if (playbackMap.size > 0) {
        return { className: pbColor ? 'is-match' : 'is-mismatch' };
      }
      return { className: 'is-midi-in' };
    }
    if (pbColor) {
      return { color: pbColor, className: 'is-playback' };
    }
    return { className: '' };
  };

  return (
    <div className="keyboard-roll-dock" aria-label="Interaktive Klaviatur">
      <div className="kb-header">
        <div className="row gap-2 wrap">
          <strong className="tiny">Klaviatur (C2–C7)</strong>
          <span className="tiny muted">● Playback</span>
          <span className="tiny" style={{ color: '#34d399' }}>
            ● Treffer
          </span>
          <span className="tiny" style={{ color: '#f87171' }}>
            ● Abweichung
          </span>
        </div>
        <div className="row gap-1">
          {stepInputAvailable && onToggleStepInput && (
            <button
              type="button"
              className={`sec-pill-btn${stepInputActive ? ' is-accent' : ''}`}
              onClick={onToggleStepInput}
              title="Taste drücken, um Note direkt in den aktiven Takt einzufügen"
            >
              {stepInputActive ? 'Step-Input: Ein' : 'Step-Input'}
            </button>
          )}
          <button
            type="button"
            className="btn-icon"
            onClick={() => setKeyScale((s) => Math.max(0.85, Math.round((s - 0.2) * 100) / 100))}
            title="Tasten schmaler"
          >
            <ZoomOut size={13} />
          </button>
          <input
            type="range"
            min={0.85}
            max={2.2}
            step={0.05}
            value={keyScale}
            onChange={(e) => setKeyScale(parseFloat(e.target.value))}
            style={{ width: 68, accentColor: 'var(--sky)' }}
            aria-label="Klaviatur-Zoom"
          />
          <button
            type="button"
            className="btn-icon"
            onClick={() => setKeyScale((s) => Math.min(2.2, Math.round((s + 0.2) * 100) / 100))}
            title="Tasten breiter"
          >
            <ZoomIn size={13} />
          </button>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            title="Klaviatur ausblenden"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="kb-scroll">
        <div className="kb-keys" style={{ width: totalWidth }}>
          {keys.whites.map((w, idx) => {
            const hl = getKeyHighlight(w.midi);
            return (
              <button
                key={w.midi}
                type="button"
                className={`kb-white ${hl.className}`}
                style={{
                  left: idx * whiteW,
                  width: whiteW,
                  ...(hl.color ? { backgroundColor: hl.color } : {}),
                }}
                onPointerDown={() => onKeyPress?.(w.midi)}
                title={`MIDI ${w.midi}`}
              >
                {w.label && <span className="kb-c-label">{w.label}</span>}
              </button>
            );
          })}
          {keys.blacks.map((b) => {
            const hl = getKeyHighlight(b.midi);
            return (
              <button
                key={b.midi}
                type="button"
                className={`kb-black ${hl.className}`}
                style={{
                  left: (b.whiteIdx + 1) * whiteW - Math.round(blackW / 2),
                  width: blackW,
                  ...(hl.color ? { backgroundColor: hl.color } : {}),
                }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onKeyPress?.(b.midi);
                }}
                title={`MIDI ${b.midi}`}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
};
