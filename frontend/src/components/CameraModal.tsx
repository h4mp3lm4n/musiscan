import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  RefreshCw,
  X,
  Check,
  Crop,
  RotateCcw,
  Zap,
  ZapOff,
  RectangleVertical,
  RectangleHorizontal,
} from 'lucide-react';
import { warpPerspectiveBlob, type Point2D } from '../utils/perspectiveWarp';

interface CameraModalProps {
  onCapture: (file: File) => Promise<void> | void;
  onClose: () => void;
  initialPagesCount?: number;
}

const DEFAULT_CORNERS: [Point2D, Point2D, Point2D, Point2D] = [
  { x: 0.08, y: 0.08 },
  { x: 0.92, y: 0.08 },
  { x: 0.92, y: 0.92 },
  { x: 0.08, y: 0.92 },
];

export const CameraModal: React.FC<CameraModalProps> = ({
  onCapture,
  onClose,
  initialPagesCount = 0,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cropImgRef = useRef<HTMLImageElement | null>(null);
  const a4FrameRef = useRef<HTMLDivElement | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [a4Orientation, setA4Orientation] = useState<'portrait' | 'landscape'>('portrait');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [torchHint, setTorchHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [croppedBlob, setCroppedBlob] = useState<Blob | null>(null);
  const [fullBlob, setFullBlob] = useState<Blob | null>(null);
  const [useFrameCrop, setUseFrameCrop] = useState(true);
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pagesAdded, setPagesAdded] = useState(initialPagesCount);

  const activeBlob = useFrameCrop && croppedBlob ? croppedBlob : fullBlob;

  // Optional 4-point perspective crop state
  const [cropEnabled, setCropEnabled] = useState(false);
  const [corners, setCorners] = useState<[Point2D, Point2D, Point2D, Point2D]>(DEFAULT_CORNERS);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);

  const stopStream = () => {
    if (streamRef.current) {
      const track = streamRef.current.getVideoTracks()[0];
      if (track) {
        try {
          // Turn off torch cleanly before stopping track
          void track.applyConstraints({
            advanced: [{ torch: false } as MediaTrackConstraintSet],
          });
        } catch {
          // ignore
        }
      }
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setTorchOn(false);
  };

  useEffect(() => {
    let active = true;
    const startCamera = async () => {
      stopStream();
      setError(null);
      setTorchHint(null);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 2560 },
            height: { ideal: 1440 },
          },
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
          setTorchSupported(!!caps.torch || facingMode === 'environment');
        } else {
          setTorchSupported(facingMode === 'environment');
        }
      } catch {
        setError(
          'Kamera konnte nicht gestartet werden. Bitte Kamerazugriff in den App-Einstellungen erlauben oder ein Foto aus der Galerie wählen.'
        );
      }
    };

    if (!activeBlob) {
      startCamera();
    }

    return () => {
      active = false;
      stopStream();
    };
  }, [facingMode, activeBlob]);

  useEffect(() => {
    if (!activeBlob) {
      setCapturedUrl(null);
      return;
    }
    const url = URL.createObjectURL(activeBlob);
    setCapturedUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [activeBlob]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
      setTorchHint(null);
    } catch {
      setTorchOn(false);
      setTorchHint('Blitz-LED wird von dieser Kamera nicht unterstützt.');
    }
  };

  const takePhoto = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    const vw = video.videoWidth || 1920;
    const vh = video.videoHeight || 1080;
    canvas.width = vw;
    canvas.height = vh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, vw, vh);

    const vRect = video.getBoundingClientRect();
    const fRect = a4FrameRef.current?.getBoundingClientRect();

    canvas.toBlob(
      (rawFullBlob) => {
        if (!rawFullBlob) return;

        const finishCapture = (nextCropped: Blob | null) => {
          setFullBlob(rawFullBlob);
          setCroppedBlob(nextCropped);
          setUseFrameCrop(true);
          setCorners(DEFAULT_CORNERS);
          setCropEnabled(false);
          stopStream();
        };

        if (fRect && vRect.width > 0 && vRect.height > 0 && fRect.width > 20 && fRect.height > 20) {
          // Exact object-fit: cover mapping from displayed video rect to native sensor pixels + 2% bleed
          const scale = Math.max(vRect.width / vw, vRect.height / vh);
          const offsetX = (vw * scale - vRect.width) / 2;
          const offsetY = (vh * scale - vRect.height) / 2;
          const rawX = (fRect.left - vRect.left + offsetX) / scale;
          const rawY = (fRect.top - vRect.top + offsetY) / scale;
          const rawW = fRect.width / scale;
          const rawH = fRect.height / scale;

          const sx = Math.max(0, Math.floor(rawX - rawW * 0.02));
          const sy = Math.max(0, Math.floor(rawY - rawH * 0.02));
          const sw = Math.min(vw - sx, Math.ceil(rawW * 1.04));
          const sh = Math.min(vh - sy, Math.ceil(rawH * 1.04));

          if (sw >= 64 && sh >= 64) {
            const cropCanvas = document.createElement('canvas');
            cropCanvas.width = sw;
            cropCanvas.height = sh;
            const cCtx = cropCanvas.getContext('2d');
            if (cCtx) {
              cCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
              cropCanvas.toBlob(
                (frameBlob) => finishCapture(frameBlob),
                'image/jpeg',
                0.94
              );
              return;
            }
          }
        }
        finishCapture(null);
      },
      'image/jpeg',
      0.94
    );
  };

  const retake = () => {
    setCroppedBlob(null);
    setFullBlob(null);
    setUseFrameCrop(true);
    setCropEnabled(false);
    setCorners(DEFAULT_CORNERS);
  };

  const updateCornerFromPointer = (idx: number, clientX: number, clientY: number) => {
    const imgEl = cropImgRef.current;
    if (!imgEl) return;
    const rect = imgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const nx = Math.max(0.01, Math.min(0.99, (clientX - rect.left) / rect.width));
    const ny = Math.max(0.01, Math.min(0.99, (clientY - rect.top) / rect.height));
    setCorners((prev) => {
      const next = [...prev] as [Point2D, Point2D, Point2D, Point2D];
      next[idx] = { x: nx, y: ny };
      return next;
    });
  };

  const confirmAndAdd = async (continueShooting: boolean) => {
    if (!activeBlob) return;
    setSaving(true);
    try {
      const finalBlob = cropEnabled
        ? await warpPerspectiveBlob(activeBlob, corners)
        : activeBlob;

      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const file = new File([finalBlob], `Kamera_Scan_${ts}.jpg`, {
        type: 'image/jpeg',
      });
      await onCapture(file);
      setPagesAdded((n) => n + 1);
      if (continueShooting) {
        retake();
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fehler beim Verarbeiten des Fotos.');
    } finally {
      setSaving(false);
    }
  };

  const quadPointsStr = corners.map((c) => `${c.x * 100},${c.y * 100}`).join(' ');

  return (
    <div className="camera-fullscreen">
      {/* Top Camera Bar (safe below Android statusbar) */}
      <div className="camera-top-bar">
        <div className="row gap-2 wrap">
          <Camera size={18} className="text-sky" />
          <strong>Notenblatt scannen</strong>
          {pagesAdded > 0 && <span className="badge badge-done">{pagesAdded} Seite(n)</span>}
        </div>

        <div className="row gap-1">
          {!capturedUrl && torchSupported && (
            <button
              type="button"
              className={`btn btn-xs ${torchOn ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => void toggleTorch()}
              title={torchOn ? 'Blitz-LED ausschalten' : 'Blitz-LED einschalten'}
            >
              {torchOn ? <Zap size={15} /> : <ZapOff size={15} />}
              <span className="hide-xs">{torchOn ? 'Licht AN' : 'Licht'}</span>
            </button>
          )}
          {!capturedUrl && (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() =>
                setA4Orientation((o) => (o === 'portrait' ? 'landscape' : 'portrait'))
              }
              title="Hoch-/Querformat umschalten"
            >
              {a4Orientation === 'portrait' ? (
                <RectangleVertical size={15} />
              ) : (
                <RectangleHorizontal size={15} />
              )}
              <span className="hide-xs">{a4Orientation === 'portrait' ? 'Hoch' : 'Quer'}</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={onClose}
            title="Kamera schließen"
          >
            <X size={16} /> <span className="hide-xs">Schließen</span>
          </button>
        </div>
      </div>

      {torchHint && <div className="camera-hint-banner">{torchHint}</div>}

      {/* Large Fullscreen Camera Viewport with A4 Sheet Outline */}
      <div className="camera-viewport-lg">
        {error ? (
          <div className="camera-error">
            <p>{error}</p>
          </div>
        ) : capturedUrl ? (
          <div className="crop-stage">
            <img
              ref={cropImgRef}
              src={capturedUrl}
              alt="Aufnahme-Vorschau"
              className="crop-target-img-lg"
              draggable={false}
            />
            {cropEnabled && (
              <div
                className="crop-overlay"
                onPointerMove={(e) => {
                  if (draggingIdx !== null) {
                    e.preventDefault();
                    updateCornerFromPointer(draggingIdx, e.clientX, e.clientY);
                  }
                }}
                onPointerUp={() => setDraggingIdx(null)}
                onPointerCancel={() => setDraggingIdx(null)}
              >
                <svg className="crop-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
                  <polygon
                    points={quadPointsStr}
                    fill="rgba(56, 189, 248, 0.14)"
                    stroke="#38bdf8"
                    strokeWidth="0.6"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
                {corners.map((pt, idx) => (
                  <div
                    key={idx}
                    className={`crop-handle ${draggingIdx === idx ? 'dragging' : ''}`}
                    style={{ left: `${pt.x * 100}%`, top: `${pt.y * 100}%` }}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                      setDraggingIdx(idx);
                    }}
                  >
                    <span>{idx + 1}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            <video ref={videoRef} autoPlay playsInline muted className="camera-video-lg" />
            {/* Sheet Alignment Frame with 3x3 Gridlines (no obstructive text banner) */}
            <div className="a4-guide-backdrop" aria-hidden="true">
              <div ref={a4FrameRef} className={`a4-frame ${a4Orientation}`}>
                <span className="a4-corner tl" />
                <span className="a4-corner tr" />
                <span className="a4-corner bl" />
                <span className="a4-corner br" />
                <span className="a4-grid-h" style={{ top: '25%' }} />
                <span className="a4-grid-h" style={{ top: '50%' }} />
                <span className="a4-grid-h" style={{ top: '75%' }} />
                <span className="a4-grid-v" style={{ left: '33.33%' }} />
                <span className="a4-grid-v" style={{ left: '66.66%' }} />
                <span className="a4-center-cross" />
              </div>
            </div>
          </>
        )}
        <canvas ref={canvasRef} style={{ display: 'none' }} />
      </div>

      {/* Bottom Shutter & Action Bar */}
      <div className="camera-bottom-bar">
        {!capturedUrl ? (
          <>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
            >
              <RefreshCw size={15} /> Wechseln
            </button>
            <button
              type="button"
              className="shutter-btn"
              onClick={takePhoto}
              disabled={!!error}
              aria-label="Foto aufnehmen"
            >
              <span className="shutter-inner" />
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onClose}
            >
              {pagesAdded > 0 ? `Fertig (${pagesAdded})` : 'Abbrechen'}
            </button>
          </>
        ) : (
          <div className="row between wrap gap-2" style={{ width: '100%' }}>
            <div className="row gap-1">
              {croppedBlob && fullBlob && (
                <button
                  type="button"
                  className={`btn btn-xs ${useFrameCrop ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => {
                    setUseFrameCrop((v) => !v);
                    setCorners(DEFAULT_CORNERS);
                  }}
                  disabled={saving}
                  title="Zwischen automatisch zugeschnittenem A4-Rahmen und Gesamtbild wechseln"
                >
                  {useFrameCrop ? 'Rahmen aktiv' : 'Gesamtbild'}
                </button>
              )}
              <button
                type="button"
                className={`btn btn-xs ${cropEnabled ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setCropEnabled((v) => !v)}
                disabled={saving}
              >
                <Crop size={14} /> {cropEnabled ? '4-Punkt aktiv' : 'Zuschnitt'}
              </button>
              {cropEnabled && (
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => setCorners(DEFAULT_CORNERS)}
                  title="Ecken zurücksetzen"
                >
                  <RotateCcw size={15} />
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={retake}
                disabled={saving}
              >
                Neu
              </button>
            </div>

            <div className="row gap-1">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void confirmAndAdd(true)}
                disabled={saving}
              >
                <Camera size={15} /> + Nächste Seite
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void confirmAndAdd(false)}
                disabled={saving}
              >
                <Check size={15} /> {cropEnabled ? 'Entzerren & fertig' : 'Fertig'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
