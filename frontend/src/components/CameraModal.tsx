import React, { useEffect, useRef, useState } from 'react';
import { Camera, RefreshCw, X, Check } from 'lucide-react';

interface CameraModalProps {
  onCapture: (file: File) => Promise<void>;
  onClose: () => void;
}

export const CameraModal: React.FC<CameraModalProps> = ({ onCapture, onClose }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [error, setError] = useState<string | null>(null);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pagesAdded, setPagesAdded] = useState(0);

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
      } catch (err) {
        setError(
          'Kamera konnte nicht gestartet werden. Bitte Kamerazugriff erlauben oder ein Foto direkt über die Dateiauswahl aufnehmen.'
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
  };

  const confirmAndAdd = async (continueShooting: boolean) => {
    if (!capturedBlob) return;
    setSaving(true);
    try {
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const file = new File([capturedBlob], `Kamera_Scan_${ts}.jpg`, {
        type: 'image/jpeg',
      });
      await onCapture(file);
      setPagesAdded((n) => n + 1);
      if (continueShooting) {
        retake();
      } else {
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-card camera-modal">
        <div className="modal-header">
          <div className="row gap-2">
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
            <img src={capturedUrl} alt="Aufnahme-Vorschau" className="camera-preview-img" />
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
                className="btn btn-secondary"
                onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
              >
                <RefreshCw size={16} /> Kamera wechseln
              </button>
              <button className="btn btn-primary" onClick={takePhoto} disabled={!!error}>
                <Camera size={18} /> Foto aufnehmen
              </button>
            </>
          ) : (
            <>
              <button className="btn btn-secondary" onClick={retake} disabled={saving}>
                Neu aufnehmen
              </button>
              <button
                className="btn btn-secondary"
                onClick={() => confirmAndAdd(true)}
                disabled={saving}
              >
                <Check size={16} /> Hinzufügen & nächste Seite
              </button>
              <button
                className="btn btn-primary"
                onClick={() => confirmAndAdd(false)}
                disabled={saving}
              >
                <Check size={16} /> Hinzufügen & fertig
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
