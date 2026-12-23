import homusModelRaw from '../data/homus_stroke_model_v1.json';

export type HomusClass =
  | 'Whole-Note'
  | 'Half-Note'
  | 'Quarter-Note'
  | 'Eighth-Note'
  | 'Sixteenth-Note'
  | 'Thirty-Two-Note'
  | 'Whole-Half-Rest'
  | 'Quarter-Rest'
  | 'Eighth-Rest'
  | 'Sixteenth-Rest'
  | 'Thirty-Two-Rest'
  | 'Sharp'
  | 'Flat'
  | 'Natural'
  | 'Double-Sharp'
  | 'G-Clef'
  | 'F-Clef'
  | 'C-Clef'
  | 'Dot'
  | 'Barline'
  | 'Common-Time'
  | 'Cut-Time'
  | '3-4-Time'
  | '4-4-Time';

export interface HomusPrediction {
  label: HomusClass;
  confidence: number;
  top3: Array<{ label: HomusClass; confidence: number }>;
}

interface QuantizedTensor {
  shape: number[];
  scale: number;
  q: number[];
}

interface HomusModelJson {
  version: number;
  num_pts: number;
  classes: string[];
  val_top1: number;
  weights: {
    conv1_w: QuantizedTensor;
    conv1_b: number[];
    conv2_w: QuantizedTensor;
    conv2_b: number[];
    fc_glob_w: QuantizedTensor;
    fc_glob_b: number[];
    fc1_w: QuantizedTensor;
    fc1_b: number[];
    fc2_w: QuantizedTensor;
    fc2_b: number[];
  };
}

interface LoadedWeights {
  numPts: number;
  classes: HomusClass[];
  conv1W: Float32Array;
  conv1B: Float32Array;
  conv2W: Float32Array;
  conv2B: Float32Array;
  fcGlobW: Float32Array;
  fcGlobB: Float32Array;
  fc1W: Float32Array;
  fc1B: Float32Array;
  fc2W: Float32Array;
  fc2B: Float32Array;
}

let cachedWeights: LoadedWeights | null = null;

function dequantize(t: QuantizedTensor): Float32Array {
  const out = new Float32Array(t.q.length);
  const s = t.scale;
  for (let i = 0; i < t.q.length; i++) {
    out[i] = t.q[i] * s;
  }
  return out;
}

function getWeights(): LoadedWeights {
  if (cachedWeights) return cachedWeights;
  const raw = homusModelRaw as HomusModelJson;
  cachedWeights = {
    numPts: raw.num_pts,
    classes: raw.classes as HomusClass[],
    conv1W: dequantize(raw.weights.conv1_w),
    conv1B: Float32Array.from(raw.weights.conv1_b),
    conv2W: dequantize(raw.weights.conv2_w),
    conv2B: Float32Array.from(raw.weights.conv2_b),
    fcGlobW: dequantize(raw.weights.fc_glob_w),
    fcGlobB: Float32Array.from(raw.weights.fc_glob_b),
    fc1W: dequantize(raw.weights.fc1_w),
    fc1B: Float32Array.from(raw.weights.fc1_b),
    fc2W: dequantize(raw.weights.fc2_w),
    fc2B: Float32Array.from(raw.weights.fc2_b),
  };
  return cachedWeights;
}

/**
 * Deterministic feature extractor mirroring `train_homus_classifier.py::extract_features` 1-to-1.
 * Returns `seq` as row-major `[5, numPts]` and `glob` as `[12]`.
 */
export function extractHomusFeatures(
  strokes: Array<Array<{ x: number; y: number }>>,
  numPts = 32
): { seq: Float32Array; glob: Float32Array } | null {
  const cleanStrokes = strokes.filter((s) => s.length >= 1);
  if (cleanStrokes.length === 0) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const st of cleanStrokes) {
    for (const p of st) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const w = Math.max(1e-4, maxX - minX);
  const h = Math.max(1e-4, maxY - minY);
  const scale = Math.max(w, h);
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;

  const ptsNormX: number[] = [];
  const ptsNormY: number[] = [];
  const starts: number[] = [];
  for (const st of cleanStrokes) {
    for (let pi = 0; pi < st.length; pi++) {
      ptsNormX.push(((st[pi].x - cx) * 2.0) / scale);
      ptsNormY.push(((st[pi].y - cy) * 2.0) / scale);
      starts.push(pi === 0 ? 1.0 : 0.0);
    }
  }
  const nPts = ptsNormX.length;
  if (nPts === 0) return null;

  let totalLen = 0.0;
  const cum = new Float64Array(nPts);
  for (let i = 1; i < nPts; i++) {
    const d =
      starts[i] > 0.5
        ? 0.0
        : Math.hypot(ptsNormX[i] - ptsNormX[i - 1], ptsNormY[i] - ptsNormY[i - 1]);
    totalLen += d;
    cum[i] = totalLen;
  }

  const seq = new Float32Array(5 * numPts);
  if (totalLen < 1e-5 || nPts === 1) {
    for (let k = 0; k < numPts; k++) {
      seq[k] = ptsNormX[0];
      seq[numPts + k] = ptsNormY[0];
    }
    seq[4 * numPts] = 1.0;
  } else {
    let j = 0;
    for (let k = 0; k < numPts; k++) {
      const target = (k / (numPts - 1)) * totalLen;
      while (j < nPts - 2 && cum[j + 1] < target) {
        j++;
      }
      const seg = cum[j + 1] - cum[j];
      let x = ptsNormX[j];
      let y = ptsNormY[j];
      if (seg > 1e-6 && starts[j + 1] < 0.5) {
        const t = Math.max(0.0, Math.min(1.0, (target - cum[j]) / seg));
        x = ptsNormX[j] + t * (ptsNormX[j + 1] - ptsNormX[j]);
        y = ptsNormY[j] + t * (ptsNormY[j + 1] - ptsNormY[j]);
      }
      seq[k] = x;
      seq[numPts + k] = y;
    }

    // Mark resampled stroke-start indices
    seq[4 * numPts] = 1.0;
    for (let i = 1; i < nPts; i++) {
      if (starts[i] > 0.5) {
        const idx = Math.max(
          0,
          Math.min(numPts - 1, Math.round((cum[i] / totalLen) * (numPts - 1)))
        );
        seq[4 * numPts + idx] = 1.0;
      }
    }

    // Unit tangent direction (dx, dy)
    for (let k = 0; k < numPts; k++) {
      const prevK = Math.max(0, k - 1);
      const nextK = Math.min(numPts - 1, k + 1);
      const dx = seq[nextK] - seq[prevK];
      const dy = seq[numPts + nextK] - seq[numPts + prevK];
      const dn = Math.hypot(dx, dy);
      if (dn > 1e-5) {
        seq[2 * numPts + k] = dx / dn;
        seq[3 * numPts + k] = dy / dn;
      }
    }
  }

  const aspect = Math.min(4.0, w / h);
  const logAspect = Math.max(-2.5, Math.min(2.5, Math.log(Math.max(1e-3, w / h))));
  const strokeCnt = Math.min(1.0, cleanStrokes.length / 6.0);
  const closedness =
    Math.hypot(ptsNormX[nPts - 1] - ptsNormX[0], ptsNormY[nPts - 1] - ptsNormY[0]) * 0.5;
  const pathNorm = Math.min(4.0, totalLen / 6.0);

  const countRev = (offset: number): number => {
    let rev = 0;
    let ld = 0;
    let anc = seq[offset];
    for (let k = 1; k < numPts; k++) {
      const delta = seq[offset + k] - anc;
      if (Math.abs(delta) >= 0.14) {
        const d = delta > 0 ? 1 : -1;
        if (ld !== 0 && d !== ld) rev++;
        ld = d;
        anc = seq[offset + k];
      }
    }
    return Math.min(1.0, rev / 8.0);
  };

  const xRev = countRev(0);
  const yRev = countRev(numPts);

  let meanX = 0;
  let meanY = 0;
  for (let k = 0; k < numPts; k++) {
    meanX += seq[k];
    meanY += seq[numPts + k];
  }
  meanX /= numPts;
  meanY /= numPts;
  let varSum = 0;
  for (let k = 0; k < numPts; k++) {
    const dx = seq[k] - meanX;
    const dy = seq[numPts + k] - meanY;
    varSum += dx * dx + dy * dy;
  }
  const spread = Math.sqrt(varSum / numPts);

  const glob = new Float32Array([
    aspect * 0.5,
    logAspect * 0.5,
    strokeCnt,
    Math.min(1.5, closedness),
    pathNorm * 0.5,
    xRev,
    yRev,
    ptsNormX[0],
    ptsNormY[0],
    ptsNormX[nPts - 1],
    ptsNormY[nPts - 1],
    spread,
  ]);
  return { seq, glob };
}

function conv1dRelu(
  input: Float32Array,
  inCh: number,
  inLen: number,
  weight: Float32Array,
  bias: Float32Array,
  outCh: number,
  kSize: number,
  pad: number
): Float32Array {
  const out = new Float32Array(outCh * inLen);
  const wkStride = inCh * kSize;
  for (let oc = 0; oc < outCh; oc++) {
    const b = bias[oc];
    const wBase = oc * wkStride;
    const outBase = oc * inLen;
    for (let t = 0; t < inLen; t++) {
      let acc = b;
      for (let ic = 0; ic < inCh; ic++) {
        const inBase = ic * inLen;
        const wcBase = wBase + ic * kSize;
        for (let k = 0; k < kSize; k++) {
          const it = t + k - pad;
          if (it >= 0 && it < inLen) {
            acc += input[inBase + it] * weight[wcBase + k];
          }
        }
      }
      out[outBase + t] = acc > 0 ? acc : 0;
    }
  }
  return out;
}

function maxPool1d2(input: Float32Array, ch: number, inLen: number): Float32Array {
  const outLen = Math.floor(inLen / 2);
  const out = new Float32Array(ch * outLen);
  for (let c = 0; c < ch; c++) {
    const ib = c * inLen;
    const ob = c * outLen;
    for (let t = 0; t < outLen; t++) {
      const a = input[ib + t * 2];
      const b = input[ib + t * 2 + 1];
      out[ob + t] = a >= b ? a : b;
    }
  }
  return out;
}

function linear(
  input: Float32Array,
  weight: Float32Array,
  bias: Float32Array,
  outDim: number,
  inDim: number,
  relu: boolean
): Float32Array {
  const out = new Float32Array(outDim);
  for (let o = 0; o < outDim; o++) {
    let acc = bias[o];
    const wb = o * inDim;
    for (let i = 0; i < inDim; i++) {
      acc += input[i] * weight[wb + i];
    }
    out[o] = relu ? (acc > 0 ? acc : 0) : acc;
  }
  return out;
}

export function forwardHomusLogits(
  seq: Float32Array,
  glob: Float32Array
): { logits: Float32Array; classes: HomusClass[] } {
  const W = getWeights();
  const c1 = conv1dRelu(seq, 5, W.numPts, W.conv1W, W.conv1B, 32, 5, 2);
  const p1 = maxPool1d2(c1, 32, W.numPts);
  const p1Len = Math.floor(W.numPts / 2);
  const c2 = conv1dRelu(p1, 32, p1Len, W.conv2W, W.conv2B, 48, 3, 1);

  const g = linear(glob, W.fcGlobW, W.fcGlobB, 24, 12, true);
  const hIn = new Float32Array(48 * 2 + 24);
  for (let c = 0; c < 48; c++) {
    const base = c * p1Len;
    let sum = 0;
    let mx = -Infinity;
    for (let t = 0; t < p1Len; t++) {
      const v = c2[base + t];
      sum += v;
      if (v > mx) mx = v;
    }
    hIn[c] = sum / p1Len;
    hIn[48 + c] = mx;
  }
  hIn.set(g, 96);

  const h = linear(hIn, W.fc1W, W.fc1B, 96, 120, true);
  const logits = linear(h, W.fc2W, W.fc2B, W.classes.length, 96, false);
  return { logits, classes: W.classes };
}

/**
 * Classifies a cluster of online pen strokes into one of 24 musical symbol classes
 * in `< 1 ms` with zero runtime dependencies (Android, iOS, Windows, and PWA).
 */
export function classifyHomusCluster(
  strokes: Array<Array<{ x: number; y: number }>>
): HomusPrediction | null {
  const feats = extractHomusFeatures(strokes, getWeights().numPts);
  if (!feats) return null;
  const { logits, classes } = forwardHomusLogits(feats.seq, feats.glob);

  let maxLogit = -Infinity;
  for (let i = 0; i < logits.length; i++) {
    if (logits[i] > maxLogit) maxLogit = logits[i];
  }
  const probs = new Float32Array(logits.length);
  let sumExp = 0;
  for (let i = 0; i < logits.length; i++) {
    const e = Math.exp(logits[i] - maxLogit);
    probs[i] = e;
    sumExp += e;
  }
  const ranked: Array<{ label: HomusClass; confidence: number }> = [];
  for (let i = 0; i < classes.length; i++) {
    ranked.push({ label: classes[i], confidence: probs[i] / Math.max(1e-9, sumExp) });
  }
  ranked.sort((a, b) => b.confidence - a.confidence);
  return {
    label: ranked[0].label,
    confidence: ranked[0].confidence,
    top3: ranked.slice(0, 3),
  };
}
