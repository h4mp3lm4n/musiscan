/**
 * Fine-grained page dewarping for photographed sheet music.
 *
 * Pass 1 (vertical displacement): staff lines must be horizontal. The image is split into many narrow
 * vertical strips; for dense, overlapping windows along y, the vertical shift between each pair of
 * ADJACENT strips is measured (small search range < half a staff-line spacing, so periodic staff
 * lines cannot alias onto the neighbouring line). Per window, the slopes are fitted with a robust
 * polynomial (outlier rejection) and integrated outwards from the centre strip. Windows without
 * staff content (gaps between systems, titles, margins) are interpolated from neighbouring windows
 * along y instead of being treated as "no warp", then the field is smoothed along y.
 *
 * Pass 2 (horizontal displacement): stems and barlines must be vertical. The same estimator runs
 * transposed on the y-corrected image (horizontal strips, windows along x) with stricter gating,
 * so it only acts where vertical structures clearly agree.
 *
 * Both fields are applied in one bilinear resampling step.
 */

type Axis = 'y' | 'x';

interface AxisField {
  centersA: Float32Array; // window centres along the profile axis
  centersB: Float32Array; // strip centres across the profile axis
  grid: Float32Array; // nA * nB displacement values in pixels
  nA: number;
  nB: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function boxMean(src: Float32Array, r: number): Float32Array {
  const n = src.length;
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + src[i];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - r);
    const b = Math.min(n, i + r + 1);
    out[i] = (pre[b] - pre[a]) / (b - a);
  }
  return out;
}

function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    const piv = M[c][c];
    for (let j = c; j <= n; j++) M[c][j] /= piv;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      if (f === 0) continue;
      for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
    }
  }
  return M.map((row) => row[n]);
}

function weightedPolyFit(xs: number[], ys: number[], ws: number[], deg: number): number[] | null {
  const m = deg + 1;
  const A = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  const b = new Array<number>(m).fill(0);
  const pw = new Array<number>(2 * deg + 1).fill(0);
  for (let i = 0; i < xs.length; i++) {
    const w = ws[i];
    if (w <= 0) continue;
    pw[0] = 1;
    for (let k = 1; k <= 2 * deg; k++) pw[k] = pw[k - 1] * xs[i];
    for (let r = 0; r < m; r++) {
      b[r] += w * pw[r] * ys[i];
      for (let c = 0; c < m; c++) A[r][c] += w * pw[r + c];
    }
  }
  for (let r = 0; r < m; r++) A[r][r] += 1e-6;
  return solveLinearSystem(A, b);
}

function polyEval(c: number[], x: number): number {
  let v = 0;
  for (let i = c.length - 1; i >= 0; i--) v = v * x + c[i];
  return v;
}

/** Weighted polynomial fit with one round of MAD-based outlier rejection. */
function robustPolyFit(xs: number[], ys: number[], ws: number[], deg: number): number[] | null {
  let coef = weightedPolyFit(xs, ys, ws, deg);
  if (!coef) return null;
  const res = xs.map((x, i) => Math.abs(ys[i] - polyEval(coef as number[], x)));
  const sorted = [...res].sort((a, b) => a - b);
  const mad = sorted[Math.floor(sorted.length / 2)] || 0;
  const lim = Math.max(0.75, 3 * mad);
  const ws2 = ws.map((w, i) => (res[i] > lim ? 0 : w));
  if (ws2.filter((w) => w > 0).length >= deg + 2) {
    const c2 = weightedPolyFit(xs, ys, ws2, deg);
    if (c2) coef = c2;
  }
  return coef;
}

/** Estimates the staff-line spacing (px) via autocorrelation of the central ink profile. */
function estimateStaffSpacing(lum: Uint8Array, w: number, h: number): number {
  const fallback = Math.max(6, Math.round(h / 110));
  const x0 = Math.floor(w * 0.3);
  const x1 = Math.ceil(w * 0.7);
  const prof = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    let c = 0;
    const row = y * w;
    for (let x = x0; x < x1; x += 2) {
      s += 255 - lum[row + x];
      c++;
    }
    prof[y] = s / Math.max(1, c);
  }
  const base = boxMean(prof, Math.max(8, Math.round(h / 60)));
  const hp = new Float32Array(h);
  let e0 = 0;
  for (let i = 0; i < h; i++) {
    hp[i] = prof[i] - base[i];
    e0 += hp[i] * hp[i];
  }
  if (e0 <= 1e-6) return fallback;

  const maxLag = Math.min(200, Math.floor(h / 12));
  if (maxLag < 6) return fallback;
  const ac = new Float32Array(maxLag + 2);
  for (let lag = 3; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = 0; i + lag < h; i++) s += hp[i] * hp[i + lag];
    ac[lag] = s / e0;
  }
  let globalMax = 0;
  const peaks: number[] = [];
  for (let lag = 4; lag <= maxLag; lag++) {
    if (ac[lag] > ac[lag - 1] && ac[lag] >= ac[lag + 1] && ac[lag] > 0.1) {
      peaks.push(lag);
      globalMax = Math.max(globalMax, ac[lag]);
    }
  }
  if (peaks.length === 0 || globalMax < 0.12) return fallback;
  const lag = peaks.find((p) => ac[p] >= 0.75 * globalMax) ?? peaks[0];
  return lag;
}

function estimateAxisField(
  lum: Uint8Array,
  w: number,
  h: number,
  axis: Axis,
  spacing: number,
  opts: { nccMin: number; maxOff: number }
): AxisField | null {
  const lenA = axis === 'y' ? h : w;
  const lenB = axis === 'y' ? w : h;
  const stripW =
    axis === 'y'
      ? clamp(Math.round(spacing * 3), 12, Math.max(12, Math.floor(w / 10)))
      : clamp(Math.round(spacing * 2), 10, Math.max(10, Math.floor(h / 12)));
  const nB = Math.floor(lenB / stripW);
  if (nB < 6) return null;

  // Strip ink profiles along the A axis
  const prof = Array.from({ length: nB }, () => new Float32Array(lenA));
  if (axis === 'y') {
    const kOfX = new Int32Array(w);
    for (let x = 0; x < w; x++) kOfX[x] = Math.floor(x / stripW);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const k = kOfX[x];
        if (k < nB) prof[k][y] += 255 - lum[row + x];
      }
    }
  } else {
    for (let y = 0; y < h; y++) {
      const k = Math.floor(y / stripW);
      if (k >= nB) break;
      const p = prof[k];
      const row = y * w;
      for (let x = 0; x < w; x++) p[x] += 255 - lum[row + x];
    }
  }
  const hpR = Math.max(3, Math.round(spacing));
  const hp = prof.map((p) => {
    for (let i = 0; i < p.length; i++) p[i] /= stripW;
    const base = boxMean(p, hpR);
    const out = new Float32Array(p.length);
    for (let i = 0; i < p.length; i++) out[i] = p[i] - base[i];
    return out;
  });

  const D = Math.max(2, Math.floor(spacing * (axis === 'y' ? 0.45 : 0.5)));
  const wl = axis === 'y' ? Math.max(24, Math.round(spacing * 4)) : Math.max(32, Math.round(spacing * 6));
  const step = wl;
  const centers: number[] = [];
  for (let c = wl + D; c + wl + D < lenA; c += step) centers.push(c);
  if (centers.length < 2) return null;

  const nA = centers.length;
  const grid = new Float32Array(nA * nB);
  const validRow = new Uint8Array(nA);
  const kc = Math.floor(nB / 2);
  const eMin = 6;
  const nccs = new Float32Array(2 * D + 1);
  const bNorm = (k: number) => (((k + 1) * stripW) / lenB) * 2 - 1;

  for (let r = 0; r < nA; r++) {
    const a0 = centers[r] - wl;
    const a1 = centers[r] + wl;
    const L = a1 - a0;
    const xs: number[] = [];
    const ys: number[] = [];
    const ws: number[] = [];

    for (let k = 0; k < nB - 1; k++) {
      const ref = hp[k];
      const cand = hp[k + 1];
      let er = 0;
      for (let i = a0; i < a1; i++) er += ref[i] * ref[i];
      if (er / L < eMin) continue;

      let best = -2;
      let bi = 0;
      for (let d = -D; d <= D; d++) {
        let dot = 0;
        let ec = 0;
        for (let i = a0; i < a1; i++) {
          const v = cand[i + d];
          dot += ref[i] * v;
          ec += v * v;
        }
        const ncc = ec > 0 ? dot / Math.sqrt(er * ec) : 0;
        nccs[d + D] = ncc;
        if (ncc > best) {
          best = ncc;
          bi = d + D;
        }
      }
      if (best < opts.nccMin || bi === 0 || bi === 2 * D) continue;
      const y0 = nccs[bi - 1];
      const y1 = nccs[bi];
      const y2 = nccs[bi + 1];
      const denom = y0 - 2 * y1 + y2;
      const sub = denom < 0 ? clamp((0.5 * (y0 - y2)) / denom, -0.5, 0.5) : 0;
      xs.push(bNorm(k));
      ys.push(bi - D + sub);
      ws.push(best);
    }

    const minPairs = Math.max(4, Math.round((nB - 1) * 0.3));
    if (xs.length < minPairs) continue;
    const coef = robustPolyFit(xs, ys, ws, Math.min(3, xs.length - 2));
    if (!coef) continue;

    // Evaluate only inside the measured range (linear offset extrapolation outside)
    const bMin = Math.min(...xs);
    const bMax = Math.max(...xs);
    const slopeAt = (k: number) => clamp(polyEval(coef, clamp(bNorm(k), bMin, bMax)), -D, D);

    const off = new Float32Array(nB);
    for (let k = kc; k < nB - 1; k++) off[k + 1] = off[k] + slopeAt(k);
    for (let k = kc - 1; k >= 0; k--) off[k] = off[k + 1] - slopeAt(k);
    for (let k = 0; k < nB; k++) grid[r * nB + k] = clamp(off[k], -opts.maxOff, opts.maxOff);
    validRow[r] = 1;
  }

  let validCount = 0;
  for (let r = 0; r < nA; r++) validCount += validRow[r];
  if (validCount < Math.max(2, Math.ceil(nA * 0.2))) return null;

  // Fill windows without content by interpolating along A (instead of forcing zero warp)
  for (let r = 0; r < nA; r++) {
    if (validRow[r]) continue;
    let p = r - 1;
    while (p >= 0 && !validRow[p]) p--;
    let q = r + 1;
    while (q < nA && !validRow[q]) q++;
    for (let k = 0; k < nB; k++) {
      if (p >= 0 && q < nA) {
        const t = (r - p) / (q - p);
        grid[r * nB + k] = grid[p * nB + k] * (1 - t) + grid[q * nB + k] * t;
      } else if (p >= 0) {
        grid[r * nB + k] = grid[p * nB + k];
      } else if (q < nA) {
        grid[r * nB + k] = grid[q * nB + k];
      }
    }
  }

  // Smooth along A (two [1 2 1]/4 passes)
  const col = new Float32Array(nA);
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < nB; k++) {
      for (let r = 0; r < nA; r++) col[r] = grid[r * nB + k];
      for (let r = 0; r < nA; r++) {
        const l = col[Math.max(0, r - 1)];
        const m = col[r];
        const rr = col[Math.min(nA - 1, r + 1)];
        grid[r * nB + k] = 0.25 * l + 0.5 * m + 0.25 * rr;
      }
    }
  }

  const centersA = new Float32Array(centers);
  const centersB = new Float32Array(nB);
  for (let k = 0; k < nB; k++) centersB[k] = k * stripW + stripW / 2;
  return { centersA, centersB, grid, nA, nB };
}

function interpIdx(centers: Float32Array, v: number): [number, number, number] {
  const n = centers.length;
  if (v <= centers[0]) return [0, 0, 0];
  if (v >= centers[n - 1]) return [n - 1, n - 1, 0];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (centers[m] <= v) lo = m;
    else hi = m;
  }
  return [lo, hi, (v - centers[lo]) / (centers[hi] - centers[lo])];
}

/** Returns a function giving the per-x displacement of one output row. */
function makeRowEvaluator(field: AxisField, axis: Axis, w: number): (y: number) => Float32Array {
  const { grid, nB, nA } = field;
  const vec = new Float32Array(axis === 'y' ? nB : nA);
  const centersX = axis === 'y' ? field.centersB : field.centersA;
  const i0 = new Int32Array(w);
  const i1 = new Int32Array(w);
  const tt = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const [a, b, t] = interpIdx(centersX, x);
    i0[x] = a;
    i1[x] = b;
    tt[x] = t;
  }
  const out = new Float32Array(w);
  return (y: number) => {
    if (axis === 'y') {
      const [r0, r1, t] = interpIdx(field.centersA, y);
      for (let k = 0; k < nB; k++) vec[k] = grid[r0 * nB + k] * (1 - t) + grid[r1 * nB + k] * t;
    } else {
      const [k0, k1, t] = interpIdx(field.centersB, y);
      for (let r = 0; r < nA; r++) vec[r] = grid[r * nB + k0] * (1 - t) + grid[r * nB + k1] * t;
    }
    for (let x = 0; x < w; x++) out[x] = vec[i0[x]] * (1 - tt[x]) + vec[i1[x]] * tt[x];
    return out;
  };
}

export function dewarpStaffLinesInPlace(canvas: HTMLCanvasElement): void {
  const w = canvas.width;
  const h = canvas.height;
  if (w < 120 || h < 120) return;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const srcImg = ctx.getImageData(0, 0, w, h);
  const src = srcImg.data;
  const lum = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < lum.length; i++, j += 4) {
    lum[i] = (0.2126 * src[j] + 0.7152 * src[j + 1] + 0.0722 * src[j + 2]) | 0;
  }

  const spacing = estimateStaffSpacing(lum, w, h);
  const fy = estimateAxisField(lum, w, h, 'y', spacing, {
    nccMin: 0.55,
    maxOff: Math.min(h * 0.05, spacing * 6),
  });

  // Estimate horizontal displacement on the vertically corrected luminance
  let lumY = lum;
  if (fy) {
    lumY = new Uint8Array(w * h);
    const ev = makeRowEvaluator(fy, 'y', w);
    for (let y = 0; y < h; y++) {
      const dy = ev(y);
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const sy = y + dy[x];
        const y0 = Math.floor(sy);
        if (y0 < 0 || y0 >= h - 1) {
          lumY[row + x] = 255;
        } else {
          const f = sy - y0;
          lumY[row + x] = (lum[y0 * w + x] * (1 - f) + lum[(y0 + 1) * w + x] * f) | 0;
        }
      }
    }
  }
  const fx = estimateAxisField(lumY, w, h, 'x', spacing, {
    nccMin: 0.6,
    maxOff: Math.min(w * 0.03, spacing * 3),
  });

  if (!fy && !fx) return;

  const dstImg = ctx.createImageData(w, h);
  const dst = dstImg.data;
  const evY = fy ? makeRowEvaluator(fy, 'y', w) : null;
  const evX = fx ? makeRowEvaluator(fx, 'x', w) : null;

  for (let y = 0; y < h; y++) {
    const dyRow = evY ? evY(y) : null;
    const dxRow = evX ? evX(y) : null;
    for (let x = 0; x < w; x++) {
      const sx = x + (dxRow ? dxRow[x] : 0);
      const xi = clamp(Math.round(sx), 0, w - 1);
      const sy = y + (dyRow ? dyRow[xi] : 0);
      const idx = (y * w + x) * 4;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) {
        dst[idx] = 255;
        dst[idx + 1] = 255;
        dst[idx + 2] = 255;
        dst[idx + 3] = 255;
        continue;
      }
      const fxw = sx - x0;
      const fyw = sy - y0;
      const w00 = (1 - fxw) * (1 - fyw);
      const w10 = fxw * (1 - fyw);
      const w01 = (1 - fxw) * fyw;
      const w11 = fxw * fyw;
      const i00 = (y0 * w + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + w * 4;
      const i11 = i01 + 4;
      dst[idx] = src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11;
      dst[idx + 1] = src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11;
      dst[idx + 2] = src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11;
      dst[idx + 3] = 255;
    }
  }

  ctx.putImageData(dstImg, 0, 0);
}
