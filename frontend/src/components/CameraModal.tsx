import React, { useEffect, useRef, useState } from 'react';
import { Camera, RefreshCw, X, Check, Crop, RotateCcw } from 'lucide-react';
import { warpPerspectiveBlob, type Point2D } from '../utils/perspectiveWarp';

interface CameraModalProps {
  onCapture: (file: File) => Promise<void>;
  onClose: () => void;
}

const DEFAULT_CORNERS: [Point2D, Point2D, Point2D, Point2D] = [
  { x: 0.08, y: 0.08 }, // Top-Left
  { x: 0.92, y: 0.08 }, // Top-Right
  { x: 0.92, y: 0.92 }, // Bottom-Right
  { x: 0.08, y: 0.92 }, // Bottom-Left
];

export const CameraModal: React.FC<CameraModalProps> = ({ onCapture, onClose }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cropImgRef = useRef<HTMLImageElement | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [error, setError] = useState<string | null>(null);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pagesAdded, setPagesAdded] = useState(0);

  // Optional 4-point perspective crop state
  const [cropEnabled, setCropEnabled] = useState(false);
  const [corners, setCorners] = useState<[Point2D, Point2D, Point2D, Point2D]>(DEFAULT_CORNERS);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);

  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    let active = true;
    const startCamera = async () => {
      stopStream();
      setError(null);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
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
      } catch {
        setError(
          'Kamera konnte nicht gestartet werden. Bitte Kamerazugriff erlauben oder ein Foto über die Dateiauswahl laden.'
        );
      }
    };

    if (!capturedUrl) {
      startCamera();
    }

    return () => {
      active = false;
      stopStream();
    };
  }, [facingMode, capturedUrl]);

  useEffect(() => {
    return () => {
      if (capturedUrl) URL.revokeObjectURL(capturedUrl);
    };
  }, [capturedUrl]);

  const takePhoto = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        setCapturedBlob(blob);
        setCapturedUrl(URL.createObjectURL(blob));
        setCorners(DEFAULT_CORNERS);
        setCropEnabled(false);
        stopStream();
      },
      'image/jpeg',
      0.93
    );
  };

  const retake = () => {
    if (capturedUrl) URL.revokeObjectURL(capturedUrl);
    setCapturedBlob(null);
    setCapturedUrl(null);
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
    if (!capturedBlob) return;
    setSaving(true);
    try {
      const finalBlob = cropEnabled
        ? await warpPerspectiveBlob(capturedBlob, corners)
        : capturedBlob;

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
    <div className="modal-backdrop">
      <div className="modal-card camera-modal">
        <div className="modal-header">
          <div className="row gap-2 wrap">
            <Camera size={20} />
            <h3>Partitur abfotografieren</h3>
            {pagesAdded > 0 && (
              <span className="badge badge-done">{pagesAdded} Seite(n) hinzugefügt</span>
            )}
          </div>
          <button className="btn-icon" onClick={onClose} title="Schließen">
            <X size={20} />
          </button>
        </div>

        <div className="camera-viewport">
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
                className="crop-target-img"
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
                  <svg
                    className="crop-svg"
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                  >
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
              <video ref={videoRef} autoPlay playsInline muted className="camera-video" />
              <div className="camera-guide" />
            </>
          )}
          <canvas ref={canvasRef} style={{ display: 'none' }} />
        </div>

        <div className="modal-footer">
          {!capturedUrl ? (
            <>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
              >
                <RefreshCw size={15} /> Kamera wechseln
              </button>
              <button className="btn btn-primary" onClick={takePhoto} disabled={!!error}>
                <Camera size={18} /> Foto aufnehmen
              </button>
            </>
          ) : (
            <>
              <div className="row gap-1 wrap" style={{ marginRight: 'auto' }}>
                <button
                  className={`btn btn-sm ${cropEnabled ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setCropEnabled((v) => !v)}
                  disabled={saving}
                  title="Optional: 4 Ecken der Partitur zum Geraderichten markieren"
                >
                  <Crop size={15} /> {cropEnabled ? '4-Punkt aktiv' : '4-Punkt-Zuschnitt'}
                </button>
                {cropEnabled && (
                  <button
                    className="btn-icon"
                    onClick={() => setCorners(DEFAULT_CORNERS)}
                    title="Ecken zurücksetzen"
                  >
                    <RotateCcw size={15} />
                  </button>
                )}
              </div>

              <button className="btn btn-secondary btn-sm" onClick={retake} disabled={saving}>
                Neu
              </button>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => void confirmAndAdd(true)}
                disabled={saving}
              >
                <Check size={15} /> + Nächste Seite
              </button>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => void confirmAndAdd(false)}
                disabled={saving}
              >
                <Check size={15} /> {cropEnabled ? 'Entzerren & fertig' : 'Fertig'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
