import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface ProcreateColorWheelProps {
  value: string;
  onChange: (hex: string) => void;
  size?: number;
  presets?: string[];
  label?: string;
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) {
    r1 = c;
    g1 = x;
  } else if (h < 120) {
    r1 = x;
    g1 = c;
  } else if (h < 180) {
    g1 = c;
    b1 = x;
  } else if (h < 240) {
    g1 = x;
    b1 = c;
  } else if (h < 300) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0'))
      .join('')
  );
}

function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16) / 255 || 0;
  const g = parseInt(full.slice(2, 4), 16) / 255 || 0;
  const b = parseInt(full.slice(4, 6), 16) / 255 || 0;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === r) h = 60 * (((g - b) / d + 6) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  const s = max <= 1e-6 ? 0 : d / max;
  return { h, s, v: max };
}

const DEFAULT_PRESETS = [
  '#10b981',
  '#38bdf8',
  '#2563eb',
  '#8b5cf6',
  '#ec4899',
  '#f59e0b',
  '#ef4444',
  '#1e293b',
];

export const ProcreateColorWheel: React.FC<ProcreateColorWheelProps> = ({
  value,
  onChange,
  size = 152,
  presets = DEFAULT_PRESETS,
  label,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragModeRef = useRef<'hue' | 'sv' | null>(null);
  const [hsv, setHsv] = useState<{ h: number; s: number; v: number }>(() => hexToHsv(value));

  // Keep HSV in sync with external theme preset changes without losing hue on achromatic colors
  useEffect(() => {
    const parsed = hexToHsv(value);
    setHsv((prev) => ({
      h: parsed.s > 0.03 ? parsed.h : prev.h,
      s: parsed.s,
      v: parsed.v,
    }));
  }, [value]);

  const outerR = size * 0.47;
  const innerR = size * 0.345;
  const boxHalf = Math.floor(innerR / Math.SQRT2) - 4;
  const cx = size / 2;
  const cy = size / 2;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, size, size);

    // 1. Hue Ring (smooth 2-degree segments)
    for (let deg = 0; deg < 360; deg += 2) {
      const a0 = ((deg - 1) * Math.PI) / 180;
      const a1 = ((deg + 2) * Math.PI) / 180;
      ctx.beginPath();
      ctx.arc(cx, cy, outerR, a0, a1);
      ctx.arc(cx, cy, innerR, a1, a0, true);
      ctx.closePath();
      ctx.fillStyle = `hsl(${deg}, 100%, 50%)`;
      ctx.fill();
    }

    // Subtle crisp inner & outer borders on the ring
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(0,0,0,0.2)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // 2. Inner Saturation/Value Square
    const x0 = cx - boxHalf;
    const y0 = cy - boxHalf;
    const boxSize = boxHalf * 2;
    const [hr, hg, hb] = hsvToRgb(hsv.h, 1, 1);

    ctx.fillStyle = `rgb(${hr}, ${hg}, ${hb})`;
    ctx.fillRect(x0, y0, boxSize, boxSize);

    const whiteGrad = ctx.createLinearGradient(x0, y0, x0 + boxSize, y0);
    whiteGrad.addColorStop(0, 'rgba(255,255,255,1)');
    whiteGrad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = whiteGrad;
    ctx.fillRect(x0, y0, boxSize, boxSize);

    const blackGrad = ctx.createLinearGradient(x0, y0, x0, y0 + boxSize);
    blackGrad.addColorStop(0, 'rgba(0,0,0,0)');
    blackGrad.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.fillStyle = blackGrad;
    ctx.fillRect(x0, y0, boxSize, boxSize);

    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x0, y0, boxSize, boxSize);

    // 3. Hue reticle
    const hueRad = (hsv.h * Math.PI) / 180;
    const ringMid = (outerR + innerR) / 2;
    const hx = cx + Math.cos(hueRad) * ringMid;
    const hy = cy + Math.sin(hueRad) * ringMid;
    ctx.beginPath();
    ctx.arc(hx, hy, (outerR - innerR) * 0.42, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(hx, hy, (outerR - innerR) * 0.42 + 1, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // 4. SV reticle
    const sx = x0 + hsv.s * boxSize;
    const sy = y0 + (1 - hsv.v) * boxSize;
    ctx.beginPath();
    ctx.arc(sx, sy, 5.5, 0, Math.PI * 2);
    ctx.strokeStyle = hsv.v > 0.55 && hsv.s < 0.45 ? '#0f172a' : '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.restore();
  }, [hsv, size, outerR, innerR, boxHalf, cx, cy]);

  const emitHsv = (next: { h: number; s: number; v: number }) => {
    setHsv(next);
    const [r, g, b] = hsvToRgb(next.h, next.s, next.v);
    onChange(rgbToHex(r, g, b));
  };

  const handlePointer = (clientX: number, clientY: number, isStart: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = ((clientX - rect.left) / rect.width) * size;
    const py = ((clientY - rect.top) / rect.height) * size;
    const dx = px - cx;
    const dy = py - cy;
    const dist = Math.hypot(dx, dy);

    if (isStart) {
      if (dist >= innerR - 4 && dist <= outerR + 6) {
        dragModeRef.current = 'hue';
      } else {
        dragModeRef.current = 'sv';
      }
    }

    if (dragModeRef.current === 'hue') {
      const angle = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
      emitHsv({ h: angle, s: hsv.s, v: hsv.v });
    } else if (dragModeRef.current === 'sv') {
      const x0 = cx - boxHalf;
      const y0 = cy - boxHalf;
      const boxSize = Math.max(1, boxHalf * 2);
      const s = Math.max(0, Math.min(1, (px - x0) / boxSize));
      const v = Math.max(0, Math.min(1, 1 - (py - y0) / boxSize));
      emitHsv({ h: hsv.h, s, v });
    }
  };

  return (
    <div className="procreate-wheel-wrap">
      {label && (
        <div className="procreate-wheel-header">
          <span className="procreate-wheel-label">{label}</span>
          <span className="procreate-wheel-hex">
            <i className="procreate-hex-swatch" style={{ background: value }} />
            {value.toUpperCase()}
          </span>
        </div>
      )}
      <canvas
        ref={canvasRef}
        className="procreate-wheel-canvas"
        style={{ width: size, height: size, touchAction: 'none' }}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          handlePointer(e.clientX, e.clientY, true);
        }}
        onPointerMove={(e) => {
          if (!dragModeRef.current) return;
          e.preventDefault();
          handlePointer(e.clientX, e.clientY, false);
        }}
        onPointerUp={() => {
          dragModeRef.current = null;
        }}
        onPointerCancel={() => {
          dragModeRef.current = null;
        }}
      />
      {presets.length > 0 && (
        <div className="procreate-swatch-row">
          {presets.map((hex) => (
            <button
              key={hex}
              type="button"
              className={`procreate-swatch-btn ${
                value.toLowerCase() === hex.toLowerCase() ? 'active' : ''
              }`}
              style={{ background: hex }}
              onClick={() => onChange(hex)}
              title={hex}
            />
          ))}
        </div>
      )}
    </div>
  );
};

interface ColorDotPickerButtonProps {
  value: string;
  onChange: (hex: string) => void;
  presets?: string[];
  label?: string;
  wheelSize?: number;
  title?: string;
  extraRight?: React.ReactNode;
}

/**
 * Compact circular color dot trigger.
 * Only renders the current active color dot inline; clicking opens ProcreateColorWheel
 * inside a `document.body` Portal (with presets underneath) so transformed/clipped floating panels
 * never hide or trap the wheel overlay.
 */
export const ColorDotPickerButton: React.FC<ColorDotPickerButtonProps> = ({
  value,
  onChange,
  presets = [],
  label,
  wheelSize = 162,
  title = 'Farbrad öffnen',
  extraRight,
}) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 16, top: 80 });
  const btnRef = useRef<HTMLButtonElement | null>(null);

  const openOverlay = () => {
    if (btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const cardW = wheelSize + 48;
      const cardH = wheelSize + 132;
      const left = Math.max(10, Math.min(window.innerWidth - cardW - 10, rect.left - cardW / 2 + 12));
      const preferAbove = rect.bottom + cardH > window.innerHeight - 16;
      const top = preferAbove
        ? Math.max(12, rect.top - cardH - 8)
        : Math.min(window.innerHeight - cardH - 12, rect.bottom + 8);
      setPos({ left, top });
    }
    setOpen((v) => !v);
  };

  return (
    <div className="color-dot-inline-row">
      {label && <span className="tiny muted">{label}</span>}
      <button
        ref={btnRef}
        type="button"
        className={`color-wheel-dot-btn ${open ? 'open' : ''}`}
        style={{ backgroundColor: value }}
        onClick={(e) => {
          e.stopPropagation();
          openOverlay();
        }}
        title={title}
        aria-label={title}
      >
        <span className="color-dot-ring" />
      </button>
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <>
            <div
              className="color-wheel-popover-backdrop"
              onClick={() => setOpen(false)}
            />
            <div
              className="color-wheel-popover-card"
              style={{ left: pos.left, top: pos.top }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="row between" style={{ width: '100%', marginBottom: '0.28rem', gap: '0.5rem' }}>
                <span className="tiny" style={{ fontWeight: 700 }}>
                  {label ? label.replace(/:$/, '') : 'Farbe wählen'}
                </span>
                <div className="row gap-1">
                  {extraRight}
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={() => setOpen(false)}
                    title="Schließen"
                  >
                    ✕
                  </button>
                </div>
              </div>
              <ProcreateColorWheel
                value={value}
                onChange={onChange}
                size={wheelSize}
                presets={presets}
              />
            </div>
          </>,
          document.body
        )}
    </div>
  );
};
