import React, { useEffect, useRef, useState } from 'react';
import { Crop, RotateCcw, SlidersHorizontal, Sparkles } from 'lucide-react';
import {
  DEFAULT_ENHANCE,
  DEFAULT_QUAD_CORNERS,
  DEFAULT_RECT_CROP,
  enhanceCanvasInPlace,
  type CropMode,
  type ImageEnhanceSettings,
  type RectCrop,
} from '../utils/imageEnhance';
import type { Point2D } from '../utils/perspectiveWarp';

export interface ImageCropEnhanceState {
  cropMode: CropMode;
  rect: RectCrop;
  quad: [Point2D, Point2D, Point2D, Point2D];
  enhance: ImageEnhanceSettings;
}

interface ImageCropEnhanceEditorProps {
  sourceBlob: Blob;
  state: ImageCropEnhanceState;
  onChange: (next: ImageCropEnhanceState) => void;
  disabled?: boolean;
}

type DragTarget =
  | { kind: 'quad'; idx: number }
  | { kind: 'rect-corner'; corner: 'tl' | 'tr' | 'br' | 'bl' }
  | { kind: 'rect-move'; startX: number; startY: number; origRect: RectCrop };

export const ImageCropEnhanceEditor: React.FC<ImageCropEnhanceEditorProps> = ({
  sourceBlob,
  state,
  onChange,
  disabled = false,
}) => {
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const decodedBitmapRef = useRef<ImageBitmap | null>(null);
  const dragRef = useRef<DragTarget | null>(null);

  const [bitmapReadyToken, setBitmapReadyToken] = useState(0);
  const [activeHandleLabel, setActiveHandleLabel] = useState<string | null>(null);
  const [showEnhance, setShowEnhance] = useState(
    () =>
      state.enhance.shadowRemoval > 0 ||
      state.enhance.contrast !== 0 ||
      state.enhance.grayscale
  );

  // Decode sourceBlob once into a cached ImageBitmap for fast real-time preview renders
  useEffect(() => {
    let cancelled = false;
    void createImageBitmap(sourceBlob).then((bmp) => {
      if (cancelled) {
        bmp.close();
        return;
      }
      decodedBitmapRef.current?.close();
      decodedBitmapRef.current = bmp;
      setBitmapReadyToken((n) => n + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [sourceBlob]);

  useEffect(() => {
    return () => {
      decodedBitmapRef.current?.close();
      decodedBitmapRef.current = null;
    };
  }, []);

  // Re-render live preview canvas whenever source or enhancement settings change (briefly debounced)
  useEffect(() => {
    const bmp = decodedBitmapRef.current;
    const canvas = previewCanvasRef.current;
    if (!bmp || !canvas) return;

    const timer = window.setTimeout(() => {
      const maxDim = 900;
      const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
      const pw = Math.max(32, Math.round(bmp.width * scale));
      const ph = Math.max(32, Math.round(bmp.height * scale));
      canvas.width = pw;
      canvas.height = ph;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(bmp, 0, 0, pw, ph);
      enhanceCanvasInPlace(canvas, state.enhance);
    }, 35);

    return () => window.clearTimeout(timer);
  }, [bitmapReadyToken, state.enhance]);

  const toNorm = (clientX: number, clientY: number): Point2D | null => {
    const el = overlayRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = dragRef.current;
    if (!target || disabled) return;
    const pt = toNorm(e.clientX, e.clientY);
    if (!pt) return;
    e.preventDefault();

    if (target.kind === 'quad') {
      const nextQuad = [...state.quad] as [Point2D, Point2D, Point2D, Point2D];
      nextQuad[target.idx] = pt;
      onChange({ ...state, quad: nextQuad });
      return;
    }

    const minSize = 0.08;
    if (target.kind === 'rect-corner') {
      const r = state.rect;
      let left = r.x;
      let top = r.y;
      let right = r.x + r.w;
      let bottom = r.y + r.h;

      if (target.corner === 'tl') {
        left = Math.min(pt.x, right - minSize);
        top = Math.min(pt.y, bottom - minSize);
      } else if (target.corner === 'tr') {
        right = Math.max(pt.x, left + minSize);
        top = Math.min(pt.y, bottom - minSize);
      } else if (target.corner === 'br') {
        right = Math.max(pt.x, left + minSize);
        bottom = Math.max(pt.y, top + minSize);
      } else if (target.corner === 'bl') {
        left = Math.min(pt.x, right - minSize);
        bottom = Math.max(pt.y, top + minSize);
      }

      onChange({
        ...state,
        rect: {
          x: Math.max(0, left),
          y: Math.max(0, top),
          w: Math.min(1, right) - Math.max(0, left),
          h: Math.min(1, bottom) - Math.max(0, top),
        },
      });
      return;
    }

    if (target.kind === 'rect-move') {
      const dx = pt.x - target.startX;
      const dy = pt.y - target.startY;
      const nx = Math.max(0, Math.min(1 - target.origRect.w, target.origRect.x + dx));
      const ny = Math.max(0, Math.min(1 - target.origRect.h, target.origRect.y + dy));
      onChange({
        ...state,
        rect: { ...target.origRect, x: nx, y: ny },
      });
    }
  };

  const stopDrag = () => {
    dragRef.current = null;
    setActiveHandleLabel(null);
  };

  const setEnhance = (patch: Partial<ImageEnhanceSettings>) => {
    onChange({ ...state, enhance: { ...state.enhance, ...patch } });
  };

  const quadPointsStr = state.quad.map((c) => `${c.x * 100},${c.y * 100}`).join(' ');
  const rx = state.rect.x * 100;
  const ry = state.rect.y * 100;
  const rw = state.rect.w * 100;
  const rh = state.rect.h * 100;
  const hasEnhance =
    state.enhance.shadowRemoval > 0 || state.enhance.contrast !== 0 || state.enhance.grayscale;

  return (
    <div className="crop-enhance-wrap">
      {/* Padded room around canvas so corner handles never clip against viewport edges */}
      <div className="crop-stage-room">
        <div className="crop-stage">
          <canvas ref={previewCanvasRef} className="crop-preview-canvas" />

          {state.cropMode !== 'none' && (
            <div
              ref={overlayRef}
              className="crop-overlay"
              onPointerMove={handlePointerMove}
              onPointerUp={stopDrag}
              onPointerCancel={stopDrag}
            >
              {state.cropMode === 'rect' ? (
                <>
                  <svg className="crop-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
                    {/* Dim surrounding area outside rectangle */}
                    <rect x="0" y="0" width="100" height={ry} fill="rgba(2, 6, 23, 0.55)" />
                    <rect
                      x="0"
                      y={ry + rh}
                      width="100"
                      height={Math.max(0, 100 - (ry + rh))}
                      fill="rgba(2, 6, 23, 0.55)"
                    />
                    <rect x="0" y={ry} width={rx} height={rh} fill="rgba(2, 6, 23, 0.55)" />
                    <rect
                      x={rx + rw}
                      y={ry}
                      width={Math.max(0, 100 - (rx + rw))}
                      height={rh}
                      fill="rgba(2, 6, 23, 0.55)"
                    />
                    <rect
                      x={rx}
                      y={ry}
                      width={rw}
                      height={rh}
                      fill="transparent"
                      stroke="#38bdf8"
                      strokeWidth="1.6"
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                  {/* Drag inside rectangle to move box */}
                  <div
                    className="crop-rect-move-area"
                    style={{ left: `${rx}%`, top: `${ry}%`, width: `${rw}%`, height: `${rh}%` }}
                    onPointerDown={(e) => {
                      if (disabled) return;
                      const pt = toNorm(e.clientX, e.clientY);
                      if (!pt) return;
                      e.preventDefault();
                      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                      dragRef.current = {
                        kind: 'rect-move',
                        startX: pt.x,
                        startY: pt.y,
                        origRect: state.rect,
                      };
                      setActiveHandleLabel('move');
                    }}
                  />
                  {(
                    [
                      { key: 'tl', x: rx, y: ry },
                      { key: 'tr', x: rx + rw, y: ry },
                      { key: 'br', x: rx + rw, y: ry + rh },
                      { key: 'bl', x: rx, y: ry + rh },
                    ] as const
                  ).map((h) => (
                    <div
                      key={h.key}
                      className={`crop-handle ${activeHandleLabel === h.key ? 'dragging' : ''}`}
                      style={{ left: `${h.x}%`, top: `${h.y}%` }}
                      onPointerDown={(e) => {
                        if (disabled) return;
                        e.preventDefault();
                        e.stopPropagation();
                        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                        dragRef.current = { kind: 'rect-corner', corner: h.key };
                        setActiveHandleLabel(h.key);
                      }}
                    >
                      <span className="crop-rect-dot" />
                    </div>
                  ))}
                </>
              ) : (
                <>
                  <svg className="crop-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
                    <polygon
                      points={quadPointsStr}
                      fill="rgba(56, 189, 248, 0.14)"
                      stroke="#38bdf8"
                      strokeWidth="1.8"
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                  {state.quad.map((pt, idx) => (
                    <div
                      key={idx}
                      className={`crop-handle ${activeHandleLabel === `q${idx}` ? 'dragging' : ''}`}
                      style={{ left: `${pt.x * 100}%`, top: `${pt.y * 100}%` }}
                      onPointerDown={(e) => {
                        if (disabled) return;
                        e.preventDefault();
                        e.stopPropagation();
                        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                        dragRef.current = { kind: 'quad', idx };
                        setActiveHandleLabel(`q${idx}`);
                      }}
                    >
                      <span>{idx + 1}</span>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Compact Crop & Shadow/Contrast Toolbar */}
      <div className="enhance-panel">
        <div className="row between wrap gap-1">
          <div className="row gap-1">
            <div className="segmented" title="Zuschnitt-Modus wählen">
              <button
                type="button"
                className={state.cropMode === 'none' ? 'active' : ''}
                onClick={() => onChange({ ...state, cropMode: 'none' })}
                disabled={disabled}
              >
                Ohne
              </button>
              <button
                type="button"
                className={state.cropMode === 'rect' ? 'active' : ''}
                onClick={() => onChange({ ...state, cropMode: 'rect' })}
                disabled={disabled}
              >
                <Crop size={12} /> Rechteck
              </button>
              <button
                type="button"
                className={state.cropMode === 'quad' ? 'active' : ''}
                onClick={() => onChange({ ...state, cropMode: 'quad' })}
                disabled={disabled}
              >
                4-Punkt
              </button>
            </div>
            {state.cropMode !== 'none' && (
              <button
                type="button"
                className="btn-icon"
                disabled={disabled}
                onClick={() =>
                  onChange({
                    ...state,
                    rect: DEFAULT_RECT_CROP,
                    quad: DEFAULT_QUAD_CORNERS,
                  })
                }
                title="Zuschnitt zurücksetzen"
              >
                <RotateCcw size={14} />
              </button>
            )}
          </div>

          <button
            type="button"
            className={`btn btn-xs ${showEnhance || hasEnhance ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setShowEnhance((v) => !v)}
            disabled={disabled}
            title="Schatten entfernen & Kontrast anpassen"
          >
            <SlidersHorizontal size={13} />
            <span>Schatten &amp; Kontrast</span>
            {hasEnhance && (
              <span className="tiny">
                ({state.enhance.shadowRemoval}%/{state.enhance.contrast >= 0 ? '+' : ''}
                {state.enhance.contrast})
              </span>
            )}
          </button>
        </div>

        {showEnhance && (
          <div className="enhance-sliders">
            <div className="row between wrap gap-1">
              <div className="row gap-1 wrap">
                <button
                  type="button"
                  className="ab-btn"
                  onClick={() => onChange({ ...state, enhance: DEFAULT_ENHANCE })}
                >
                  Original
                </button>
                <button
                  type="button"
                  className="ab-btn"
                  onClick={() =>
                    onChange({
                      ...state,
                      enhance: { shadowRemoval: 45, contrast: 15, grayscale: false },
                    })
                  }
                >
                  Sanft
                </button>
                <button
                  type="button"
                  className="ab-btn set"
                  onClick={() =>
                    onChange({
                      ...state,
                      enhance: { shadowRemoval: 75, contrast: 35, grayscale: true },
                    })
                  }
                >
                  <Sparkles size={11} /> Noten-Scan
                </button>
              </div>
              <button
                type="button"
                className={`ab-btn ${state.enhance.grayscale ? 'set' : ''}`}
                onClick={() => setEnhance({ grayscale: !state.enhance.grayscale })}
              >
                S/W {state.enhance.grayscale ? 'AN' : 'AUS'}
              </button>
            </div>

            <div className="enhance-slider-row">
              <label className="tiny muted">
                Schatten ({state.enhance.shadowRemoval}%)
              </label>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={state.enhance.shadowRemoval}
                disabled={disabled}
                onChange={(e) =>
                  setEnhance({ shadowRemoval: parseInt(e.target.value, 10) })
                }
              />
            </div>

            <div className="enhance-slider-row">
              <label className="tiny muted">
                Kontrast ({state.enhance.contrast >= 0 ? '+' : ''}
                {state.enhance.contrast}%)
              </label>
              <input
                type="range"
                min={-30}
                max={100}
                step={5}
                value={state.enhance.contrast}
                disabled={disabled}
                onChange={(e) => setEnhance({ contrast: parseInt(e.target.value, 10) })}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
