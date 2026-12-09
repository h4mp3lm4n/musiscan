import React, { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Cpu, Eye, Sparkles } from 'lucide-react';
import type { CvSystemBox } from '../native/tauriBridge';

export interface LiveCvState {
  percent: number;
  step: string;
  stage?: string;
  previewDataUrl?: string | null;
  systems: CvSystemBox[];
  activeSystem: number | null;
  completedSystems: number;
  symbolsFound: number;
  pageIndex?: number;
  pageTotal?: number;
  pageFilename?: string;
}

interface ScanProgressOverlayProps {
  cv: LiveCvState;
  elapsedSec: number;
}

export const ScanProgressOverlay: React.FC<ScanProgressOverlayProps> = ({ cv, elapsedSec }) => {
  const [expanded, setExpanded] = useState(true);
  const hasVisual = !!cv.previewDataUrl;
  const pct = Math.max(0, Math.min(100, Math.round(cv.percent)));
  const isScanning = cv.stage === 'preprocess' || cv.stage === 'segnet';
  const showMaskLegend = cv.stage === 'decode' || cv.stage === 'musicxml' || cv.stage === 'done';

  // Compact Progress Bar (always rendered cleanly with small step text below)
  if (!hasVisual || !expanded) {
    return (
      <div className="progress-bar-banner">
        <div className="progress-bar-header">
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <span className="progress-pct">
            {pct} %
          </span>
          {hasVisual && (
            <button
              type="button"
              className="btn-icon"
              onClick={() => setExpanded(true)}
              title="Computer-Vision-Vorschau einblenden"
            >
              <Eye size={14} className="text-sky" />
            </button>
          )}
        </div>
        <div className="progress-step-row">
          <span className="progress-step-text truncate">{cv.step}</span>
          <span className="progress-step-meta">
            {cv.symbolsFound > 0 ? `${cv.symbolsFound} Symbole · ` : ''}
            {elapsedSec} s
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="cv-modal-backdrop" role="status" aria-live="polite">
      <div className="cv-modal-card">
        {/* Header */}
        <div className="cv-modal-header">
          <div className="row gap-2" style={{ minWidth: 0 }}>
            <Cpu size={16} className="text-sky" />
            <strong className="truncate">
              {cv.pageTotal && cv.pageTotal > 1
                ? `Seite ${cv.pageIndex ?? 1} / ${cv.pageTotal}`
                : 'Notenerkennung'}
            </strong>
            {cv.systems.length > 0 && (
              <span className="badge badge-done">
                {cv.completedSystems}/{cv.systems.length} Systeme
              </span>
            )}
          </div>
          <div className="row gap-1">
            {cv.symbolsFound > 0 && (
              <span className="badge badge-pending">
                <Sparkles size={11} className="text-sky" /> {cv.symbolsFound} Symbole
              </span>
            )}
            <button
              type="button"
              className="btn-icon"
              onClick={() => setExpanded(false)}
              title="Minimieren"
            >
              {expanded ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
            </button>
          </div>
        </div>

        {/* Live Computer Vision Stage */}
        <div className="cv-stage">
          <div className="cv-canvas-box">
            <img
              src={cv.previewDataUrl!}
              alt="Computer Vision Vorschau"
              className="cv-preview-img"
            />

            {/* Animated scanning laser during preprocessing & Segnet */}
            {isScanning && <div className="cv-scan-beam" aria-hidden="true" />}

            {/* Detected staff / piano grand-staff bounding boxes */}
            {cv.systems.map((box, idx) => {
              const isDone = idx < cv.completedSystems;
              const isActive = cv.activeSystem === idx;
              const cls = isDone ? 'done' : isActive ? 'active' : 'pending';
              return (
                <div
                  key={idx}
                  className={`cv-sys-box ${cls}`}
                  style={{
                    left: `${box.x0 * 100}%`,
                    top: `${box.y0 * 100}%`,
                    width: `${(box.x1 - box.x0) * 100}%`,
                    height: `${(box.y1 - box.y0) * 100}%`,
                  }}
                >
                  <span className="cv-sys-tag">
                    {isDone ? <Check size={10} /> : idx + 1}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Segnet Color Mask Legend */}
          {showMaskLegend && (
            <div className="cv-legend">
              <span>
                <i style={{ background: '#0ea5e9' }} /> Notenlinien
              </span>
              <span>
                <i style={{ background: '#10d28c' }} /> Notenköpfe
              </span>
              <span>
                <i style={{ background: '#f5af19' }} /> Schlüssel
              </span>
              <span>
                <i style={{ background: '#966efa' }} /> Hälse &amp; Zeichen
              </span>
            </div>
          )}
        </div>

        {/* Clean Progress Bar + Small Step Label Underneath */}
        <div className="cv-progress-footer">
          <div className="progress-bar-header">
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${pct}%` }} />
            </div>
            <span className="progress-pct">{pct} %</span>
          </div>
          <div className="progress-step-row">
            <span className="progress-step-text truncate">{cv.step}</span>
            <span className="progress-step-meta">{elapsedSec} s</span>
          </div>
        </div>
      </div>
    </div>
  );
};
