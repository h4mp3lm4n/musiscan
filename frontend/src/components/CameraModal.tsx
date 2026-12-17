import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  RefreshCw,
  X,
  Check,
  Zap,
  ZapOff,
  RectangleVertical,
  RectangleHorizontal,
  ScanLine,
} from 'lucide-react';
import {
  ImageCropEnhanceEditor,
  type ImageCropEnhanceState,
} from './ImageCropEnhanceEditor';
import {
  DEFAULT_QUAD_CORNERS,
  DEFAULT_RECT_CROP,
  detectSheetQuad,
  loadSavedEnhanceSettings,
  processPageImageBlob,
  saveEnhanceSettings,
} from '../utils/imageEnhance';
import { warpPerspectiveBlob } from '../utils/perspectiveWarp';
import type { SheetQuad } from '../utils/sheetDetect';

const quadDelta = (a: SheetQuad, b: SheetQuad) =>
  Math.max(...a.map((p, i) => Math.max(Math.abs(p.x - b[i].x), Math.abs(p.y - b[i].y))));

interface CameraModalProps {
  onCapture: (file: File) => Promise<void> | void;
  onClose: () => void;
  initialPagesCount?: number;
}

export const CameraModal: React.FC<CameraModalProps> = ({
  onCapture,
  onClose,
  initialPagesCount = 0,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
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
  const [autoScanEnabled, setAutoScanEnabled] = useState(false);
  const [liveQuad, setLiveQuad] = useState<SheetQuad | null>(null);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
  const [detectedQuad, setDetectedQuad] = useState<SheetQuad | null>(null);
  const [liveStableTicks, setLiveStableTicks] = useState(0);
  const [focusRing, setFocusRing] = useState<{ x: number; y: number; id: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [pagesAdded, setPagesAdded] = useState(initialPagesCount);

  const [editorState, setEditorState] = useState<ImageCropEnhanceState>(() => ({
    cropMode: 'none',
    rect: DEFAULT_RECT_CROP,
    quad: DEFAULT_QUAD_CORNERS,
    enhance: loadSavedEnhanceSettings(),
  }));

  const activeBlob = useFrameCrop && croppedBlob ? croppedBlob : fullBlob;

  const stopStream = () => {
    if (streamRef.current) {
      const track = streamRef.current.getVideoTracks()[0];
      if (track) {
        try {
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

  const triggerTapFocus = async (e: React.MouseEvent<HTMLDivElement>) => {
    if (activeBlob) return;
    const vp = e.currentTarget.getBoundingClientRect();
    const rx = Math.max(0.02, Math.min(0.98, (e.clientX - vp.left) / Math.max(1, vp.width)));
    const ry = Math.max(0.02, Math.min(0.98, (e.clientY - vp.top) / Math.max(1, vp.height)));
    setFocusRing({ x: rx * 100, y: ry * 100, id: Date.now() });
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || typeof track.applyConstraints !== 'function') return;
    try {
      await track.applyConstraints({
        advanced: [
          {
            focusMode: 'single-shot',
            pointsOfInterest: [{ x: rx, y: ry }],
          } as unknown as MediaTrackConstraintSet,
        ],
      });
    } catch {
      try {
        await track.applyConstraints({
          advanced: [{ focusMode: 'continuous' } as unknown as MediaTrackConstraintSet],
        });
      } catch {
        // ignore unsupported browser constraint
      }
    }
  };

  const captureWithRect = (autoMode = false, liveFallbackQuad: SheetQuad | null = null) => {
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

    // Auto-Scan: re-detect the sheet corners on the captured frame itself (more precise than the
    // low-res live preview and robust against movement between the last tick and the shutter).
    let autoQuad: SheetQuad | null = null;
    if (autoMode) {
      const scale = Math.min(1, 520 / Math.max(vw, vh));
      const small = document.createElement('canvas');
      small.width = Math.max(40, Math.round(vw * scale));
      small.height = Math.max(40, Math.round(vh * scale));
      const sctx = small.getContext('2d', { willReadFrequently: true });
      if (sctx) {
        sctx.drawImage(canvas, 0, 0, small.width, small.height);
        const res = detectSheetQuad(small);
        autoQuad = res.found ? res.quad : liveFallbackQuad;
      } else {
        autoQuad = liveFallbackQuad;
      }
    }

    canvas.toBlob(
      (rawFullBlob) => {
        if (!rawFullBlob) return;

        const finishCapture = (nextCropped: Blob | null, quad: SheetQuad | null = null) => {
          setFullBlob(rawFullBlob);
          setCroppedBlob(nextCropped);
          setDetectedQuad(quad);
          setUseFrameCrop(true);
          setLiveQuad(null);
          setLiveStableTicks(0);
          setEditorState((prev) => ({
            ...prev,
            cropMode: 'none',
            rect: DEFAULT_RECT_CROP,
            quad: DEFAULT_QUAD_CORNERS,
          }));
          stopStream();
        };

        if (autoMode) {
          if (autoQuad) {
            const q = autoQuad;
            warpPerspectiveBlob(rawFullBlob, q)
              .then((warped) => finishCapture(warped, q))
              .catch(() => finishCapture(null));
          } else {
            finishCapture(null);
          }
          return;
        }

        let cropPx: { sx: number; sy: number; sw: number; sh: number } | null = null;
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
          if (sw >= 64 && sh >= 64) cropPx = { sx, sy, sw, sh };
        }

        if (cropPx) {
          const cropCanvas = document.createElement('canvas');
          cropCanvas.width = cropPx.sw;
          cropCanvas.height = cropPx.sh;
          const cCtx = cropCanvas.getContext('2d');
          if (cCtx) {
            cCtx.drawImage(canvas, cropPx.sx, cropPx.sy, cropPx.sw, cropPx.sh, 0, 0, cropPx.sw, cropPx.sh);
            cropCanvas.toBlob(
              (frameBlob) => finishCapture(frameBlob),
              'image/jpeg',
              0.94
            );
            return;
          }
        }
        finishCapture(null);
      },
      'image/jpeg',
      0.94
    );
  };

  const takePhoto = () => {
    captureWithRect(autoScanEnabled, liveQuad);
  };

  // Real-time Auto-Scan sheet detection + auto-trigger once sheet stays stable for ~1s
  useEffect(() => {
    if (!autoScanEnabled || activeBlob || error) {
      setLiveQuad(null);
      setLiveStableTicks(0);
      return;
    }

    const scratch = document.createElement('canvas');
    let prevQuad: SheetQuad | null = null;
    let streak = 0;

    const timer = window.setInterval(() => {
      const video = videoRef.current;
      if (!video || video.videoWidth < 64 || video.videoHeight < 64) return;
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      setVideoDims((prev) => (prev && prev.w === vw && prev.h === vh ? prev : { w: vw, h: vh }));
      const scale = 240 / Math.max(vw, vh);
      const sw = Math.max(60, Math.round(vw * scale));
      const sh = Math.max(60, Math.round(vh * scale));
      scratch.width = sw;
      scratch.height = sh;
      const ctx = scratch.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, sw, sh);

      const res = detectSheetQuad(scratch);
      if (!res.found) {
        prevQuad = null;
        streak = 0;
        setLiveQuad(null);
        setLiveStableTicks(0);
        return;
      }

      if (prevQuad && quadDelta(prevQuad, res.quad) < 0.025) {
        streak += 1;
      } else {
        streak = 1;
      }
      prevQuad = res.quad;
      setLiveQuad(res.quad);
      setLiveStableTicks(streak);

      if (streak >= 4) {
        window.clearInterval(timer);
        captureWithRect(true, res.quad);
      }
    }, 260);

    return () => window.clearInterval(timer);
  }, [autoScanEnabled, activeBlob, error]);

  const retake = () => {
    setCroppedBlob(null);
    setFullBlob(null);
    setDetectedQuad(null);
    setUseFrameCrop(true);
    setEditorState((prev) => ({
      ...prev,
      cropMode: 'none',
      rect: DEFAULT_RECT_CROP,
      quad: DEFAULT_QUAD_CORNERS,
    }));
  };

  const confirmAndAdd = async (continueShooting: boolean) => {
    if (!activeBlob) return;
    setSaving(true);
    try {
      saveEnhanceSettings(editorState.enhance);
      const finalBlob = await processPageImageBlob(activeBlob, editorState);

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
          {!activeBlob && (
            <button
              type="button"
              className={`btn btn-xs ${autoScanEnabled ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setAutoScanEnabled((v) => !v)}
              title="Blatt automatisch erkennen, einrahmen und nach ruhigem Halten aufnehmen"
            >
              <ScanLine size={15} />
              <span>{autoScanEnabled ? 'Auto AN' : 'Auto-Scan'}</span>
            </button>
          )}
          {!activeBlob && torchSupported && (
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
          {!activeBlob && (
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

      {/* Large Fullscreen Camera Viewport with A4 Sheet Outline OR Crop/Enhance Stage */}
      <div className="camera-viewport-lg" onClick={(e) => void triggerTapFocus(e)}>
        {error ? (
          <div className="camera-error">
            <p>{error}</p>
          </div>
        ) : activeBlob ? (
          <ImageCropEnhanceEditor
            sourceBlob={activeBlob}
            state={editorState}
            onChange={setEditorState}
            disabled={saving}
          />
        ) : (
          <>
            <video ref={videoRef} autoPlay playsInline muted className="camera-video-lg" />
            {focusRing && (
              <span
                key={focusRing.id}
                className="camera-focus-ring"
                style={{ left: `${focusRing.x}%`, top: `${focusRing.y}%` }}
                aria-hidden="true"
              />
            )}
            {autoScanEnabled ? (
              <div className="auto-scan-overlay" aria-hidden="true">
                {liveQuad && videoDims && (
                  <svg
                    className="live-sheet-svg"
                    viewBox={`0 0 ${videoDims.w} ${videoDims.h}`}
                    preserveAspectRatio="xMidYMid slice"
                  >
                    <polygon
                      className="live-sheet-poly"
                      points={liveQuad
                        .map((p) => `${p.x * videoDims.w},${p.y * videoDims.h}`)
                        .join(' ')}
                      strokeWidth={Math.max(3, Math.round(Math.max(videoDims.w, videoDims.h) / 300))}
                    />
                  </svg>
                )}
                <div className="auto-scan-status">
                  {liveQuad
                    ? `Blatt erkannt – ruhig halten (${Math.min(4, liveStableTicks)}/4)…`
                    : 'Notenblatt ins Bild halten…'}
                </div>
              </div>
            ) : (
              <div className="a4-guide-backdrop" aria-hidden="true">
                <div ref={a4FrameRef} className={`a4-frame ${a4Orientation}`}>
                  <span className="a4-corner tl" />
                  <span className="a4-corner tr" />
                  <span className="a4-corner bl" />
                  <span className="a4-corner br" />
                  {[16.6, 33.3, 50, 66.6, 83.3].map((pct) => (
                    <span key={`h-${pct}`} className="a4-grid-h" style={{ top: `${pct}%` }} />
                  ))}
                  {[25, 50, 75].map((pct) => (
                    <span key={`v-${pct}`} className="a4-grid-v" style={{ left: `${pct}%` }} />
                  ))}
                  <span className="a4-center-cross" />
                </div>
              </div>
            )}
          </>
        )}
        <canvas ref={canvasRef} style={{ display: 'none' }} />
      </div>

      {/* Bottom Shutter & Action Bar */}
      <div className="camera-bottom-bar">
        {!activeBlob ? (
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
            <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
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
                    const nextUseCrop = !useFrameCrop;
                    setUseFrameCrop(nextUseCrop);
                    setEditorState((prev) =>
                      !nextUseCrop && detectedQuad
                        ? { ...prev, cropMode: 'quad', rect: DEFAULT_RECT_CROP, quad: detectedQuad }
                        : { ...prev, cropMode: 'none', rect: DEFAULT_RECT_CROP, quad: DEFAULT_QUAD_CORNERS }
                    );
                  }}
                  disabled={saving}
                  title={
                    detectedQuad
                      ? 'Zwischen automatisch erkanntem & entzerrtem Blatt und manuellem Anpassen der 4 Ecken wechseln'
                      : 'Zwischen automatisch zugeschnittenem A4-Rahmen und Gesamtbild wechseln'
                  }
                >
                  {detectedQuad
                    ? useFrameCrop
                      ? 'Auto-Zuschnitt'
                      : 'Ecken anpassen'
                    : useFrameCrop
                      ? 'Rahmen aktiv'
                      : 'Gesamtbild'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={retake}
                disabled={saving}
              >
                Neu aufnehmen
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
                <Check size={15} /> {saving ? 'Verarbeite…' : 'Fertig'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
