import { warpPerspectiveBlob, type Point2D } from './perspectiveWarp';

export type CropMode = 'none' | 'rect' | 'quad';

export interface RectCrop {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  w: number; // normalized 0..1
  h: number; // normalized 0..1
}

export interface ImageEnhanceSettings {
  shadowRemoval: number; // 0..100
  contrast: number; // -30..100
  sharpen: number; // 0..100
  grayscale: boolean;
  dewarp?: boolean;
  rotateDeg?: 0 | 90 | 180 | 270;
  fineAngle?: number; // -10..10 degrees
}

export const DEFAULT_ENHANCE: ImageEnhanceSettings = {
  shadowRemoval: 0,
  contrast: 0,
  sharpen: 0,
  grayscale: false,
  dewarp: false,
  rotateDeg: 0,
  fineAngle: 0,
};

export const DEFAULT_QUAD_CORNERS: [Point2D, Point2D, Point2D, Point2D] = [
  { x: 0.06, y: 0.06 },
  { x: 0.94, y: 0.06 },
  { x: 0.94, y: 0.94 },
  { x: 0.06, y: 0.94 },
];

export const DEFAULT_RECT_CROP: RectCrop = {
  x: 0.04,
  y: 0.04,
  w: 0.92,
  h: 0.92,
};

const ENHANCE_STORAGE_KEY = 'musiscan_cam_enhance_v1';

export function loadSavedEnhanceSettings(): ImageEnhanceSettings {
  try {
    const raw = localStorage.getItem(ENHANCE_STORAGE_KEY);
    if (!raw) return DEFAULT_ENHANCE;
    const p = JSON.parse(raw) as Partial<ImageEnhanceSettings>;
    return {
      shadowRemoval: Math.max(0, Math.min(100, Number(p.shadowRemoval ?? 0) || 0)),
      contrast: Math.max(-30, Math.min(100, Number(p.contrast ?? 0) || 0)),
      sharpen: Math.max(0, Math.min(100, Number(p.sharpen ?? 0) || 0)),
      grayscale: !!p.grayscale,
      dewarp: !!p.dewarp,
      rotateDeg: 0,
      fineAngle: 0,
    };
  } catch {
    return DEFAULT_ENHANCE;
  }
}

export function saveEnhanceSettings(s: ImageEnhanceSettings): void {
  try {
    localStorage.setItem(ENHANCE_STORAGE_KEY, JSON.stringify(s));
  } catch {
    // ignore storage errors
  }
}

/** Fast separable 2D box blur over a small float luminance grid. */
function boxBlurGray(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const horiz = new Float32Array(w * h);
  const out = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let cnt = 0;
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      for (let ix = x0; ix <= x1; ix++) {
        sum += src[row + ix];
        cnt++;
      }
      horiz[row + x] = sum / Math.max(1, cnt);
    }
  }

  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let cnt = 0;
      for (let iy = y0; iy <= y1; iy++) {
        sum += horiz[iy * w + x];
        cnt++;
      }
      out[y * w + x] = sum / Math.max(1, cnt);
    }
  }

  return out;
}

/** Draws an ImageBitmap rotated by `rotateDeg + fineAngle` onto a white-backed canvas. */
export function drawRotatedBitmap(
  ctx: CanvasRenderingContext2D,
  bmp: ImageBitmap,
  targetW: number,
  targetH: number,
  drawW: number,
  drawH: number,
  rotateDeg: 0 | 90 | 180 | 270,
  fineAngle: number
): void {
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.translate(targetW / 2, targetH / 2);
  const totalRad = ((rotateDeg + fineAngle) * Math.PI) / 180;
  if (totalRad !== 0) {
    ctx.rotate(totalRad);
  }
  ctx.drawImage(bmp, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

/**
 * Flattens curved staves across bowed book folds or warped camera sheets by estimating vertical
 * cross-correlation drift across 12 horizontal columns in 8 vertical bands and resampling smoothly.
 */
export function dewarpStaffLinesInPlace(canvas: HTMLCanvasElement): void {
  const w = canvas.width;
  const h = canvas.height;
  if (w < 96 || h < 96) return;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const srcImg = ctx.getImageData(0, 0, w, h);
  const src = srcImg.data;
  const dstImg = ctx.createImageData(w, h);
  const dst = dstImg.data;

  const numCols = 12;
  const numBands = 8;
  const yStart = Math.floor(h * 0.06);
  const yEnd = Math.ceil(h * 0.94);
  const bandH = Math.max(24, (yEnd - yStart) / numBands);
  const colW = w / numCols;
  const maxShift = Math.max(6, Math.min(28, Math.round(h * 0.025)));

  // Ink map on downsampled stride 2 for fast correlation
  const inkRow = (x0: number, x1: number, y0: number, y1: number): Float32Array => {
    const len = Math.max(1, y1 - y0);
    const prof = new Float32Array(len);
    for (let y = y0; y < y1; y++) {
      let sum = 0;
      let cnt = 0;
      for (let x = x0; x < x1; x += 2) {
        const idx = (y * w + x) * 4;
        const lum = 0.2126 * src[idx] + 0.7152 * src[idx + 1] + 0.0722 * src[idx + 2];
        sum += Math.max(0, 225 - lum);
        cnt++;
      }
      prof[y - y0] = sum / Math.max(1, cnt);
    }
    return prof;
  };

  const shifts: number[][] = Array.from({ length: numBands }, () => new Array(numCols).fill(0));

  for (let b = 0; b < numBands; b++) {
    const by0 = Math.max(maxShift, Math.round(yStart + b * bandH));
    const by1 = Math.min(h - 1 - maxShift, Math.round(yStart + (b + 1) * bandH));
    if (by1 - by0 < 16) continue;

    // Reference profile from center columns (cols 4..7)
    const refX0 = Math.floor(4 * colW);
    const refX1 = Math.ceil(8 * colW);
    const refProf = inkRow(refX0, refX1, by0, by1);
    const refEnergy = refProf.reduce((acc, v) => acc + v * v, 0);
    if (refEnergy < 120) continue;

    for (let c = 0; c < numCols; c++) {
      const cx0 = Math.floor(c * colW);
      const cx1 = Math.ceil((c + 1) * colW);
      const extY0 = by0 - maxShift;
      const extY1 = by1 + maxShift;
      const extProf = inkRow(cx0, cx1, extY0, extY1);
      const extSum = extProf.reduce((acc, v) => acc + v, 0);
      if (extSum < (extY1 - extY0) * 1.2) continue;

      let bestDy = 0;
      let bestCorr = -1;
      for (let dy = -maxShift; dy <= maxShift; dy++) {
        let dot = 0;
        let colE = 0;
        const off = maxShift + dy;
        for (let i = 0; i < refProf.length; i++) {
          const val = extProf[off + i] ?? 0;
          dot += refProf[i] * val;
          colE += val * val;
        }
        const norm = dot / Math.sqrt(Math.max(1e-6, refEnergy * colE));
        if (norm > bestCorr) {
          bestCorr = norm;
          bestDy = dy;
        }
      }
      shifts[b][c] = bestCorr > 0.35 ? bestDy : 0;
    }

    // Smooth shifts horizontally across columns twice to remove step jitter
    for (let pass = 0; pass < 2; pass++) {
      const copy = [...shifts[b]];
      for (let c = 0; c < numCols; c++) {
        const l = copy[Math.max(0, c - 1)];
        const m = copy[c];
        const r = copy[Math.min(numCols - 1, c + 1)];
        shifts[b][c] = 0.25 * l + 0.5 * m + 0.25 * r;
      }
    }
  }

  // Bilinear resample with interpolated vertical displacement dy(x, y)
  for (let y = 0; y < h; y++) {
    const bf = ((y - yStart) / bandH) - 0.5;
    const b0 = Math.max(0, Math.min(numBands - 1, Math.floor(bf)));
    const b1 = Math.max(0, Math.min(numBands - 1, b0 + 1));
    const fb = Math.max(0, Math.min(1, bf - b0));

    for (let x = 0; x < w; x++) {
      const cf = x / colW - 0.5;
      const c0 = Math.max(0, Math.min(numCols - 1, Math.floor(cf)));
      const c1 = Math.max(0, Math.min(numCols - 1, c0 + 1));
      const fc = Math.max(0, Math.min(1, cf - c0));

      const s0 = shifts[b0][c0] * (1 - fc) + shifts[b0][c1] * fc;
      const s1 = shifts[b1][c0] * (1 - fc) + shifts[b1][c1] * fc;
      const dy = s0 * (1 - fb) + s1 * fb;

      const sy = y + dy;
      const idx = (y * w + x) * 4;
      const y0 = Math.floor(sy);
      if (y0 < 0 || y0 >= h - 1) {
        dst[idx] = 255;
        dst[idx + 1] = 255;
        dst[idx + 2] = 255;
        dst[idx + 3] = 255;
      } else {
        const fy = sy - y0;
        const i0 = (y0 * w + x) * 4;
        const i1 = i0 + w * 4;
        dst[idx] = Math.round(src[i0] * (1 - fy) + src[i1] * fy);
        dst[idx + 1] = Math.round(src[i0 + 1] * (1 - fy) + src[i1 + 1] * fy);
        dst[idx + 2] = Math.round(src[i0 + 2] * (1 - fy) + src[i1 + 2] * fy);
        dst[idx + 3] = 255;
      }
    }
  }

  ctx.putImageData(dstImg, 0, 0);
}

/**
 * Fast live sheet-bounds detector for camera preview auto-scan (< 8ms on 180px canvas).
 */
export function detectLiveSheetRect(canvas: HTMLCanvasElement): { found: boolean; rect: RectCrop } {
  const w = canvas.width;
  const h = canvas.height;
  if (w < 40 || h < 40) return { found: false, rect: DEFAULT_RECT_CROP };
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { found: false, rect: DEFAULT_RECT_CROP };

  const d = ctx.getImageData(0, 0, w, h).data;
  const lum = new Uint8Array(w * h);
  for (let i = 0; i < lum.length; i++) {
    const j = i * 4;
    lum[i] = Math.round(0.2126 * d[j] + 0.7152 * d[j + 1] + 0.0722 * d[j + 2]);
  }

  const centerSamples: number[] = [];
  const borderSamples: number[] = [];
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const v = lum[y * w + x];
      if (x >= w * 0.28 && x <= w * 0.72 && y >= h * 0.28 && y <= h * 0.72) {
        centerSamples.push(v);
      } else if (x < w * 0.07 || x > w * 0.93 || y < h * 0.07 || y > h * 0.93) {
        borderSamples.push(v);
      }
    }
  }
  centerSamples.sort((a, b) => a - b);
  borderSamples.sort((a, b) => a - b);
  const paperLum = centerSamples.length > 0 ? centerSamples[Math.floor(centerSamples.length * 0.65)] : 180;
  const borderLum = borderSamples.length > 0 ? borderSamples[Math.floor(borderSamples.length * 0.4)] : 90;

  if (paperLum - borderLum < 22) {
    return { found: false, rect: DEFAULT_RECT_CROP };
  }

  const thresh = borderLum + (paperLum - borderLum) * 0.48;
  const rowFrac = (y: number) => {
    let hit = 0;
    const x0 = Math.floor(w * 0.16);
    const x1 = Math.ceil(w * 0.84);
    for (let x = x0; x < x1; x++) if (lum[y * w + x] >= thresh) hit++;
    return hit / Math.max(1, x1 - x0);
  };
  const colFrac = (x: number, yt: number, yb: number) => {
    let hit = 0;
    for (let y = yt; y <= yb; y++) if (lum[y * w + x] >= thresh) hit++;
    return hit / Math.max(1, yb - yt + 1);
  };

  let top = 0;
  while (top < h - 1 && rowFrac(top) < 0.45) top++;
  let bot = h - 1;
  while (bot > top && rowFrac(bot) < 0.45) bot--;
  let left = 0;
  while (left < w - 1 && colFrac(left, top, bot) < 0.45) left++;
  let right = w - 1;
  while (right > left && colFrac(right, top, bot) < 0.45) right--;

  const rx = Math.max(0, left / w);
  const ry = Math.max(0, top / h);
  const rw = Math.min(1, (right + 1) / w) - rx;
  const rh = Math.min(1, (bot + 1) / h) - ry;

  let distinctEdges = 0;
  if (rx > 0.025) distinctEdges++;
  if (ry > 0.025) distinctEdges++;
  if (rx + rw < 0.975) distinctEdges++;
  if (ry + rh < 0.975) distinctEdges++;

  const found = rw >= 0.4 && rh >= 0.4 && rw <= 0.96 && rh <= 0.96 && distinctEdges >= 2;
  return { found, rect: { x: rx, y: ry, w: rw, h: rh } };
}

/**
 * Applies optional staff-line dewarping, per-channel RGB illumination flattening
 * (prevents yellow/warm color drift!), contrast stretch, grayscale, and Unsharp Mask sharpening.
 */
export function enhanceCanvasInPlace(
  canvas: HTMLCanvasElement,
  settings: ImageEnhanceSettings
): void {
  const { shadowRemoval, contrast, grayscale, dewarp } = settings;
  const sharpen = settings.sharpen ?? 0;
  if (shadowRemoval <= 0 && contrast === 0 && sharpen <= 0 && !grayscale && !dewarp) return;

  if (dewarp) {
    dewarpStaffLinesInPlace(canvas);
  }
  if (shadowRemoval <= 0 && contrast === 0 && sharpen <= 0 && !grayscale) return;

  const w = canvas.width;
  const h = canvas.height;
  if (w <= 0 || h <= 0) return;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const img = ctx.getImageData(0, 0, w, h);
  const data = img.data;

  let bgR: Float32Array | null = null;
  let bgG: Float32Array | null = null;
  let bgB: Float32Array | null = null;
  let bgW = 0;
  let bgH = 0;

  if (shadowRemoval > 0) {
    bgW = Math.min(96, Math.max(16, Math.round(w / 12)));
    bgH = Math.min(96, Math.max(16, Math.round((h * bgW) / w)));
    const smallCanvas = document.createElement('canvas');
    smallCanvas.width = bgW;
    smallCanvas.height = bgH;
    const sCtx = smallCanvas.getContext('2d');
    if (sCtx) {
      sCtx.drawImage(canvas, 0, 0, bgW, bgH);
      const sd = sCtx.getImageData(0, 0, bgW, bgH).data;
      const arrR = new Float32Array(bgW * bgH);
      const arrG = new Float32Array(bgW * bgH);
      const arrB = new Float32Array(bgW * bgH);
      for (let i = 0; i < arrR.length; i++) {
        const j = i * 4;
        arrR[i] = sd[j];
        arrG[i] = sd[j + 1];
        arrB[i] = sd[j + 2];
      }
      // Normalize R, G, and B channels independently so warm paper / indoor lighting never drifts yellow!
      bgR = boxBlurGray(boxBlurGray(arrR, bgW, bgH, 5), bgW, bgH, 5);
      bgG = boxBlurGray(boxBlurGray(arrG, bgW, bgH, 5), bgW, bgH, 5);
      bgB = boxBlurGray(boxBlurGray(arrB, bgW, bgH, 5), bgW, bgH, 5);
    }
  }

  const shadowStrength = shadowRemoval / 100;
  const factor = contrast >= 0 ? 1 + (contrast / 100) * 1.4 : Math.max(0.4, 1 + contrast / 100);
  const mid = shadowRemoval > 25 ? 148 : 128;
  const wpStart = 226;

  const liftPaper = (val: number): number => {
    if (shadowStrength <= 0 || val <= wpStart) return val;
    const t = Math.min(1, (val - wpStart) / (255 - wpStart));
    return val + (255 - val) * t * shadowStrength;
  };

  const bilerp = (arr: Float32Array, bx0: number, bx1: number, by0: number, by1: number, fx: number, fy: number) =>
    Math.max(
      28,
      arr[by0 * bgW + bx0] * (1 - fx) * (1 - fy) +
        arr[by0 * bgW + bx1] * fx * (1 - fy) +
        arr[by1 * bgW + bx0] * (1 - fx) * fy +
        arr[by1 * bgW + bx1] * fx * fy
    );

  for (let y = 0; y < h; y++) {
    const byF = bgR ? (y / Math.max(1, h - 1)) * (bgH - 1) : 0;
    const by0 = Math.floor(byF);
    const by1 = Math.min(bgH - 1, by0 + 1);
    const fy = byF - by0;

    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      let r = data[idx];
      let g = data[idx + 1];
      let b = data[idx + 2];

      if (bgR && bgG && bgB) {
        const bxF = (x / Math.max(1, w - 1)) * (bgW - 1);
        const bx0 = Math.floor(bxF);
        const bx1 = Math.min(bgW - 1, bx0 + 1);
        const fx = bxF - bx0;
        const nr = Math.min(255, (r / bilerp(bgR, bx0, bx1, by0, by1, fx, fy)) * 246);
        const ng = Math.min(255, (g / bilerp(bgG, bx0, bx1, by0, by1, fx, fy)) * 246);
        const nb = Math.min(255, (b / bilerp(bgB, bx0, bx1, by0, by1, fx, fy)) * 246);
        r = liftPaper(r * (1 - shadowStrength) + nr * shadowStrength);
        g = liftPaper(g * (1 - shadowStrength) + ng * shadowStrength);
        b = liftPaper(b * (1 - shadowStrength) + nb * shadowStrength);
      }

      if (contrast !== 0) {
        r = (r - mid) * factor + mid;
        g = (g - mid) * factor + mid;
        b = (b - mid) * factor + mid;
      }

      if (grayscale) {
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = lum;
        g = lum;
        b = lum;
      }

      data[idx] = Math.max(0, Math.min(255, Math.round(r)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }

  // Fast 4-neighbor Unsharp Mask for crisp staff lines & noteheads
  if (sharpen > 0 && w > 2 && h > 2) {
    const orig = new Uint8ClampedArray(data);
    const amt = (sharpen / 100) * 1.15;
    const rowBytes = w * 4;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) {
          const i = idx + c;
          const avg = (orig[i - 4] + orig[i + 4] + orig[i - rowBytes] + orig[i + rowBytes]) * 0.25;
          const val = orig[i] + amt * (orig[i] - avg);
          data[i] = val < 0 ? 0 : val > 255 ? 255 : Math.round(val);
        }
      }
    }
  }

  ctx.putImageData(img, 0, 0);
}

/**
 * Estimates sheet deskew angle (-8..+8 deg) by maximizing horizontal ink projection variance,
 * aligning horizontal staff lines accurately in < 15ms.
 */
export function estimateDeskewAngle(bmp: ImageBitmap, rotateDeg: 0 | 90 | 180 | 270): number {
  const maxDim = 380;
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const baseW = Math.max(48, Math.round(bmp.width * scale));
  const baseH = Math.max(48, Math.round(bmp.height * scale));
  const swap = rotateDeg === 90 || rotateDeg === 270;
  const w = swap ? baseH : baseW;
  const h = swap ? baseW : baseH;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 0;

  drawRotatedBitmap(ctx, bmp, w, h, baseW, baseH, rotateDeg, 0);
  const d = ctx.getImageData(0, 0, w, h).data;
  const ink = new Float32Array(w * h);
  for (let i = 0; i < ink.length; i++) {
    const j = i * 4;
    const lum = 0.2126 * d[j] + 0.7152 * d[j + 1] + 0.0722 * d[j + 2];
    ink[i] = Math.max(0, 230 - lum);
  }

  const x0 = Math.floor(w * 0.12);
  const x1 = Math.ceil(w * 0.88);
  const y0 = Math.floor(h * 0.12);
  const y1 = Math.ceil(h * 0.88);
  const cx = w * 0.5;
  const cy = h * 0.5;

  const scoreAngle = (deg: number): number => {
    const rad = (deg * Math.PI) / 180;
    const tan = Math.tan(rad);
    const bins = new Float32Array(h + 32);
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        const val = ink[y * w + x];
        if (val <= 15) continue;
        // Project rotated row coordinate using small-angle shear
        const py = Math.round(y + (x - cx) * tan + 16);
        if (py >= 0 && py < bins.length) {
          bins[py] += val;
        }
      }
    }
    let energy = 0;
    for (let i = 0; i < bins.length; i++) {
      energy += bins[i] * bins[i];
    }
    return energy;
  };

  let bestDeg = 0;
  let bestScore = -1;
  for (let deg = -8.0; deg <= 8.05; deg += 0.5) {
    const sc = scoreAngle(deg);
    if (sc > bestScore) {
      bestScore = sc;
      bestDeg = deg;
    }
  }

  let fineBest = bestDeg;
  for (let deg = bestDeg - 0.6; deg <= bestDeg + 0.65; deg += 0.1) {
    const sc = scoreAngle(deg);
    if (sc > bestScore) {
      bestScore = sc;
      fineBest = deg;
    }
  }

  // Since `y + (x - cx) * tan` sweeps clockwise when tan > 0, return opposite rotation to level
  const deskew = Math.round(-fineBest * 10) / 10;
  return Math.abs(deskew) < 0.2 ? 0 : Math.max(-10, Math.min(10, deskew));
}

/**
 * Estimates bright paper boundaries inside darker desk/table margins for 1-tap Auto-Rand crop.
 */
export function detectSheetBoundsRect(
  bmp: ImageBitmap,
  rotateDeg: 0 | 90 | 180 | 270
): RectCrop {
  const maxDim = 220;
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const baseW = Math.max(32, Math.round(bmp.width * scale));
  const baseH = Math.max(32, Math.round(bmp.height * scale));
  const swap = rotateDeg === 90 || rotateDeg === 270;
  const w = swap ? baseH : baseW;
  const h = swap ? baseW : baseH;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return DEFAULT_RECT_CROP;

  drawRotatedBitmap(ctx, bmp, w, h, baseW, baseH, rotateDeg, 0);
  const d = ctx.getImageData(0, 0, w, h).data;
  const lum = new Uint8Array(w * h);
  for (let i = 0; i < lum.length; i++) {
    const j = i * 4;
    lum[i] = Math.round(0.2126 * d[j] + 0.7152 * d[j + 1] + 0.0722 * d[j + 2]);
  }

  // Estimate paper luminance from central 50%
  const samples: number[] = [];
  for (let y = Math.floor(h * 0.25); y < Math.ceil(h * 0.75); y += 2) {
    for (let x = Math.floor(w * 0.25); x < Math.ceil(w * 0.75); x += 2) {
      samples.push(lum[y * w + x]);
    }
  }
  samples.sort((a, b) => a - b);
  const paperLum = samples.length > 0 ? samples[Math.floor(samples.length * 0.65)] : 210;
  const thresh = Math.max(95, paperLum - 38);

  const rowPaperFrac = (y: number) => {
    let bright = 0;
    const x0 = Math.floor(w * 0.15);
    const x1 = Math.ceil(w * 0.85);
    for (let x = x0; x < x1; x++) {
      if (lum[y * w + x] >= thresh) bright++;
    }
    return bright / Math.max(1, x1 - x0);
  };

  const colPaperFrac = (x: number, yTop: number, yBot: number) => {
    let bright = 0;
    for (let y = yTop; y <= yBot; y++) {
      if (lum[y * w + x] >= thresh) bright++;
    }
    return bright / Math.max(1, yBot - yTop + 1);
  };

  let top = 0;
  while (top < h - 1 && rowPaperFrac(top) < 0.5) top++;
  let bot = h - 1;
  while (bot > top && rowPaperFrac(bot) < 0.5) bot--;
  let left = 0;
  while (left < w - 1 && colPaperFrac(left, top, bot) < 0.5) left++;
  let right = w - 1;
  while (right > left && colPaperFrac(right, top, bot) < 0.5) right--;

  const x = Math.max(0, left / w - 0.008);
  const y = Math.max(0, top / h - 0.008);
  const r = Math.min(1, (right + 1) / w + 0.008);
  const b = Math.min(1, (bot + 1) / h + 0.008);
  const rw = r - x;
  const rh = b - y;

  if (rw < 0.45 || rh < 0.45) return DEFAULT_RECT_CROP;
  if (x < 0.02 && y < 0.02 && rw > 0.96 && rh > 0.96) return DEFAULT_RECT_CROP;
  return { x, y, w: rw, h: rh };
}

/** Rotates a Blob image in 90-degree steps and optional fine deskew angle at full resolution. */
export async function rotateBlobIfNeeded(
  blob: Blob,
  rotateDeg: 0 | 90 | 180 | 270,
  fineAngle = 0
): Promise<Blob> {
  if (rotateDeg === 0 && Math.abs(fineAngle) < 0.05) return blob;
  const bitmap = await createImageBitmap(blob);
  const bw = bitmap.width;
  const bh = bitmap.height;
  const swap = rotateDeg === 90 || rotateDeg === 270;
  const canvas = document.createElement('canvas');
  canvas.width = swap ? bh : bw;
  canvas.height = swap ? bw : bh;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    return blob;
  }
  drawRotatedBitmap(ctx, bitmap, canvas.width, canvas.height, bw, bh, rotateDeg, fineAngle);
  bitmap.close();

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Bilddrehung fehlgeschlagen.'))),
      'image/jpeg',
      0.94
    );
  });
}

/** Axis-aligned rectangular crop from normalized 0..1 coordinates. */
export async function cropRectBlob(imageBlob: Blob, rect: RectCrop): Promise<Blob> {
  const bitmap = await createImageBitmap(imageBlob);
  const bw = bitmap.width;
  const bh = bitmap.height;

  const sx = Math.max(0, Math.min(bw - 32, Math.round(rect.x * bw)));
  const sy = Math.max(0, Math.min(bh - 32, Math.round(rect.y * bh)));
  const sw = Math.max(32, Math.min(bw - sx, Math.round(rect.w * bw)));
  const sh = Math.max(32, Math.min(bh - sy, Math.round(rect.h * bh)));

  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D Kontext nicht verfügbar.');
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
  bitmap.close();

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Rechteck-Zuschnitt fehlgeschlagen.'))),
      'image/jpeg',
      0.94
    );
  });
}

/** Apply optional rotation/deskew, rectangle/4-point crop, and shadow/contrast/sharpen/grayscale. */
export async function processPageImageBlob(
  sourceBlob: Blob,
  opts: {
    cropMode: CropMode;
    rect: RectCrop;
    quad: [Point2D, Point2D, Point2D, Point2D];
    enhance: ImageEnhanceSettings;
  }
): Promise<Blob> {
  let working = await rotateBlobIfNeeded(
    sourceBlob,
    opts.enhance.rotateDeg ?? 0,
    opts.enhance.fineAngle ?? 0
  );
  if (opts.cropMode === 'rect') {
    working = await cropRectBlob(working, opts.rect);
  } else if (opts.cropMode === 'quad') {
    working = await warpPerspectiveBlob(working, opts.quad);
  }

  const { shadowRemoval, contrast, grayscale, dewarp } = opts.enhance;
  const sharpen = opts.enhance.sharpen ?? 0;
  if (shadowRemoval <= 0 && contrast === 0 && sharpen <= 0 && !grayscale && !dewarp) {
    return working;
  }

  const bitmap = await createImageBitmap(working);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    return working;
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  enhanceCanvasInPlace(canvas, opts.enhance);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Bildoptimierung fehlgeschlagen.'))),
      'image/jpeg',
      0.94
    );
  });
}
