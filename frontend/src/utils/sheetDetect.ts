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

/** Fits a 1D line through (u, v) samples with 1-pass residual outlier rejection. */
function fitLine1D(pts: Array<{ u: number; v: number }>): { a: number; b: number } | null {
  if (pts.length < 6) return null;
  const ols = (arr: Array<{ u: number; v: number }>) => {
    let su = 0;
    let sv = 0;
    for (const p of arr) {
      su += p.u;
      sv += p.v;
    }
    const mu = su / arr.length;
    const mv = sv / arr.length;
    let num = 0;
    let den = 0;
    for (const p of arr) {
      const du = p.u - mu;
      num += du * (p.v - mv);
      den += du * du;
    }
    if (den < 1e-6) return null;
    const a = num / den;
    const b = mv - a * mu;
    return { a, b };
  };

  const pass1 = ols(pts);
  if (!pass1) return null;
  const residuals = pts.map((p) => Math.abs(p.v - (pass1.a * p.u + pass1.b)));
  const sorted = [...residuals].sort((x, y) => x - y);
  const med = sorted[Math.floor(sorted.length * 0.5)] || 0;
  const cutoff = Math.max(2.0, med * 2.6);
  const inliers = pts.filter((_, i) => residuals[i] <= cutoff);
  return inliers.length >= 6 ? ols(inliers) ?? pass1 : pass1;
}

/**
 * Refines the 4 extreme corners by fitting straight lines along the middle 65% of each
 * side of the flood-filled paper mask and intersecting adjacent edges. Falls back to the
 * original extreme points if any edge is too short, non-convex, or shifts too far.
 */
function refineQuadFromMask(
  comp: Uint8Array,
  w: number,
  h: number,
  init: Point2D[]
): Point2D[] {
  const sampleEdge = (
    p0: Point2D,
    p1: Point2D,
    horizontal: boolean
  ): Array<{ u: number; v: number }> => {
    const out: Array<{ u: number; v: number }> = [];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy);
    if (len < 20) return out;
    // Outward unit normal pointing away from the quad center (approx clockwise TL->TR->BR->BL)
    const mx = (init[0].x + init[1].x + init[2].x + init[3].x) / 4;
    const my = (init[0].y + init[1].y + init[2].y + init[3].y) / 4;
    let nx = dy / len;
    let ny = -dx / len;
    const midX = (p0.x + p1.x) / 2;
    const midY = (p0.y + p1.y) / 2;
    if (nx * (midX - mx) + ny * (midY - my) < 0) {
      nx = -nx;
      ny = -ny;
    }

    const steps = Math.min(80, Math.max(16, Math.round(len * 0.65)));
    const searchRad = Math.max(6, Math.round(Math.min(w, h) * 0.08));
    const tol = 2;

    for (let i = 0; i <= steps; i++) {
      // Middle 65% avoids rounded corners and corner shadows
      const t = 0.175 + (i / steps) * 0.65;
      const bx = p0.x + dx * t;
      const by = p0.y + dy * t;
      let hitX = -1;
      let hitY = -1;
      // Search from outside inward to find the outer paper boundary pixel
      for (let d = searchRad; d >= -searchRad; d--) {
        const sx = Math.round(bx + nx * d);
        const sy = Math.round(by + ny * d);
        if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
        if (comp[sy * w + sx]) {
          // Ignore samples pinned right against the image frame border
          if (sx <= tol || sx >= w - 1 - tol || sy <= tol || sy >= h - 1 - tol) {
            hitX = -1;
          } else {
            hitX = sx;
            hitY = sy;
          }
          break;
        }
      }
      if (hitX >= 0) {
        out.push(horizontal ? { u: hitX, v: hitY } : { u: hitY, v: hitX });
      }
    }
    return out;
  };

  // Lines: top (y = a*x + b), right (x = a*y + b), bottom (y = a*x + b), left (x = a*y + b)
  const topLine = fitLine1D(sampleEdge(init[0], init[1], true));
  const rightLine = fitLine1D(sampleEdge(init[1], init[2], false));
  const bottomLine = fitLine1D(sampleEdge(init[2], init[3], true));
  const leftLine = fitLine1D(sampleEdge(init[3], init[0], false));

  if (!topLine && !rightLine && !bottomLine && !leftLine) return init;

  // Fallback to exact line through original extreme corners when an edge lies on frame border
  const exactHoriz = (p0: Point2D, p1: Point2D) => {
    const dx = p1.x - p0.x;
    const a = Math.abs(dx) < 1e-3 ? 0 : (p1.y - p0.y) / dx;
    return { a, b: p0.y - a * p0.x };
  };
  const exactVert = (p0: Point2D, p1: Point2D) => {
    const dy = p1.y - p0.y;
    const a = Math.abs(dy) < 1e-3 ? 0 : (p1.x - p0.x) / dy;
    return { a, b: p0.x - a * p0.y };
  };

  const tL = topLine ?? exactHoriz(init[0], init[1]);
  const rL = rightLine ?? exactVert(init[1], init[2]);
  const bL = bottomLine ?? exactHoriz(init[2], init[3]);
  const lL = leftLine ?? exactVert(init[3], init[0]);

  const intersectHV = (hLine: { a: number; b: number }, vLine: { a: number; b: number }): Point2D | null => {
    const denom = 1 - hLine.a * vLine.a;
    if (Math.abs(denom) < 0.05) return null;
    const y = (hLine.a * vLine.b + hLine.b) / denom;
    const x = vLine.a * y + vLine.b;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return {
      x: Math.max(0, Math.min(w - 1, x)),
      y: Math.max(0, Math.min(h - 1, y)),
    };
  };

  const tl = intersectHV(tL, lL);
  const tr = intersectHV(tL, rL);
  const br = intersectHV(bL, rL);
  const bl = intersectHV(bL, lL);
  if (!tl || !tr || !br || !bl) return init;

  const refined = [tl, tr, br, bl];
  const maxShift = Math.max(w, h) * 0.18;
  for (let i = 0; i < 4; i++) {
    if (Math.hypot(refined[i].x - init[i].x, refined[i].y - init[i].y) > maxShift) {
      return init;
    }
  }

  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = refined[i];
    const b = refined[(i + 1) % 4];
    const c = refined[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross === 0) continue;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return init;
  }

  return refined;
}

/**
 * Detects the 4 corners of a bright sheet of paper against a darker background.
 * Thin dark ink (staff lines, notes) is removed by a grayscale closing first, then the paper region
 * connected to the image centre is flood-filled, refined with 4 straight edge line fits, and intersected.
 * Works on any canvas size; ~240px for live preview, ~520px for capture-time & auto-crop refinement.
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
  const contrast = paperLum - borderLum;
  if (contrast < 15) return fullFrameResult();

  const tryThreshold = (thresh: number): { comp: Uint8Array; px: Point2D[] } | null => {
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
    if (seed < 0) return null;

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
    if (area < w * h * 0.16) return null;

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
      else if (s !== sign) return null;
    }

    // Shape plausibility: paper should fill its quad, sides reasonably long
    let quadArea = 0;
    for (let i = 0; i < 4; i++) {
      const a = px[i];
      const b = px[(i + 1) % 4];
      quadArea += a.x * b.y - b.x * a.y;
    }
    quadArea = Math.abs(quadArea) / 2;
    if (quadArea < w * h * 0.18) return null;
    const fill = area / quadArea;
    if (fill < 0.8 || fill > 1.12) return null;
    const minSide = Math.min(w, h) * 0.28;
    for (let i = 0; i < 4; i++) {
      const a = px[i];
      const b = px[(i + 1) % 4];
      if (Math.hypot(b.x - a.x, b.y - a.y) < minSide) return null;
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
    if (realEdges < 2) return null;

    return { comp, px };
  };

  let hit: { comp: Uint8Array; px: Point2D[] } | null = null;
  for (const frac of [0.5, 0.42, 0.58]) {
    hit = tryThreshold(borderLum + contrast * frac);
    if (hit) break;
  }
  if (!hit) return fullFrameResult();

  const px = refineQuadFromMask(hit.comp, w, h, hit.px);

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

/**
 * Convenience wrapper that scales an ImageBitmap (respecting 90-degree rotation)
 * to ~520px and runs 4-corner perspective sheet detection.
 */
export function detectSheetQuadFromBitmap(
  bmp: ImageBitmap,
  rotateDeg: 0 | 90 | 180 | 270 = 0
): SheetQuadResult {
  const maxDim = 520;
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const baseW = Math.max(40, Math.round(bmp.width * scale));
  const baseH = Math.max(40, Math.round(bmp.height * scale));
  const swap = rotateDeg === 90 || rotateDeg === 270;
  const w = swap ? baseH : baseW;
  const h = swap ? baseW : baseH;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return fullFrameResult();

  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.translate(w / 2, h / 2);
  if (rotateDeg !== 0) ctx.rotate((rotateDeg * Math.PI) / 180);
  ctx.drawImage(bmp, -baseW / 2, -baseH / 2, baseW, baseH);
  ctx.restore();

  return detectSheetQuad(canvas);
}

/** Backwards-compatible bounding-box variant. */
export function detectLiveSheetRect(canvas: HTMLCanvasElement): {
  found: boolean;
  rect: { x: number; y: number; w: number; h: number };
} {
  const res = detectSheetQuad(canvas);
  return { found: res.found, rect: res.rect };
}
