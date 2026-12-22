import React, { useEffect, useRef, useState } from 'react';
import { Compass, Crop, RotateCcw, RotateCw, Scan, SlidersHorizontal, Sparkles } from 'lucide-react';
import {
  DEFAULT_ENHANCE,
  DEFAULT_QUAD_CORNERS,
  DEFAULT_RECT_CROP,
  detectSheetBoundsRect,
  detectSheetQuadFromBitmap,
  drawRotatedBitmap,
  enhanceCanvasInPlace,
  estimateDeskewAngle,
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
  const [autoDetectStatus, setAutoDetectStatus] = useState<string | null>(null);
  const [showEnhance, setShowEnhance] = useState(
    () =>
      state.enhance.shadowRemoval > 0 ||
      state.enhance.contrast !== 0 ||
      (state.enhance.sharpen ?? 0) > 0 ||
      !!state.enhance.dewarp ||
      Math.abs(state.enhance.fineAngle ?? 0) > 0.05 ||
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

  // Re-render live preview canvas whenever source, rotation, deskew, or enhancement changes
  useEffect(() => {
    const bmp = decodedBitmapRef.current;
    const canvas = previewCanvasRef.current;
    if (!bmp || !canvas) return;

    const timer = window.setTimeout(() => {
      const rot = state.enhance.rotateDeg ?? 0;
      const fine = state.enhance.fineAngle ?? 0;
      const swap = rot === 90 || rot === 270;
      const maxDim = 900;
      const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
      const baseW = Math.max(32, Math.round(bmp.width * scale));
      const baseH = Math.max(32, Math.round(bmp.height * scale));
      canvas.width = swap ? baseH : baseW;
      canvas.height = swap ? baseW : baseH;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      drawRotatedBitmap(ctx, bmp, canvas.width, canvas.height, baseW, baseH, rot, fine);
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
      setAutoDetectStatus(null);
      const nextQuad = [...state.quad] as [Point2D, Point2D, Point2D, Point2D];
      nextQuad[target.idx] = pt;
      onChange({ ...state, quad: nextQuad });
      return;
    }

    setAutoDetectStatus(null);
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

  const handleAutoDeskew = () => {
    const bmp = decodedBitmapRef.current;
    if (!bmp) return;
    const angle = estimateDeskewAngle(bmp, state.enhance.rotateDeg ?? 0);
    setEnhance({ fineAngle: angle });
    setShowEnhance(true);
  };

  const handleAutoBounds = () => {
    const bmp = decodedBitmapRef.current;
    if (!bmp) return;
    const rot = state.enhance.rotateDeg ?? 0;
    const quadRes = detectSheetQuadFromBitmap(bmp, rot);
    if (quadRes.found) {
      onChange({
        ...state,
        cropMode: 'quad',
        quad: quadRes.quad,
        rect: quadRes.rect,
      });
      setAutoDetectStatus('4 Ecken erkannt · Perspektive aktiv');
      return;
    }
    const detected = detectSheetBoundsRect(bmp, rot);
    const rectQuad: [Point2D, Point2D, Point2D, Point2D] = [
      { x: detected.x, y: detected.y },
      { x: detected.x + detected.w, y: detected.y },
      { x: detected.x + detected.w, y: detected.y + detected.h },
      { x: detected.x, y: detected.y + detected.h },
    ];
    onChange({
      ...state,
      cropMode: 'rect',
      rect: detected,
      quad: rectQuad,
    });
    setAutoDetectStatus('Rechteck-Rand erkannt');
  };

  const quadPointsStr = state.quad.map((c) => `${c.x * 100},${c.y * 100}`).join(' ');
  const rx = state.rect.x * 100;
  const ry = state.rect.y * 100;
  const rw = state.rect.w * 100;
  const rh = state.rect.h * 100;
  const fineAngle = state.enhance.fineAngle ?? 0;
  const sharpenVal = state.enhance.sharpen ?? 0;
  const hasEnhance =
    state.enhance.shadowRemoval > 0 ||
    state.enhance.contrast !== 0 ||
    sharpenVal > 0 ||
    !!state.enhance.dewarp ||
    Math.abs(fineAngle) > 0.05 ||
    state.enhance.grayscale;

  return (
    <div className="crop-enhance-wrap">
      {/* Padded room around canvas so corner handles never clip against viewport edges */}
      <div className="crop-stage-room">
        <div className="crop-stage">
          <canvas ref={previewCanvasRef} className="crop-preview-canvas" />

          {/* Subtle horizontal leveling reference lines while straightening */}
          {(Math.abs(fineAngle) > 0.05 || showEnhance) && state.cropMode === 'none' && (
            <div className="deskew-guide-lines" aria-hidden="true">
              <span style={{ top: '25%' }} />
              <span style={{ top: '50%' }} />
              <span style={{ top: '75%' }} />
            </div>
          )}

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

      {/* Compact Crop, Deskew & Scanner Enhancement Toolbar */}
      <div className="enhance-panel">
        <div className="row between wrap gap-1">
          <div className="row gap-1 wrap">
            <div className="segmented" title="Zuschnitt- & Perspektiv-Modus wählen">
              <button
                type="button"
                className={state.cropMode === 'none' ? 'active' : ''}
                onClick={() => {
                  setAutoDetectStatus(null);
                  onChange({ ...state, cropMode: 'none' });
                }}
                disabled={disabled}
              >
                Ohne
              </button>
              <button
                type="button"
                className={state.cropMode === 'rect' ? 'active' : ''}
                onClick={() => {
                  setAutoDetectStatus(null);
                  onChange({ ...state, cropMode: 'rect' });
                }}
                disabled={disabled}
              >
                <Crop size={12} /> Rechteck
              </button>
              <button
                type="button"
                className={state.cropMode === 'quad' ? 'active' : ''}
                onClick={() => {
                  setAutoDetectStatus(null);
                  onChange({ ...state, cropMode: 'quad' });
                }}
                disabled={disabled}
              >
                Perspektive
              </button>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={disabled}
              onClick={handleAutoBounds}
              title="Blattecken automatisch erkennen & Perspektive ausgleichen"
            >
              <Scan size={12} /> Auto-Ecken
            </button>
            {autoDetectStatus && (
              <span className="crop-auto-status" role="status">
                {autoDetectStatus}
              </span>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={disabled}
              onClick={() => {
                const cur = state.enhance.rotateDeg ?? 0;
                const next = ((cur + 90) % 360) as 0 | 90 | 180 | 270;
                setEnhance({ rotateDeg: next });
              }}
              title="Bild um 90° im Uhrzeigersinn drehen"
            >
              <RotateCw size={13} />
              {(state.enhance.rotateDeg ?? 0) > 0 && (
                <span className="tiny">{state.enhance.rotateDeg}°</span>
              )}
            </button>
            <button
              type="button"
              className={`btn btn-xs ${Math.abs(fineAngle) > 0.05 ? 'btn-primary' : 'btn-secondary'}`}
              disabled={disabled}
              onClick={handleAutoDeskew}
              title="Notenlinien automatisch exakt begradigen"
            >
              <Compass size={12} /> Begradigen
            </button>
            <button
              type="button"
              className={`btn btn-xs ${state.enhance.dewarp ? 'btn-primary' : 'btn-secondary'}`}
              disabled={disabled}
              onClick={() => setEnhance({ dewarp: !state.enhance.dewarp })}
              title="Gekrümmte Buchseiten & gebogene Notenzeilen anhand der Notenlinien entzerren"
            >
              Wölbung
            </button>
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
                title="Rahmen zurücksetzen"
              >
                <RotateCcw size={14} />
              </button>
            )}
          </div>

          <div className="row gap-1 wrap">
            <button
              type="button"
              className={`ab-btn ${!hasEnhance ? 'set' : ''}`}
              disabled={disabled}
              onClick={() =>
                onChange({
                  ...state,
                  enhance: {
                    ...DEFAULT_ENHANCE,
                    rotateDeg: state.enhance.rotateDeg ?? 0,
                  },
                })
              }
            >
              Original
            </button>
            <button
              type="button"
              className={`ab-btn ${
                state.enhance.shadowRemoval === 45 &&
                state.enhance.contrast === 15 &&
                sharpenVal === 20 &&
                !state.enhance.grayscale
                  ? 'set'
                  : ''
              }`}
              disabled={disabled}
              onClick={() =>
                setEnhance({
                  shadowRemoval: 45,
                  contrast: 15,
                  sharpen: 20,
                  grayscale: false,
                })
              }
            >
              Sanft
            </button>
            <button
              type="button"
              className={`ab-btn ${
                state.enhance.shadowRemoval === 75 &&
                state.enhance.contrast === 35 &&
                sharpenVal === 45 &&
                state.enhance.grayscale
                  ? 'set'
                  : ''
              }`}
              disabled={disabled}
              onClick={() =>
                setEnhance({
                  shadowRemoval: 75,
                  contrast: 35,
                  sharpen: 45,
                  grayscale: true,
                })
              }
            >
              <Sparkles size={11} /> Noten-Scan
            </button>
            <button
              type="button"
              className={`btn btn-xs ${showEnhance || hasEnhance ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setShowEnhance((v) => !v)}
              disabled={disabled}
              title="Begradigungs-, Schatten-, Kontrast- & Schärferegler ein-/ausblenden"
            >
              <SlidersHorizontal size={13} />
              <span>Regler</span>
            </button>
          </div>
        </div>

        {showEnhance && (
          <div className="enhance-sliders">
            <div className="enhance-slider-row">
              <label className="tiny muted">
                Begradigen ({fineAngle > 0 ? `+${fineAngle.toFixed(1)}` : fineAngle.toFixed(1)}°)
              </label>
              <input
                type="range"
                min={-10}
                max={10}
                step={0.2}
                value={fineAngle}
                disabled={disabled}
                onChange={(e) => setEnhance({ fineAngle: parseFloat(e.target.value) })}
              />
              {Math.abs(fineAngle) >= 0.1 && (
                <button
                  type="button"
                  className="ab-btn"
                  onClick={() => setEnhance({ fineAngle: 0 })}
                >
                  0°
                </button>
              )}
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
              <button
                type="button"
                className={`ab-btn ${state.enhance.grayscale ? 'set' : ''}`}
                onClick={() => setEnhance({ grayscale: !state.enhance.grayscale })}
                title="Schwarz-Weiß Modus"
              >
                S/W
              </button>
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

            <div className="enhance-slider-row">
              <label className="tiny muted">Schärfe ({sharpenVal}%)</label>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={sharpenVal}
                disabled={disabled}
                onChange={(e) => setEnhance({ sharpen: parseInt(e.target.value, 10) })}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
