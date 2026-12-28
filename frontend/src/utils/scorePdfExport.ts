import { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import {
  extractScoreHeaderMetadata,
  stripOpeningMetronomeForDisplay,
} from './musicXmlEditor';

export interface ScorePdfExportOptions {
  xmlText: string;
  title: string;
  subtitle?: string;
  composer?: string;
  tempoText?: string;
  tempoBpm?: number;
  /** Optional already-rendered OSMD container element (used when available). */
  renderedSvgContainer?: HTMLElement | null;
}

const A4_PT_W = 595.28;
const A4_PT_H = 841.89;
const A4_PX_W = 1654; // ~200 DPI
const A4_PX_H = 2339;
const MARGIN_X = 86;
const MARGIN_TOP_FIRST = 240; // space for classical engraved header on page 1
const MARGIN_TOP_NEXT = 76;
const MARGIN_BOTTOM = 78;

function classicalTempoLabel(bpmVal: number): string {
  if (bpmVal < 46) return 'Larghissimo';
  if (bpmVal < 60) return 'Largo';
  if (bpmVal < 66) return 'Larghetto';
  if (bpmVal < 76) return 'Adagio';
  if (bpmVal < 92) return 'Andante';
  if (bpmVal < 108) return 'Moderato';
  if (bpmVal < 120) return 'Allegretto';
  if (bpmVal < 144) return 'Allegro';
  if (bpmVal < 168) return 'Vivace';
  if (bpmVal < 192) return 'Presto';
  return 'Prestissimo';
}

function concatUint8(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Pure zero-dependency PDF 1.4 binary writer embedding JPEG page images on A4 portrait pages.
 */
export function buildPdfFromJpegPages(
  pages: Array<{ jpegBytes: Uint8Array; width: number; height: number }>
): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [0]; // object 0 is free
  let cursor = 0;

  const push = (bytes: Uint8Array) => {
    parts.push(bytes);
    cursor += bytes.length;
  };
  const pushStr = (s: string) => push(enc.encode(s));

  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  const n = pages.length;
  const catalogId = 1;
  const pagesId = 2;
  // Per page i (0..n-1): imageObj = 3 + i*3, contentObj = 4 + i*3, pageObj = 5 + i*3
  const kidsRefs = pages.map((_, i) => `${5 + i * 3} 0 R`).join(' ');

  const writeObj = (id: number, body: Uint8Array[]) => {
    offsets[id] = cursor;
    pushStr(`${id} 0 obj\n`);
    for (const b of body) push(b);
    pushStr('\nendobj\n');
  };

  writeObj(catalogId, [enc.encode(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`)]);
  writeObj(pagesId, [enc.encode(`<< /Type /Pages /Kids [${kidsRefs}] /Count ${n} >>`)]);

  pages.forEach((pg, i) => {
    const imgId = 3 + i * 3;
    const contentId = 4 + i * 3;
    const pageId = 5 + i * 3;

    const imgHeader = enc.encode(
      `<< /Type /XObject /Subtype /Image /Width ${pg.width} /Height ${pg.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpegBytes.length} >>\nstream\n`
    );
    writeObj(imgId, [imgHeader, pg.jpegBytes, enc.encode('\nendstream')]);

    const streamStr = `q\n${A4_PT_W.toFixed(2)} 0 0 ${A4_PT_H.toFixed(2)} 0 0 cm\n/Im0 Do\nQ\n`;
    const streamBytes = enc.encode(streamStr);
    writeObj(contentId, [
      enc.encode(`<< /Length ${streamBytes.length} >>\nstream\n`),
      streamBytes,
      enc.encode('\nendstream'),
    ]);

    writeObj(pageId, [
      enc.encode(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${A4_PT_W.toFixed(2)} ${A4_PT_H.toFixed(2)}] ` +
          `/Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`
      ),
    ]);
  });

  const xrefOffset = cursor;
  const totalObjs = 2 + n * 3 + 1;
  pushStr(`xref\n0 ${totalObjs}\n`);
  pushStr('0000000000 65535 f \n');
  for (let id = 1; id < totalObjs; id++) {
    pushStr(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);
  return concatUint8(parts);
}

function drawClassicalHeaderOnCanvas(
  ctx: CanvasRenderingContext2D,
  meta: { title: string; subtitle?: string; composer?: string; tempoText: string; bpm: number }
): void {
  ctx.save();
  ctx.fillStyle = '#111827';
  ctx.textBaseline = 'top';

  // Centered classical serif title
  ctx.font = '600 50px Georgia, "Times New Roman", serif';
  ctx.textAlign = 'center';
  ctx.fillText(meta.title || 'Partitur', A4_PX_W / 2, 68, A4_PX_W - MARGIN_X * 2);

  let nextY = 128;
  if (meta.subtitle?.trim()) {
    ctx.font = 'italic 26px Georgia, "Times New Roman", serif';
    ctx.fillStyle = '#374151';
    ctx.fillText(meta.subtitle.trim(), A4_PX_W / 2, nextY, A4_PX_W - MARGIN_X * 2);
    nextY += 36;
  }

  const rowY = Math.max(176, nextY + 18);

  // Left: bold tempo word + quarter note glyph + = BPM
  ctx.textAlign = 'left';
  ctx.fillStyle = '#111827';
  ctx.font = '700 26px Georgia, "Times New Roman", serif';
  ctx.fillText(meta.tempoText, MARGIN_X, rowY);
  const wTempo = ctx.measureText(meta.tempoText + '  ').width;
  const noteX = MARGIN_X + wTempo;
  ctx.font = '400 25px Georgia, "Times New Roman", serif';
  ctx.fillText('(', noteX, rowY);
  const openW = ctx.measureText('(').width;
  // Crisp vector quarter note (no font-glyph box risk on any OS)
  ctx.save();
  ctx.translate(noteX + openW + 8, rowY + 21);
  ctx.rotate(-0.38);
  ctx.beginPath();
  ctx.ellipse(0, 0, 7.2, 5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.fillRect(noteX + openW + 13, rowY - 3, 2.2, 24);
  ctx.fillText(` = ${meta.bpm})`, noteX + openW + 17, rowY);

  // Right: italic composer (only when present)
  if (meta.composer?.trim()) {
    ctx.textAlign = 'right';
    ctx.font = 'italic 27px Georgia, "Times New Roman", serif';
    ctx.fillStyle = '#1f2937';
    ctx.fillText(meta.composer.trim(), A4_PX_W - MARGIN_X, rowY, (A4_PX_W - MARGIN_X * 2) * 0.55);
  }
  ctx.restore();
}

function drawPageFooter(ctx: CanvasRenderingContext2D, pageNum: number, totalPages: number): void {
  if (totalPages <= 1) return;
  ctx.save();
  ctx.fillStyle = '#64748b';
  ctx.font = '400 21px Georgia, "Times New Roman", serif';
  ctx.textAlign = 'center';
  ctx.fillText(`${pageNum} / ${totalPages}`, A4_PX_W / 2, A4_PX_H - 44);
  ctx.restore();
}

async function renderSvgElementToImage(svgEl: SVGSVGElement): Promise<HTMLImageElement> {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const vb = svgEl.viewBox?.baseVal;
  const width =
    parseFloat(clone.getAttribute('width') || '') ||
    (vb && vb.width > 0 ? vb.width : svgEl.getBoundingClientRect().width) ||
    794;
  const height =
    parseFloat(clone.getAttribute('height') || '') ||
    (vb && vb.height > 0 ? vb.height : svgEl.getBoundingClientRect().height) ||
    1123;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(Math.ceil(width)));
  clone.setAttribute('height', String(Math.ceil(height)));

  const serialized = new XMLSerializer().serializeToString(clone);
  const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('SVG-Grafik konnte nicht gerendert werden.'));
      i.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Find a clean white horizontal row cut near targetY so staves are never sliced through. */
function findCleanRowCut(
  srcCtx: CanvasRenderingContext2D,
  width: number,
  targetY: number,
  minY: number,
  maxY: number
): number {
  const searchTop = Math.max(minY, Math.floor(targetY - 260));
  const searchBot = Math.min(maxY, Math.floor(targetY + 40));
  const h = searchBot - searchTop;
  if (h <= 4) return Math.min(maxY, Math.floor(targetY));

  const data = srcCtx.getImageData(0, searchTop, width, h).data;
  let bestRow = Math.floor(targetY);
  let bestInk = Infinity;
  // Walk upward from targetY preferring completely empty white rows closest to targetY
  for (let y = h - 1; y >= 0; y--) {
    let ink = 0;
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x += 4) {
      const r = data[rowOff + x * 4];
      const g = data[rowOff + x * 4 + 1];
      const b = data[rowOff + x * 4 + 2];
      if (r < 240 || g < 240 || b < 240) ink++;
    }
    if (ink === 0) {
      return searchTop + y;
    }
    if (ink < bestInk) {
      bestInk = ink;
      bestRow = searchTop + y;
    }
  }
  return bestRow;
}

function canvasToJpegBytes(canvas: HTMLCanvasElement, quality = 0.92): Uint8Array {
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const b64 = dataUrl.split(',')[1] || '';
  return base64ToBytes(b64);
}

/**
 * Exports a MusicXML score to a multi-page A4 PDF Blob with the classical engraved header.
 */
export async function exportScoreToPdfBlob(options: ScorePdfExportOptions): Promise<Blob> {
  const meta = extractScoreHeaderMetadata(options.xmlText, {
    title: options.title,
    subtitle: options.subtitle,
    composer: options.composer,
    bpm: options.tempoBpm,
  });
  const bpm = meta.tempoBpm ?? options.tempoBpm ?? 100;
  const tempoText = meta.tempoText || options.tempoText || classicalTempoLabel(bpm);

  let tempHost: HTMLDivElement | null = null;
  let svgSourceContainer: HTMLElement | null = null;

  try {
    // Always render into a clean offscreen A4-proportioned OSMD container without editor overlays
    // or OLED dark inversion so exported PDFs are always crisp print-ready black-on-white!
    tempHost = document.createElement('div');
    tempHost.style.position = 'fixed';
    tempHost.style.left = '-10000px';
    tempHost.style.top = '0';
    tempHost.style.width = '794px';
    tempHost.style.background = '#ffffff';
    tempHost.style.pointerEvents = 'none';
    document.body.appendChild(tempHost);

    const osmd = new OpenSheetMusicDisplay(tempHost, {
      autoResize: false,
      drawTitle: false,
      drawSubtitle: false,
      drawComposer: false,
      drawLyricist: false,
      drawCredits: false,
      drawPartNames: true,
      drawMeasureNumbers: true,
      drawMeasureNumbersOnlyAtSystemStart: true,
      backend: 'svg',
    });
    osmd.EngravingRules.DefaultFontFamily = 'Georgia, "Times New Roman", serif';
    osmd.EngravingRules.PageTopMargin = 0.8;
    osmd.EngravingRules.PageLeftMargin = 1.4;
    osmd.EngravingRules.PageRightMargin = 1.4;
    osmd.EngravingRules.StaffDistance = 6.8;
    osmd.EngravingRules.BetweenStaffDistance = 5.6;
    osmd.EngravingRules.MinSkyBottomDistBetweenSystems = 4.0;

    await osmd.load(stripOpeningMetronomeForDisplay(options.xmlText));
    osmd.zoom = 0.92;
    osmd.render();
    svgSourceContainer = tempHost;

    const svgs = Array.from(svgSourceContainer.querySelectorAll('svg'));
    if (svgs.length === 0) {
      throw new Error('Keine Notensatz-Grafik für den PDF-Export gefunden.');
    }

    const targetW = A4_PX_W - MARGIN_X * 2;
    const rawImages = await Promise.all(svgs.map((s) => renderSvgElementToImage(s)));
    const scaledHeights = rawImages.map((im) =>
      Math.max(1, Math.round((im.naturalHeight || im.height) * (targetW / Math.max(1, im.naturalWidth || im.width))))
    );
    const totalSrcH = scaledHeights.reduce((a, b) => a + b, 0);

    // Draw all SVGs onto one continuous white print canvas
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = targetW;
    srcCanvas.height = Math.max(1, totalSrcH);
    const srcCtx = srcCanvas.getContext('2d');
    if (!srcCtx) throw new Error('Canvas-Kontext nicht verfügbar.');
    srcCtx.fillStyle = '#ffffff';
    srcCtx.fillRect(0, 0, srcCanvas.width, srcCanvas.height);

    let yAcc = 0;
    rawImages.forEach((im, idx) => {
      srcCtx.drawImage(im, 0, yAcc, targetW, scaledHeights[idx]);
      yAcc += scaledHeights[idx];
    });

    // Slice cleanly across A4 pages without cutting through staves
    const slices: Array<{ y0: number; y1: number; isFirst: boolean }> = [];
    let yCur = 0;
    let isFirst = true;
    while (yCur < totalSrcH - 4) {
      const availH = A4_PX_H - (isFirst ? MARGIN_TOP_FIRST : MARGIN_TOP_NEXT) - MARGIN_BOTTOM;
      if (totalSrcH - yCur <= availH) {
        slices.push({ y0: yCur, y1: totalSrcH, isFirst });
        break;
      }
      const cut = findCleanRowCut(srcCtx, targetW, yCur + availH, yCur + 120, Math.min(totalSrcH, yCur + availH + 20));
      const safeCut = cut > yCur + 80 ? cut : Math.min(totalSrcH, yCur + availH);
      slices.push({ y0: yCur, y1: safeCut, isFirst });
      yCur = safeCut;
      isFirst = false;
    }

    const jpegPages: Array<{ jpegBytes: Uint8Array; width: number; height: number }> = [];
    slices.forEach((sl, idx) => {
      const pgCanvas = document.createElement('canvas');
      pgCanvas.width = A4_PX_W;
      pgCanvas.height = A4_PX_H;
      const pgCtx = pgCanvas.getContext('2d');
      if (!pgCtx) return;
      pgCtx.fillStyle = '#ffffff';
      pgCtx.fillRect(0, 0, A4_PX_W, A4_PX_H);

      if (sl.isFirst) {
        drawClassicalHeaderOnCanvas(pgCtx, {
          title: meta.title || options.title,
          subtitle: meta.subtitle,
          composer: meta.composer,
          tempoText,
          bpm,
        });
      }

      const sliceH = sl.y1 - sl.y0;
      const destY = sl.isFirst ? MARGIN_TOP_FIRST : MARGIN_TOP_NEXT;
      pgCtx.drawImage(srcCanvas, 0, sl.y0, targetW, sliceH, MARGIN_X, destY, targetW, sliceH);
      drawPageFooter(pgCtx, idx + 1, slices.length);

      jpegPages.push({
        jpegBytes: canvasToJpegBytes(pgCanvas, 0.92),
        width: A4_PX_W,
        height: A4_PX_H,
      });
    });

    const pdfBytes = buildPdfFromJpegPages(jpegPages);
    return new Blob([pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength) as ArrayBuffer], {
      type: 'application/pdf',
    });
  } finally {
    if (tempHost && tempHost.parentNode) {
      tempHost.parentNode.removeChild(tempHost);
    }
  }
}

export async function downloadOrSharePdfBlob(
  blob: Blob,
  filename: string,
  title: string
): Promise<void> {
  const safeFile = new File([blob], filename.endsWith('.pdf') ? filename : `${filename}.pdf`, {
    type: 'application/pdf',
  });
  const nav = navigator as Navigator & {
    canShare?: (data: ShareData) => boolean;
    share?: (data: ShareData) => Promise<void>;
  };
  if (typeof nav.share === 'function' && (!nav.canShare || nav.canShare({ files: [safeFile] }))) {
    try {
      await nav.share({ files: [safeFile], title });
      return;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFile.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export interface SetlistPdfEntry {
  title: string;
  composer?: string;
  xmlText?: string;
  imageDataUrls?: string[];
  transposeSemitones?: number;
  capo?: number;
  bpm?: number;
}

function drawSetlistCoverCanvas(setlistName: string, entries: SetlistPdfEntry[]): Uint8Array {
  const c = document.createElement('canvas');
  c.width = A4_PX_W;
  c.height = A4_PX_H;
  const ctx = c.getContext('2d');
  if (!ctx) return new Uint8Array();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, A4_PX_W, A4_PX_H);

  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'center';
  ctx.font = 'bold 68px Georgia, serif';
  ctx.fillText(setlistName || 'Setlist', A4_PX_W / 2, 290);

  ctx.fillStyle = '#64748b';
  ctx.font = 'italic 30px Georgia, serif';
  ctx.fillText(`${entries.length} ${entries.length === 1 ? 'Stück' : 'Stücke'}`, A4_PX_W / 2, 345);

  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(MARGIN_X + 120, 395);
  ctx.lineTo(A4_PX_W - MARGIN_X - 120, 395);
  ctx.stroke();

  ctx.textAlign = 'left';
  let y = 480;
  entries.forEach((e, i) => {
    if (y > A4_PX_H - 160) return;
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 34px Georgia, serif';
    ctx.fillText(`${i + 1}.  ${e.title}`, MARGIN_X + 90, y);

    const metaParts: string[] = [];
    if (e.composer) metaParts.push(e.composer);
    if (e.transposeSemitones) metaParts.push(`Transp. ${e.transposeSemitones > 0 ? '+' : ''}${e.transposeSemitones} HT`);
    if (e.capo) metaParts.push(`Capo ${e.capo}`);
    if (e.bpm) metaParts.push(`${e.bpm} BPM`);
    if (metaParts.length > 0) {
      ctx.fillStyle = '#475569';
      ctx.font = '24px Georgia, serif';
      ctx.fillText(metaParts.join(' · '), MARGIN_X + 145, y + 36);
      y += 98;
    } else {
      y += 70;
    }
  });

  drawPageFooter(ctx, 1, Math.max(1, entries.length + 1));
  return canvasToJpegBytes(c, 0.9);
}

/**
 * Renders an entire setlist (cover page + every project's MusicXML or original scan images)
 * into a single multi-page A4 PDF Blob.
 */
export async function exportSetlistCombinedPdf(
  setlistName: string,
  entries: SetlistPdfEntry[],
  onProgress?: (idx: number, total: number, label: string) => void
): Promise<Blob> {
  const pages: Array<{ jpegBytes: Uint8Array; width: number; height: number }> = [
    { jpegBytes: drawSetlistCoverCanvas(setlistName, entries), width: A4_PX_W, height: A4_PX_H },
  ];

  const loadImg = (src: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = src;
    });

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    onProgress?.(i + 1, entries.length, entry.title);
    if (entry.xmlText && entry.xmlText.trim()) {
      const host = document.createElement('div');
      host.style.position = 'fixed';
      host.style.left = '-99999px';
      host.style.top = '0';
      host.style.width = `${A4_PX_W - MARGIN_X * 2}px`;
      host.style.background = '#ffffff';
      document.body.appendChild(host);
      try {
        const meta = extractScoreHeaderMetadata(entry.xmlText, {
          title: entry.title,
          composer: entry.composer,
          bpm: entry.bpm,
        });
        const osmd = new OpenSheetMusicDisplay(host, {
          autoResize: false,
          drawTitle: false,
          drawSubtitle: false,
          drawComposer: false,
          drawLyricist: false,
          drawCredits: false,
          drawPartNames: true,
          drawMeasureNumbers: true,
          renderSingleHorizontalStaffline: false,
        });
        await osmd.load(stripOpeningMetronomeForDisplay(entry.xmlText));
        if (entry.transposeSemitones) {
          osmd.Sheet.Transpose = entry.transposeSemitones;
          osmd.updateGraphic();
        }
        osmd.render();
        const svg = host.querySelector('svg');
        if (svg) {
          const clone = svg.cloneNode(true) as SVGSVGElement;
          const vb = svg.viewBox?.baseVal;
          const rawW = vb && vb.width > 0 ? vb.width : svg.getBoundingClientRect().width || 1200;
          const rawH = vb && vb.height > 0 ? vb.height : svg.getBoundingClientRect().height || 1600;
          const targetW = A4_PX_W - MARGIN_X * 2;
          const targetH = Math.max(100, Math.round((rawH * targetW) / Math.max(1, rawW)));
          clone.setAttribute('width', String(targetW));
          clone.setAttribute('height', String(targetH));
          const svgStr = new XMLSerializer().serializeToString(clone);
          const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
          const svgUrl = URL.createObjectURL(svgBlob);
          try {
            const img = await loadImg(svgUrl);
            const srcCanvas = document.createElement('canvas');
            srcCanvas.width = targetW;
            srcCanvas.height = targetH;
            const sctx = srcCanvas.getContext('2d');
            if (sctx) {
              sctx.fillStyle = '#ffffff';
              sctx.fillRect(0, 0, targetW, targetH);
              sctx.drawImage(img, 0, 0, targetW, targetH);
              const firstAvailH = A4_PX_H - MARGIN_TOP_FIRST - MARGIN_BOTTOM;
              const nextAvailH = A4_PX_H - MARGIN_TOP_NEXT - MARGIN_BOTTOM;
              let y = 0;
              let first = true;
              while (y < targetH) {
                const avail = first ? firstAvailH : nextAvailH;
                const y1 = Math.min(targetH, y + avail);
                const pc = document.createElement('canvas');
                pc.width = A4_PX_W;
                pc.height = A4_PX_H;
                const pctx = pc.getContext('2d');
                if (pctx) {
                  pctx.fillStyle = '#ffffff';
                  pctx.fillRect(0, 0, A4_PX_W, A4_PX_H);
                  if (first) {
                    drawClassicalHeaderOnCanvas(pctx, {
                      title: meta.title || entry.title,
                      subtitle: entry.capo ? `Capo ${entry.capo}` : meta.subtitle,
                      composer: meta.composer,
                      tempoText: meta.tempoText || classicalTempoLabel(entry.bpm || meta.tempoBpm || 100),
                      bpm: entry.bpm || meta.tempoBpm || 100,
                    });
                  }
                  const sliceH = y1 - y;
                  pctx.drawImage(
                    srcCanvas,
                    0,
                    y,
                    targetW,
                    sliceH,
                    MARGIN_X,
                    first ? MARGIN_TOP_FIRST : MARGIN_TOP_NEXT,
                    targetW,
                    sliceH
                  );
                  drawPageFooter(pctx, pages.length + 1, entries.length + 1);
                  pages.push({
                    jpegBytes: canvasToJpegBytes(pc, 0.9),
                    width: A4_PX_W,
                    height: A4_PX_H,
                  });
                }
                y = y1;
                first = false;
              }
            }
          } finally {
            URL.revokeObjectURL(svgUrl);
          }
        }
      } finally {
        host.remove();
      }
    } else if (entry.imageDataUrls && entry.imageDataUrls.length > 0) {
      for (const imgUrl of entry.imageDataUrls) {
        try {
          const im = await loadImg(imgUrl);
          const pc = document.createElement('canvas');
          pc.width = A4_PX_W;
          pc.height = A4_PX_H;
          const pctx = pc.getContext('2d');
          if (!pctx) continue;
          pctx.fillStyle = '#ffffff';
          pctx.fillRect(0, 0, A4_PX_W, A4_PX_H);
          const maxW = A4_PX_W - 64;
          const maxH = A4_PX_H - 96;
          const scale = Math.min(maxW / im.naturalWidth, maxH / im.naturalHeight);
          const dw = im.naturalWidth * scale;
          const dh = im.naturalHeight * scale;
          pctx.drawImage(im, (A4_PX_W - dw) / 2, (A4_PX_H - dh) / 2, dw, dh);
          pages.push({
            jpegBytes: canvasToJpegBytes(pc, 0.88),
            width: A4_PX_W,
            height: A4_PX_H,
          });
        } catch {
          // skip unreadable page
        }
      }
    }
  }

  const pdfBytes = buildPdfFromJpegPages(pages);
  return new Blob(
    [pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength) as ArrayBuffer],
    { type: 'application/pdf' }
  );
}
