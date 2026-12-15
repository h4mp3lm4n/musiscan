import type { Point2D } from './perspectiveWarp';

export type SheetQuad = [Point2D, Point2D, Point2D, Point2D];

export interface SheetQuadResult {
  found: boolean;
  /** Normalized corners [TL, TR, BR, BL] */
  quad: SheetQuad;
  /** Normalized bounding box of the quad */
  rect: { x: number; y: number; w: number; h: number };
}

function fullFrameResult(): SheetQuadResult {
  return {
    found: false,
    quad: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ],
    rect: { x: 0, y: 0, w: 1, h: 1 },
  };
}

/** Separable grayscale max (dilate) / min (erode) filter. */
function morph(src: Uint8Array, w: number, h: number, r: number, isMax: boolean): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let v = isMax ? 0 : 255;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r);
      for (let ix = x0; ix <= x1; ix++) {
        const s = src[row + ix];
        if (isMax ? s > v : s < v) v = s;
      }
      tmp[row + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      let v = isMax ? 0 : 255;
      for (let iy = y0; iy <= y1; iy++) {
        const s = tmp[iy * w + x];
        if (isMax ? s > v : s < v) v = s;
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

/**
 * Detects the 4 corners of a bright sheet of paper against a darker background.
 * Thin dark ink (staff lines, notes) is removed by a grayscale closing first, then the paper region
 * connected to the image centre is flood-filled and its extreme corners are taken.
 * Works on any canvas size; ~240px for live preview, ~500px for capture-time refinement.
 */
export function detectSheetQuad(canvas: HTMLCanvasElement): SheetQuadResult {
  const w = canvas.width;
  const h = canvas.height;
  if (w < 40 || h < 40) return fullFrameResult();
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return fullFrameResult();

  const d = ctx.getImageData(0, 0, w, h).data;
  const lum = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < lum.length; i++, j += 4) {
    lum[i] = (0.2126 * d[j] + 0.7152 * d[j + 1] + 0.0722 * d[j + 2]) | 0;
  }

  const r = Math.max(1, Math.round(Math.min(w, h) / 150));
  const closed = morph(morph(lum, w, h, r, true), w, h, r, false);

  const centerSamples: number[] = [];
  const borderSamples: number[] = [];
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const v = closed[y * w + x];
      if (x >= w * 0.3 && x <= w * 0.7 && y >= h * 0.3 && y <= h * 0.7) {
        centerSamples.push(v);
      } else if (x < w * 0.06 || x > w * 0.94 || y < h * 0.06 || y > h * 0.94) {
        borderSamples.push(v);
      }
    }
  }
  if (centerSamples.length === 0 || borderSamples.length === 0) return fullFrameResult();
  centerSamples.sort((a, b) => a - b);
  borderSamples.sort((a, b) => a - b);
  const paperLum = centerSamples[Math.floor(centerSamples.length * 0.6)];
  const borderLum = borderSamples[Math.floor(borderSamples.length * 0.35)];
  if (paperLum - borderLum < 20) return fullFrameResult();
  const thresh = borderLum + (paperLum - borderLum) * 0.5;

  // Seed: paper pixel closest to the centre
  const cx = Math.floor(w / 2);
  const cy = Math.floor(h / 2);
  let seed = -1;
  const maxR = Math.floor(Math.min(w, h) * 0.2);
  for (let rad = 0; rad <= maxR && seed < 0; rad++) {
    for (let dy = -rad; dy <= rad && seed < 0; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== rad) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        if (closed[y * w + x] >= thresh) {
          seed = y * w + x;
          break;
        }
      }
    }
  }
  if (seed < 0) return fullFrameResult();

  // Flood fill (4-connected)
  const comp = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let qh = 0;
  let qt = 0;
  queue[qt++] = seed;
  comp[seed] = 1;
  let area = 0;
  let tl = seed;
  let br = seed;
  let tr = seed;
  let bl = seed;
  let minS = Infinity;
  let maxS = -Infinity;
  let minD = Infinity;
  let maxD = -Infinity;
  while (qh < qt) {
    const p = queue[qh++];
    area++;
    const x = p % w;
    const y = (p - x) / w;
    const s = x + y;
    const df = x - y;
    if (s < minS) {
      minS = s;
      tl = p;
    }
    if (s > maxS) {
      maxS = s;
      br = p;
    }
    if (df > maxD) {
      maxD = df;
      tr = p;
    }
    if (df < minD) {
      minD = df;
      bl = p;
    }
    if (x > 0 && !comp[p - 1] && closed[p - 1] >= thresh) {
      comp[p - 1] = 1;
      queue[qt++] = p - 1;
    }
    if (x < w - 1 && !comp[p + 1] && closed[p + 1] >= thresh) {
      comp[p + 1] = 1;
      queue[qt++] = p + 1;
    }
    if (y > 0 && !comp[p - w] && closed[p - w] >= thresh) {
      comp[p - w] = 1;
      queue[qt++] = p - w;
    }
    if (y < h - 1 && !comp[p + w] && closed[p + w] >= thresh) {
      comp[p + w] = 1;
      queue[qt++] = p + w;
    }
  }
  if (area < w * h * 0.18) return fullFrameResult();

  const toPt = (p: number) => ({ x: p % w, y: Math.floor(p / w) });
  const px = [toPt(tl), toPt(tr), toPt(br), toPt(bl)];

  // Convexity
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = px[i];
    const b = px[(i + 1) % 4];
    const c = px[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross === 0) continue;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return fullFrameResult();
  }

  // Shape plausibility: paper should fill its quad, sides reasonably long
  let quadArea = 0;
  for (let i = 0; i < 4; i++) {
    const a = px[i];
    const b = px[(i + 1) % 4];
    quadArea += a.x * b.y - b.x * a.y;
  }
  quadArea = Math.abs(quadArea) / 2;
  if (quadArea < w * h * 0.2) return fullFrameResult();
  const fill = area / quadArea;
  if (fill < 0.82 || fill > 1.1) return fullFrameResult();
  const minSide = Math.min(w, h) * 0.3;
  for (let i = 0; i < 4; i++) {
    const a = px[i];
    const b = px[(i + 1) % 4];
    if (Math.hypot(b.x - a.x, b.y - a.y) < minSide) return fullFrameResult();
  }

  // At least 2 sides must be real paper edges (not the frame border)
  const tolX = w * 0.015;
  const tolY = h * 0.015;
  const onBorder = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    (a.x <= tolX && b.x <= tolX) ||
    (a.x >= w - 1 - tolX && b.x >= w - 1 - tolX) ||
    (a.y <= tolY && b.y <= tolY) ||
    (a.y >= h - 1 - tolY && b.y >= h - 1 - tolY);
  let realEdges = 0;
  for (let i = 0; i < 4; i++) if (!onBorder(px[i], px[(i + 1) % 4])) realEdges++;
  if (realEdges < 2) return fullFrameResult();

  // Slight inset towards the centroid to avoid dark paper-edge slivers
  const mx = (px[0].x + px[1].x + px[2].x + px[3].x) / 4;
  const my = (px[0].y + px[1].y + px[2].y + px[3].y) / 4;
  const quad = px.map((p) => ({
    x: Math.max(0, Math.min(1, (p.x + (mx - p.x) * 0.012 + 0.5) / w)),
    y: Math.max(0, Math.min(1, (p.y + (my - p.y) * 0.012 + 0.5) / h)),
  })) as SheetQuad;

  const minX = Math.min(...quad.map((q) => q.x));
  const maxX = Math.max(...quad.map((q) => q.x));
  const minY = Math.min(...quad.map((q) => q.y));
  const maxY = Math.max(...quad.map((q) => q.y));
  return { found: true, quad, rect: { x: minX, y: minY, w: maxX - minX, h: maxY - minY } };
}

/** Backwards-compatible bounding-box variant. */
export function detectLiveSheetRect(canvas: HTMLCanvasElement): {
  found: boolean;
  rect: { x: number; y: number; w: number; h: number };
} {
  const res = detectSheetQuad(canvas);
  return { found: res.found, rect: res.rect };
}
