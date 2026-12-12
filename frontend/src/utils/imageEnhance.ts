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
  grayscale: boolean;
}

export const DEFAULT_ENHANCE: ImageEnhanceSettings = {
  shadowRemoval: 0,
  contrast: 0,
  grayscale: false,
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
      grayscale: !!p.grayscale,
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

/**
 * Applies fast division-based illumination flattening (shadow removal), contrast stretch,
 * and optional grayscale directly onto a 2D canvas without relying on WebView CSS filters.
 */
export function enhanceCanvasInPlace(
  canvas: HTMLCanvasElement,
  settings: ImageEnhanceSettings
): void {
  const { shadowRemoval, contrast, grayscale } = settings;
  if (shadowRemoval <= 0 && contrast === 0 && !grayscale) return;

  const w = canvas.width;
  const h = canvas.height;
  if (w <= 0 || h <= 0) return;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const img = ctx.getImageData(0, 0, w, h);
  const data = img.data;

  let bgMap: Float32Array | null = null;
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
      const lum = new Float32Array(bgW * bgH);
      for (let i = 0; i < lum.length; i++) {
        const j = i * 4;
        lum[i] = 0.2126 * sd[j] + 0.7152 * sd[j + 1] + 0.0722 * sd[j + 2];
      }
      // Two passes of box blur approximate a smooth Gaussian paper illumination field
      bgMap = boxBlurGray(boxBlurGray(lum, bgW, bgH, 5), bgW, bgH, 5);
    }
  }

  const shadowStrength = shadowRemoval / 100;
  const factor = contrast >= 0 ? 1 + (contrast / 100) * 1.4 : Math.max(0.4, 1 + contrast / 100);
  const mid = shadowRemoval > 25 ? 148 : 128;

  for (let y = 0; y < h; y++) {
    const byF = bgMap ? (y / Math.max(1, h - 1)) * (bgH - 1) : 0;
    const by0 = Math.floor(byF);
    const by1 = Math.min(bgH - 1, by0 + 1);
    const fy = byF - by0;

    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      let r = data[idx];
      let g = data[idx + 1];
      let b = data[idx + 2];

      if (bgMap) {
        const bxF = (x / Math.max(1, w - 1)) * (bgW - 1);
        const bx0 = Math.floor(bxF);
        const bx1 = Math.min(bgW - 1, bx0 + 1);
        const fx = bxF - bx0;
        const v00 = bgMap[by0 * bgW + bx0];
        const v10 = bgMap[by0 * bgW + bx1];
        const v01 = bgMap[by1 * bgW + bx0];
        const v11 = bgMap[by1 * bgW + bx1];
        const bgVal = Math.max(
          28,
          v00 * (1 - fx) * (1 - fy) +
            v10 * fx * (1 - fy) +
            v01 * (1 - fx) * fy +
            v11 * fx * fy
        );
        const nr = Math.min(255, (r / bgVal) * 246);
        const ng = Math.min(255, (g / bgVal) * 246);
        const nb = Math.min(255, (b / bgVal) * 246);
        r = r * (1 - shadowStrength) + nr * shadowStrength;
        g = g * (1 - shadowStrength) + ng * shadowStrength;
        b = b * (1 - shadowStrength) + nb * shadowStrength;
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

  ctx.putImageData(img, 0, 0);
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

/** Apply optional rectangle/4-point crop followed by shadow removal / contrast / grayscale. */
export async function processPageImageBlob(
  sourceBlob: Blob,
  opts: {
    cropMode: CropMode;
    rect: RectCrop;
    quad: [Point2D, Point2D, Point2D, Point2D];
    enhance: ImageEnhanceSettings;
  }
): Promise<Blob> {
  let working = sourceBlob;
  if (opts.cropMode === 'rect') {
    working = await cropRectBlob(sourceBlob, opts.rect);
  } else if (opts.cropMode === 'quad') {
    working = await warpPerspectiveBlob(sourceBlob, opts.quad);
  }

  const { shadowRemoval, contrast, grayscale } = opts.enhance;
  if (shadowRemoval <= 0 && contrast === 0 && !grayscale) {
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
