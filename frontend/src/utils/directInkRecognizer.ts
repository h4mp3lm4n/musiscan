import type {
  EditorAccidental,
  EditorDuration,
  NoteTarget,
} from './musicXmlEditor';
import {
  findNearestNoteHit,
  findNotesInMarquee,
  resolvePointerPlacement,
  staffYToPitch,
  type MeasureStaffGeometry,
  type RenderedNoteHit,
  type ScoreGeometryMap,
} from './scoreGeometry';
import { classifyHomusCluster } from './homusClassifier';

export interface InkPoint {
  x: number;
  y: number;
  t?: number;
  p?: number;
}

export type InkStroke = InkPoint[];

export interface DirectInkInsertAction {
  kind: 'insert';
  measureNumber: number;
  staff: number;
  placementKind: 'chord' | 'single';
  step: string;
  octave: number;
  alter: EditorAccidental;
  durationType: EditorDuration;
  dotted: boolean;
  isRest: boolean;
  isGrace?: boolean;
  isTriplet?: boolean;
  beamGroupId?: number;
  hasOwnStem?: boolean;
  chordTargetNoteIndex?: number;
  atNoteIndex?: number;
  targetBeatOffset?: number;
  x: number;
  y: number;
  confidence: number;
  label: string;
}

export interface DirectInkChordAction {
  kind: 'chord';
  measureNumber: number;
  staff: number;
  notes: Array<{
    step: string;
    octave: number;
    alter: EditorAccidental;
    y: number;
  }>;
  durationType: EditorDuration;
  dotted: boolean;
  isTriplet?: boolean;
  beamGroupId?: number;
  hasOwnStem?: boolean;
  chordTargetNoteIndex?: number;
  atNoteIndex?: number;
  targetBeatOffset?: number;
  x: number;
  y: number;
  confidence: number;
  label: string;
}

export interface DirectInkDeleteAction {
  kind: 'delete';
  targets: NoteTarget[];
  modifier?: 'dot' | 'accidental' | 'beam';
  x: number;
  y: number;
  confidence: number;
  label: string;
}

export interface DirectInkSlurAction {
  kind: 'slur';
  from: NoteTarget;
  to: NoteTarget;
  x: number;
  y: number;
  confidence: number;
  label: string;
}

export interface DirectInkAccidentalAction {
  kind: 'accidental';
  target: NoteTarget;
  alter: EditorAccidental;
  x: number;
  y: number;
  confidence: number;
  label: string;
}

export interface DirectInkDotAction {
  kind: 'dot';
  target: NoteTarget;
  x: number;
  y: number;
  confidence: number;
  label: string;
}

export interface DirectInkBeamAction {
  kind: 'beam';
  targets: NoteTarget[];
  durationType: 'eighth' | '16th' | '32nd';
  isTriplet: boolean;
  x: number;
  y: number;
  confidence: number;
  label: string;
}

export interface DirectInkHairpinAction {
  kind: 'hairpin';
  hairpinType: 'crescendo' | 'diminuendo';
  startMeasure: number;
  endMeasure: number;
  staff: number;
  x: number;
  y: number;
  confidence: number;
  label: string;
}

export interface DirectInkArticulationAction {
  kind: 'articulation';
  target: NoteTarget;
  articulation: 'staccato' | 'accent' | 'tenuto';
  x: number;
  y: number;
  confidence: number;
  label: string;
}

export interface DirectInkBarlineAction {
  kind: 'barline';
  measureNumber: number;
  x: number;
  y: number;
  confidence: number;
  label: string;
}

export type DirectInkAction =
  | DirectInkInsertAction
  | DirectInkChordAction
  | DirectInkDeleteAction
  | DirectInkSlurAction
  | DirectInkAccidentalAction
  | DirectInkDotAction
  | DirectInkArticulationAction
  | DirectInkBeamAction
  | DirectInkHairpinAction
  | DirectInkBarlineAction;

interface StrokeMetrics {
  index: number;
  points: InkStroke;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
  pathLen: number;
  start: InkPoint;
  end: InkPoint;
  startEndDist: number;
  aspect: number;
  xReversals: number;
  yReversals: number;
  tStart: number;
  tEnd: number;
  maxArcSagitta: number;
  interiorDensity: number;
}

const DURATION_GLYPH: Record<EditorDuration, string> = {
  whole: '𝅝',
  half: '𝅗𝅥',
  quarter: '♩',
  eighth: '♪',
  '16th': '♬',
  '32nd': '♬',
  '64th': '♬',
};

const REST_LABEL: Record<EditorDuration, string> = {
  whole: 'Ganze Pause',
  half: 'Halbe Pause',
  quarter: 'Viertelpause',
  eighth: 'Achtelpause',
  '16th': 'Sechzehntelpause',
  '32nd': '32stel-Pause',
  '64th': '64stel-Pause',
};

function accidentalSymbol(alter: EditorAccidental): string {
  if (alter === 1) return '#';
  if (alter === -1) return 'b';
  if (alter === 0) return '♮';
  if (alter === 2) return 'x';
  if (alter === -2) return 'bb';
  return '';
}

function formatPitchLabel(step: string, octave: number, alter: EditorAccidental): string {
  return `${step}${accidentalSymbol(alter)}${octave}`;
}

function defaultLineSpacing(geom: ScoreGeometryMap): number {
  if (!geom.measures.length) return 10;
  const sum = geom.measures.reduce((acc, m) => acc + m.lineSpacing, 0);
  return Math.max(6, sum / geom.measures.length);
}

function findMeasureForPoint(
  geom: ScoreGeometryMap,
  x: number,
  y: number,
  ledgerMultiplier = 6.0
): MeasureStaffGeometry | null {
  let best: MeasureStaffGeometry | null = null;
  let bestScore = Infinity;
  for (const m of geom.measures) {
    const ledgerZone = m.lineSpacing * ledgerMultiplier;
    const hPad = Math.max(8, m.lineSpacing * 1.2);
    if (x < m.x - hPad || x > m.x + m.width + hPad) continue;
    if (y < m.staffTopY - ledgerZone || y > m.staffBottomY + ledgerZone) continue;
    const staffCenterY = (m.staffTopY + m.staffBottomY) / 2;
    const dx = x < m.x ? m.x - x : x > m.x + m.width ? x - (m.x + m.width) : 0;
    const dy = y < m.staffTopY ? m.staffTopY - y : y > m.staffBottomY ? y - m.staffBottomY : 0;
    const score = dx * 3 + dy * 2 + Math.abs(y - staffCenterY) * 0.25;
    if (score < bestScore) {
      bestScore = score;
      best = m;
    }
  }
  return best;
}

function mapHorizontalSpanToMeasures(
  geom: ScoreGeometryMap,
  anchorMeasure: MeasureStaffGeometry,
  minX: number,
  maxX: number
): { startMeasure: number; endMeasure: number } {
  const rowMeasures = geom.measures
    .filter(
      (m) =>
        m.staff === anchorMeasure.staff &&
        Math.abs(m.staffTopY - anchorMeasure.staffTopY) <= anchorMeasure.lineSpacing * 5.5
    )
    .sort((a, b) => a.x - b.x || a.measureNumber - b.measureNumber);

  if (!rowMeasures.length) {
    return {
      startMeasure: anchorMeasure.measureNumber,
      endMeasure: anchorMeasure.measureNumber,
    };
  }

  const pickMeasureForX = (px: number): number => {
    let best = rowMeasures[0];
    let bestDist = Infinity;
    for (const m of rowMeasures) {
      const d = px < m.x ? m.x - px : px > m.x + m.width ? px - (m.x + m.width) : 0;
      if (d < bestDist) {
        bestDist = d;
        best = m;
      }
    }
    return best.measureNumber;
  };

  const s = pickMeasureForX(minX);
  const e = pickMeasureForX(maxX);
  return {
    startMeasure: Math.min(s, e),
    endMeasure: Math.max(s, e),
  };
}

function countAxisReversals(points: InkStroke, axis: 'x' | 'y', minStep: number): number {
  if (points.length < 3) return 0;
  let reversals = 0;
  let lastDir = 0;
  let anchor = points[0][axis];

  for (let i = 1; i < points.length; i++) {
    const v = points[i][axis];
    const diff = v - anchor;
    if (Math.abs(diff) >= minStep) {
      const dir = diff > 0 ? 1 : -1;
      if (lastDir !== 0 && dir !== lastDir) {
        reversals++;
      }
      lastDir = dir;
      anchor = v;
    }
  }
  return reversals;
}

function computeArcSagitta(points: InkStroke): number {
  if (points.length < 3) return 0;
  const a = points[0];
  const b = points[points.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const chordLen = Math.hypot(dx, dy);
  if (chordLen < 1) return 0;

  let maxSigned = 0;
  let minSigned = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const signed = ((p.x - a.x) * dy - (p.y - a.y) * dx) / chordLen;
    if (signed > maxSigned) maxSigned = signed;
    if (signed < minSigned) minSigned = signed;
  }
  // If arc bends significantly in BOTH directions, it's an S-curve rather than a single slur arc
  const dominant = Math.max(Math.abs(maxSigned), Math.abs(minSigned));
  const opposite = Math.min(Math.abs(maxSigned), Math.abs(minSigned));
  if (opposite > dominant * 0.45 && dominant > 3) return 0;
  return dominant;
}

function analyzeStroke(points: InkStroke, index: number, lineSpacing: number): StrokeMetrics {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let pathLen = 0;

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) {
      pathLen += Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y);
    }
  }

  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const start = points[0];
  const end = points[points.length - 1];
  const startEndDist = Math.hypot(end.x - start.x, end.y - start.y);
  const revStep = Math.max(3, lineSpacing * 0.3);
  const xReversals = countAxisReversals(points, 'x', revStep);
  const yReversals = countAxisReversals(points, 'y', revStep);
  const maxArcSagitta = computeArcSagitta(points);

  // Measure fraction of points that pass through the inner 45% ellipse of the bounding box
  // (filled/scribbled noteheads pass through the interior; hollow ovals hug the perimeter!)
  let innerHits = 0;
  const rx = Math.max(2, width / 2);
  const ry = Math.max(2, height / 2);
  for (const p of points) {
    const nx = (p.x - cx) / rx;
    const ny = (p.y - cy) / ry;
    if (nx * nx + ny * ny <= 0.32) innerHits++;
  }
  const interiorDensity = points.length > 0 ? innerHits / points.length : 0;

  return {
    index,
    points,
    minX,
    maxX,
    minY,
    maxY,
    width,
    height,
    cx,
    cy,
    pathLen,
    start,
    end,
    startEndDist,
    aspect: width / height,
    xReversals,
    yReversals,
    tStart: points[0].t ?? 0,
    tEnd: points[points.length - 1].t ?? 0,
    maxArcSagitta,
    interiorDensity,
  };
}

function isSmallDotStroke(m: StrokeMetrics, ls: number): boolean {
  return m.width <= ls * 0.65 && m.height <= ls * 0.65 && m.pathLen <= ls * 2.2;
}

function isVerticalStemStroke(m: StrokeMetrics, ls: number): boolean {
  return (
    m.height >= ls * 1.35 &&
    m.width <= Math.max(ls * 0.95, m.height * 0.48) &&
    m.xReversals <= 1 &&
    m.pathLen <= m.height * 1.5
  );
}

function isHorizontalBarStroke(m: StrokeMetrics, ls: number): boolean {
  return (
    m.width >= ls * 0.65 &&
    m.height <= Math.max(ls * 0.55, m.width * 0.38) &&
    m.aspect >= 1.9 &&
    m.xReversals === 0 &&
    m.pathLen <= m.width * 1.4
  );
}

function isBeamLineStroke(m: StrokeMetrics, ls: number): boolean {
  const straightLen = Math.hypot(m.width, m.height);
  const xRevsLax = countAxisReversals(m.points, 'x', Math.max(4, ls * 0.45));
  return (
    m.width >= Math.max(11, ls * 1.15) &&
    m.height <= Math.max(ls * 1.85, m.width * 0.85) &&
    xRevsLax <= 1 &&
    m.startEndDist >= m.width * 0.72 &&
    m.pathLen <= straightLen * 1.48 &&
    m.maxArcSagitta <= Math.max(ls * 0.55, m.width * 0.18)
  );
}

/**
 * Estimates the Y coordinate of a (possibly steeply sloped) handwritten beam at horizontal
 * position `x` by averaging nearby stroke points, with linear endpoint interpolation fallback.
 */
function beamYAtX(beam: StrokeMetrics, x: number, ls: number): number {
  const tol = Math.max(4, ls * 0.42);
  let sumY = 0;
  let count = 0;
  for (const p of beam.points) {
    if (Math.abs(p.x - x) <= tol) {
      sumY += p.y;
      count++;
    }
  }
  if (count > 0) return sumY / count;
  const leftPt = beam.start.x <= beam.end.x ? beam.start : beam.end;
  const rightPt = beam.start.x <= beam.end.x ? beam.end : beam.start;
  const dx = rightPt.x - leftPt.x;
  if (Math.abs(dx) < 1) return beam.cy;
  const t = Math.max(0, Math.min(1, (x - leftPt.x) / dx));
  return leftPt.y + (rightPt.y - leftPt.y) * t;
}

/**
 * Pre-splits single-stroke compound stem+beam (`Γ`, `┐`, `Π`, `⊔`) gestures at sharp ~90°
 * corners so continuous multi-note pen strokes cleanly expose both their stems and beam bar.
 * Quick scribbles are left untouched.
 */
function splitCompoundStemBeamStrokes(strokes: InkStroke[], avgLs: number): InkStroke[] {
  const out: InkStroke[] = [];
  for (const pts of strokes) {
    if (pts.length < 8) {
      out.push(pts);
      continue;
    }
    const m = analyzeStroke(pts, 0, avgLs);
    if (m.xReversals + m.yReversals >= 5 || m.height < avgLs * 1.4 || m.width < avgLs * 1.2) {
      out.push(pts);
      continue;
    }
    // Find up to 2 sharp direction-change corner vertices (>= ~58°)
    const stride = Math.max(2, Math.floor(pts.length / 10));
    const corners: Array<{ idx: number; score: number }> = [];
    for (let i = stride; i < pts.length - stride; i++) {
      const a = pts[i - stride];
      const b = pts[i];
      const c = pts[i + stride];
      const v1x = b.x - a.x;
      const v1y = b.y - a.y;
      const v2x = c.x - b.x;
      const v2y = c.y - b.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < avgLs * 0.45 || l2 < avgLs * 0.45) continue;
      const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
      // Orthogonal bend (cos near 0, tolerate ±0.53) between vertical & horizontal-ish segments
      const oneVert = (Math.abs(v1y) > Math.abs(v1x) * 1.45) !== (Math.abs(v2y) > Math.abs(v2x) * 1.45);
      if (cos < 0.53 && cos > -0.55 && oneVert) {
        const sharpness = 1 - Math.abs(cos);
        corners.push({ idx: i, score: sharpness });
      }
    }
    if (corners.length === 0) {
      out.push(pts);
      continue;
    }
    // Keep up to 2 strongest well-separated corner splits
    corners.sort((a, b) => b.score - a.score);
    const chosen: number[] = [];
    for (const c of corners) {
      if (chosen.every((k) => Math.abs(k - c.idx) >= Math.max(4, Math.floor(pts.length * 0.18)))) {
        chosen.push(c.idx);
        if (chosen.length >= 2) break;
      }
    }
    chosen.sort((a, b) => a - b);
    const bounds = [0, ...chosen, pts.length - 1];
    const segs: InkStroke[] = [];
    let validSplit = true;
    for (let si = 0; si < bounds.length - 1; si++) {
      const slice = pts.slice(bounds[si], bounds[si + 1] + 1);
      if (slice.length < 2) {
        validSplit = false;
        break;
      }
      const sm = analyzeStroke(slice, si, avgLs);
      const isStemSeg = sm.height >= avgLs * 1.35 && sm.width <= sm.height * 0.56;
      const isBeamSeg = sm.width >= avgLs * 1.2 && sm.width >= sm.height * 1.15;
      if (!isStemSeg && !isBeamSeg) {
        validSplit = false;
        break;
      }
      segs.push(slice);
    }
    if (validSplit && segs.length >= 2) {
      out.push(...segs);
    } else {
      out.push(pts);
    }
  }
  return out;
}

/**
 * Recognizes a compact handwritten `"3"` digit used as a triplet numeral above/below a beam.
 */
function isTripletDigitStroke(m: StrokeMetrics, ls: number): boolean {
  if (
    m.height < ls * 0.65 ||
    m.height > ls * 2.5 ||
    m.width < ls * 0.35 ||
    m.width > ls * 2.1 ||
    m.aspect < 0.28 ||
    m.aspect > 1.45
  ) {
    return false;
  }
  if (Math.abs(m.end.y - m.start.y) < m.height * 0.4) return false;
  if (m.pathLen < m.height * 1.42) return false;

  const xRevs = countAxisReversals(m.points, 'x', Math.max(1.6, ls * 0.14));
  if (xRevs < 2) return false;

  // `"3"` is open on the left and bulges right in BOTH upper and lower halves
  const midY = (m.minY + m.maxY) / 2;
  const upperPts = m.points.filter((p) => p.y <= midY);
  const lowerPts = m.points.filter((p) => p.y >= midY);
  if (!upperPts.length || !lowerPts.length) return false;

  const upperMaxX = upperPts.reduce((acc, p) => (p.x > acc ? p.x : acc), -Infinity);
  const lowerMaxX = lowerPts.reduce((acc, p) => (p.x > acc ? p.x : acc), -Infinity);
  const rightThreshold = m.minX + m.width * 0.62;
  const leftThreshold = m.minX + m.width * 0.68;

  return (
    upperMaxX >= rightThreshold &&
    lowerMaxX >= rightThreshold &&
    m.start.x <= leftThreshold &&
    m.end.x <= leftThreshold
  );
}

function classifySingleStrokeHairpin(
  m: StrokeMetrics,
  ls: number
): 'crescendo' | 'diminuendo' | null {
  if (
    m.width < Math.max(26, ls * 2.6) ||
    m.height < Math.max(7, ls * 0.7) ||
    m.height > Math.max(52, ls * 4.8) ||
    m.width < m.height * 1.1 ||
    m.pathLen < m.width * 1.5
  ) {
    return null;
  }
  const xRevs = countAxisReversals(m.points, 'x', Math.max(4, ls * 0.35));
  if (xRevs !== 1) return null;

  const band = Math.max(4, m.width * 0.28);
  const leftPts = m.points.filter((p) => p.x <= m.minX + band);
  const rightPts = m.points.filter((p) => p.x >= m.maxX - band);
  if (!leftPts.length || !rightPts.length) return null;

  const ySpread = (pts: InkPoint[]) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of pts) {
      if (p.y < lo) lo = p.y;
      if (p.y > hi) hi = p.y;
    }
    return hi - lo;
  };
  const leftSpread = ySpread(leftPts);
  const rightSpread = ySpread(rightPts);

  if (rightSpread >= Math.max(ls * 0.65, leftSpread * 1.8) && leftSpread <= m.height * 0.45) {
    return 'crescendo';
  }
  if (leftSpread >= Math.max(ls * 0.65, rightSpread * 1.8) && rightSpread <= m.height * 0.45) {
    return 'diminuendo';
  }
  return null;
}

function classifyTwoStrokeHairpin(
  a: StrokeMetrics,
  b: StrokeMetrics,
  ls: number
): 'crescendo' | 'diminuendo' | null {
  const straightOk = (s: StrokeMetrics) =>
    s.width >= Math.max(22, ls * 2.2) &&
    s.xReversals === 0 &&
    s.pathLen <= Math.hypot(s.width, s.height) * 1.32;
  if (!straightOk(a) || !straightOk(b)) return null;

  const xTol = Math.max(18, ls * 1.8);
  if (Math.abs(a.minX - b.minX) > xTol || Math.abs(a.maxX - b.maxX) > xTol) return null;

  const yAtLeft = (s: StrokeMetrics) => (s.start.x <= s.end.x ? s.start.y : s.end.y);
  const yAtRight = (s: StrokeMetrics) => (s.start.x <= s.end.x ? s.end.y : s.start.y);
  const leftGap = Math.abs(yAtLeft(a) - yAtLeft(b));
  const rightGap = Math.abs(yAtRight(a) - yAtRight(b));
  const combinedH = Math.max(a.maxY, b.maxY) - Math.min(a.minY, b.minY);
  if (combinedH < ls * 0.7 || combinedH > ls * 4.8) return null;

  const apexTol = Math.min(Math.max(8, ls * 0.65), combinedH * 0.42);
  if (leftGap <= apexTol && rightGap >= Math.max(ls * 0.75, leftGap * 2.1)) {
    return 'crescendo';
  }
  if (rightGap <= apexTol && leftGap >= Math.max(ls * 0.75, rightGap * 2.1)) {
    return 'diminuendo';
  }
  return null;
}

interface HeadCandidate {
  cx: number;
  cy: number;
  width: number;
  height: number;
  isHollow: boolean;
  hasAttachedStem: boolean;
  stemDirection?: 'up' | 'down';
  stemEndY?: number;
  strokeIndex: number;
}

/**
 * Classifies a stroke as a hollow oval notehead, filled compact notehead, or single-stroke
 * notehead+stem combination. Returns null if the stroke is not a notehead.
 */
function classifyNoteheadStroke(m: StrokeMetrics, ls: number): HeadCandidate | null {
  // 1) Compact notehead (oval or filled dot/blob)
  const maxHeadW = ls * 2.4;
  const maxHeadH = ls * 1.9;
  const minHeadSize = Math.max(3, ls * 0.35);

  if (m.width <= maxHeadW && m.height <= maxHeadH && Math.max(m.width, m.height) >= minHeadSize) {
    // Reject flat dashes (half/whole rests) and open straight/flag strokes!
    if (m.aspect >= 2.1 && m.height <= ls * 0.55 && m.xReversals === 0) {
      return null;
    }
    // Compact diagonal slash notehead: ONLY bottom-left ↔ top-right (`/`, dx*dy < 0)
    // so classic top-left → bottom-right (`\`) eighth/16th flags are NEVER misread as noteheads!
    const diagDx = m.end.x - m.start.x;
    const diagDy = m.end.y - m.start.y;
    const diagLen = Math.hypot(m.width, m.height);
    const diagSlope = m.height / Math.max(1, m.width);
    const isBottomLeftToTopRight =
      diagDx * diagDy < 0 && Math.abs(diagDx) >= ls * 0.22 && Math.abs(diagDy) >= ls * 0.18;
    const isTopLeftToBottomRightFlag =
      diagDx * diagDy > 0 &&
      m.xReversals === 0 &&
      m.yReversals === 0 &&
      m.pathLen <= diagLen * 1.35 &&
      m.interiorDensity < 0.22;
    const isCompactSlashHead =
      isBottomLeftToTopRight &&
      m.width <= ls * 2.0 &&
      m.height <= ls * 1.45 &&
      diagLen >= ls * 0.35 &&
      diagLen <= ls * 2.05 &&
      m.pathLen <= diagLen * 1.45 &&
      diagSlope >= 0.28 &&
      diagSlope <= 2.6 &&
      m.xReversals === 0 &&
      m.yReversals === 0;
    if (isCompactSlashHead) {
      return {
        cx: m.cx,
        cy: m.cy,
        width: m.width,
        height: m.height,
        isHollow: false,
        hasAttachedStem: false,
        strokeIndex: m.index,
      };
    }

    const perimeterApprox = Math.PI * ((m.width + m.height) / 2);
    const isClosed = m.startEndDist <= Math.max(m.width, m.height) * 0.95;
    const isVerySmallFilled =
      m.width <= ls * 0.85 && m.height <= ls * 0.85 && m.pathLen >= (m.width + m.height) * 1.1;
    const isDenseFilled =
      m.interiorDensity >= 0.16 ||
      m.pathLen >= perimeterApprox * 1.52 ||
      m.xReversals >= 3 ||
      m.yReversals >= 3 ||
      isVerySmallFilled;

    const isHollowOval =
      !isDenseFilled &&
      m.aspect >= 0.5 &&
      m.aspect <= 2.3 &&
      m.width >= ls * 0.5 &&
      m.height >= ls * 0.42 &&
      ((isClosed && m.pathLen >= perimeterApprox * 0.6 && m.pathLen <= perimeterApprox * 1.55) ||
        (m.xReversals >= 1 && m.yReversals >= 1 && m.interiorDensity < 0.15));

    if (isHollowOval) {
      return {
        cx: m.cx,
        cy: m.cy,
        width: m.width,
        height: m.height,
        isHollow: true,
        hasAttachedStem: false,
        strokeIndex: m.index,
      };
    }

    if (isTopLeftToBottomRightFlag) {
      return null;
    }

    const isOpenStraightOrCurve =
      m.startEndDist >= Math.max(m.width, m.height) * 0.78 &&
      m.pathLen <= m.startEndDist * 1.45 &&
      m.xReversals <= 1 &&
      m.yReversals <= 1;
    if (isOpenStraightOrCurve) {
      return null;
    }

    if (
      isDenseFilled ||
      (isClosed && m.aspect >= 0.48 && m.aspect <= 2.2) ||
      (m.width <= ls * 2.2 &&
        m.height <= ls * 1.75 &&
        Math.max(m.width, m.height) >= Math.max(3, ls * 0.3))
    ) {
      return {
        cx: m.cx,
        cy: m.cy,
        width: m.width,
        height: m.height,
        isHollow: false,
        hasAttachedStem: false,
        strokeIndex: m.index,
      };
    }
  }

  // 2) Single continuous stroke: notehead + vertical stem drawn together without lifting pen
  if (m.height >= ls * 1.8 && m.width >= ls * 0.45 && m.width <= ls * 2.5 && m.aspect <= 0.9) {
    // Split points into top third and bottom third to see where the bulbous notehead sits
    const topBandY = m.minY + m.height * 0.38;
    const botBandY = m.maxY - m.height * 0.38;
    const topPts = m.points.filter((p) => p.y <= topBandY);
    const botPts = m.points.filter((p) => p.y >= botBandY);
    const spanX = (pts: InkPoint[]) => {
      if (pts.length < 2) return 0;
      let a = Infinity;
      let b = -Infinity;
      for (const p of pts) {
        if (p.x < a) a = p.x;
        if (p.x > b) b = p.x;
      }
      return b - a;
    };
    const topSpan = spanX(topPts);
    const botSpan = spanX(botPts);

    // Must have one clearly wider head end and one narrower stem end
    const widerSpan = Math.max(topSpan, botSpan);
    const narrowerSpan = Math.min(topSpan, botSpan);
    if (widerSpan >= ls * 0.5 && narrowerSpan <= widerSpan * 0.62) {
      const headAtBottom = botSpan >= topSpan;
      const headPts = headAtBottom ? botPts : topPts;
      const hCx = headPts.reduce((acc, p) => acc + p.x, 0) / Math.max(1, headPts.length);
      const hCy = headPts.reduce((acc, p) => acc + p.y, 0) / Math.max(1, headPts.length);
      // Estimate whether head loop is hollow or filled
      let headPath = 0;
      for (let i = 1; i < headPts.length; i++) {
        headPath += Math.hypot(headPts[i].x - headPts[i - 1].x, headPts[i].y - headPts[i - 1].y);
      }
      const isHollow = headPath < widerSpan * 3.8 && m.xReversals <= 2;
      return {
        cx: hCx,
        cy: hCy,
        width: widerSpan,
        height: ls * 0.95,
        isHollow,
        hasAttachedStem: true,
        stemDirection: headAtBottom ? 'up' : 'down',
        stemEndY: headAtBottom ? m.minY : m.maxY,
        strokeIndex: m.index,
      };
    }
  }

  return null;
}

/**
 * Recognizes a sharp (`#`), flat (`b`), or natural (`♮`) drawn immediately to the left of a notehead.
 */
/**
 * Checks whether a stroke cluster structurally resembles a note (stem+notehead, attached
 * single-stroke note, compact filled/slash notehead, or confident HOMUS note class) so
 * batch handwriting never misclassifies a genuine note as an accidental.
 */
function clusterLooksLikeNote(strokes: StrokeMetrics[], ls: number): boolean {
  if (strokes.length === 0) return false;
  let hasStem = false;
  let hasHead = false;
  for (const s of strokes) {
    if (isVerticalStemStroke(s, ls)) hasStem = true;
    const h = classifyNoteheadStroke(s, ls);
    if (h) {
      if (h.hasAttachedStem || !h.isHollow) return true;
      hasHead = true;
    }
  }
  if (hasStem && hasHead) return true;
  if (strokes.length >= 2) {
    const homusPred = classifyHomusCluster(strokes.map((s) => s.points));
    if (homusPred && homusPred.confidence >= 0.45 && homusPred.label.endsWith('-Note')) {
      return true;
    }
  }
  return false;
}

function classifyAccidentalGroup(strokes: StrokeMetrics[], ls: number): EditorAccidental {
  if (strokes.length === 0) return null;

  // Learned HOMUS-2.0 online pen-stroke classifier (96.98% Top-1) takes priority when confident
  const homusPred = classifyHomusCluster(strokes.map((s) => s.points));
  if (homusPred && homusPred.confidence >= 0.65) {
    if (homusPred.label === 'Sharp') return 1;
    if (homusPred.label === 'Flat') return -1;
    if (homusPred.label === 'Natural') return 0;
    if (homusPred.label === 'Double-Sharp') return 2;
  }

  // Sharp `#` vs 3/4-stroke Natural `♮`
  if (strokes.length >= 3 && strokes.length <= 5) {
    const verts = strokes.filter((s) => s.height >= s.width * 1.15).sort((a, b) => a.cx - b.cx);
    const horizs = strokes.filter((s) => s.width >= s.height * 1.15);
    const vertCount = verts.length;
    const horizCount = horizs.length;
    if (vertCount === 2 && horizCount >= 1 && horizCount <= 2) {
      const [leftV, rightV] = verts;
      const horizMinX = Math.min(...horizs.map((h) => h.minX));
      const horizMaxX = Math.max(...horizs.map((h) => h.maxX));
      const staggered =
        leftV.minY < rightV.minY - ls * 0.2 && rightV.maxY > leftV.maxY + ls * 0.2;
      const insideVerts =
        horizMaxX <= rightV.maxX + ls * 0.28 && horizMinX >= leftV.minX - ls * 0.28;
      if (staggered && insideVerts) {
        return 0;
      }
    }
    if (vertCount >= 2 && horizCount >= 1) return 1;
    if (vertCount >= 1 && horizCount >= 2) return 1;
  }

  // Flat `b` (2-stroke: tall vertical stem on the left + shorter hollow belly loop on lower-right)
  if (strokes.length === 2) {
    const [tall, short] = strokes[0].height >= strokes[1].height
      ? [strokes[0], strokes[1]]
      : [strokes[1], strokes[0]];
    if (
      tall.height >= ls * 1.15 &&
      tall.height <= ls * 2.75 &&
      tall.width <= tall.height * 0.45 &&
      short.height <= tall.height * 0.68 &&
      short.minX >= tall.cx - ls * 0.25 &&
      short.cx >= tall.cx &&
      short.cy >= tall.minY + tall.height * 0.35 &&
      short.interiorDensity < 0.48
    ) {
      return -1;
    }

    // Natural `♮`: 2 staggered L-shaped strokes (upper-left L + lower-right 7)
    const [a, b] = strokes;
    const minY = Math.min(a.minY, b.minY);
    const maxY = Math.max(a.maxY, b.maxY);
    const totalH = maxY - minY;
    const bothTallish = a.height >= ls * 0.65 && b.height >= ls * 0.65;
    const overlapX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
    const yShift = Math.abs(a.cy - b.cy);
    if (bothTallish && totalH >= ls * 1.2 && overlapX > -ls * 0.45 && yShift >= ls * 0.14) {
      return 0;
    }
  }

  // Flat `b` (1-stroke or 2-stroke fallback): tall stem on the left and belly loop in the lower half to the right
  if (strokes.length <= 2) {
    if (strokes.some((s) => {
      const h = classifyNoteheadStroke(s, ls);
      return h !== null && !h.isHollow;
    })) {
      return null;
    }
    const allPts = strokes.flatMap((s) => s.points);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of allPts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, maxY - minY);
    if (h >= ls * 1.15 && h <= ls * 2.75 && w <= h * 0.98 && w >= ls * 0.32) {
      const midY = (minY + maxY) / 2;
      const upperPts = allPts.filter((p) => p.y < midY);
      const lowerPts = allPts.filter((p) => p.y >= midY);
      const maxXOf = (pts: InkPoint[]) =>
        pts.reduce((m, p) => (p.x > m ? p.x : m), -Infinity);
      const minXOf = (pts: InkPoint[]) =>
        pts.reduce((m, p) => (p.x < m ? p.x : m), Infinity);
      const upperMaxX = maxXOf(upperPts);
      const upperMinX = minXOf(upperPts);
      const lowerMaxX = maxXOf(lowerPts);
      if (lowerMaxX > upperMaxX + w * 0.15 && upperMinX <= minX + w * 0.45) {
        return -1;
      }
      // Single-stroke '#' fallback if dense crossings
      const totalReversals = strokes.reduce((acc, s) => acc + s.xReversals + s.yReversals, 0);
      if (totalReversals >= 4) return 1;
    }
  }

  return null;
}

function durationFromFlagsOrBeams(count: number): EditorDuration {
  if (count <= 0) return 'quarter';
  if (count === 1) return 'eighth';
  if (count === 2) return '16th';
  return '32nd';
}

function findOverlappingNotes(
  geom: ScoreGeometryMap,
  m: StrokeMetrics,
  pad: number
): RenderedNoteHit[] {
  return findNotesInMarquee(geom, {
    x1: m.minX - pad,
    y1: m.minY - pad,
    x2: m.maxX + pad,
    y2: m.maxY + pad,
  });
}

function boxesClose(a: StrokeMetrics, b: StrokeMetrics, hGap: number, vGap: number): boolean {
  const dx = Math.max(0, Math.max(a.minX - b.maxX, b.minX - a.maxX));
  const dy = Math.max(0, Math.max(a.minY - b.maxY, b.minY - a.maxY));
  return dx <= hGap && dy <= vGap;
}

function isScribbleGestureMetrics(
  m: StrokeMetrics,
  ls: number
): { xRevs: number; yRevs: number } | null {
  if (m.points.length < 6 || Math.max(m.width, m.height) < ls * 0.45) return null;
  const revStep = Math.max(2.0, ls * 0.18);
  const xRevs = countAxisReversals(m.points, 'x', revStep);
  const yRevs = countAxisReversals(m.points, 'y', revStep);
  const hasZigZag = xRevs >= 3 || yRevs >= 3 || (xRevs >= 2 && yRevs >= 2);
  if (!hasZigZag) return null;
  if (m.pathLen < Math.max(m.width, m.height) * 2.1) return null;
  return { xRevs, yRevs };
}

/**
 * Checks whether a single ink stroke is a compact/fast scratch-out scribble gesture.
 * Shared across note, rest, beam, dot, accidental, dynamic, hairpin, chord, barline, and form-marker deletion.
 */
export function isQuickScribbleStroke(
  stroke: InkStroke,
  geom: ScoreGeometryMap
): {
  cx: number;
  cy: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
  ls: number;
  xRevs: number;
  yRevs: number;
  measure: MeasureStaffGeometry | null;
} | null {
  if (!stroke || stroke.length < 6 || !geom.measures.length) return null;
  const avgLs = defaultLineSpacing(geom);
  const m = analyzeStroke(stroke, 0, avgLs);
  const measure = findMeasureForPoint(geom, m.cx, m.cy);
  const ls = measure?.lineSpacing ?? avgLs;
  const scrib = isScribbleGestureMetrics(m, ls);
  if (scrib) {
    return {
      cx: m.cx,
      cy: m.cy,
      minX: m.minX,
      maxX: m.maxX,
      minY: m.minY,
      maxY: m.maxY,
      width: m.width,
      height: m.height,
      ls,
      xRevs: scrib.xRevs,
      yRevs: scrib.yRevs,
      measure,
    };
  }
  return null;
}

/**
 * Detects a clean vertical barline stroke drawn across staff lines (single staff or grand staff)
 * so the user can insert a new blank measure immediately with one vertical slash.
 */
export function detectBarlineStroke(
  stroke: InkStroke,
  geom: ScoreGeometryMap,
  otherStrokes: InkStroke[] = []
): DirectInkBarlineAction | null {
  if (!stroke || stroke.length < 2 || !geom.measures.length) return null;
  const avgLs = defaultLineSpacing(geom);
  const m = analyzeStroke(stroke, 0, avgLs);
  if (m.height < avgLs * 3.6) return null;
  if (m.width > Math.max(14, avgLs * 1.25)) return null;
  if (m.xReversals > 1 || m.yReversals > 0) return null;
  if (m.pathLen > m.height * 1.32) return null;

  // Group staves horizontally overlapping the stroke's X coordinate by measureNumber
  const byMeasure = new Map<number, MeasureStaffGeometry[]>();
  for (const ms of geom.measures) {
    if (m.cx >= ms.x - ms.lineSpacing * 1.5 && m.cx <= ms.x + ms.width + ms.lineSpacing * 1.5) {
      const arr = byMeasure.get(ms.measureNumber) ?? [];
      arr.push(ms);
      byMeasure.set(ms.measureNumber, arr);
    }
  }
  if (byMeasure.size === 0) return null;

  // Pick closest measure horizontally
  let bestM = -1;
  let bestStaves: MeasureStaffGeometry[] = [];
  let bestDist = Infinity;
  for (const [mNum, staves] of byMeasure.entries()) {
    const cx = staves[0].x + staves[0].width / 2;
    const d = Math.abs(m.cx - cx);
    if (d < bestDist) {
      bestDist = d;
      bestM = mNum;
      bestStaves = staves.slice().sort((a, b) => a.staffTopY - b.staffTopY);
    }
  }
  if (bestM < 0 || bestStaves.length === 0) return null;

  const ls = bestStaves[0].lineSpacing;
  // Grand staff (2+ staves): vertical stroke bridging from top staff into bottom staff
  if (bestStaves.length >= 2) {
    const topStaff = bestStaves[0];
    const botStaff = bestStaves[bestStaves.length - 1];
    const bridgeNeeded = Math.max(ls * 4.5, botStaff.staffTopY - topStaff.staffBottomY + ls * 2.5);
    if (
      m.minY <= topStaff.staffBottomY + ls * 0.6 &&
      m.maxY >= botStaff.staffTopY - ls * 0.6 &&
      m.height >= bridgeNeeded
    ) {
      return {
        kind: 'barline',
        measureNumber: bestM,
        x: m.cx,
        y: m.cy,
        confidence: 0.96,
        label: `Neuer Takt nach T.${bestM}`,
      };
    }
    return null;
  }

  // Single staff: clean vertical line extending slightly above & below staff with no notehead or pending ink nearby
  const s = bestStaves[0];
  if (
    m.minY <= s.staffTopY - ls * 0.12 &&
    m.maxY >= s.staffBottomY + ls * 0.12 &&
    m.height >= ls * 4.25
  ) {
    const nearExistingNote = s.notes.some((n) => !n.isRest && Math.abs(n.x - m.cx) <= ls * 0.7);
    if (nearExistingNote) return null;
    const nearRightEdge = m.cx >= s.noteAreaRightX - ls * 1.8;
    const nearPendingStroke =
      !nearRightEdge &&
      otherStrokes.some((os) => {
        if (os.length === 0) return false;
        const om = analyzeStroke(os, 0, ls);
        return Math.abs(om.cx - m.cx) <= ls * 3.2 && om.cy >= m.minY - ls && om.cy <= m.maxY + ls;
      });
    if (nearPendingStroke) return null;
    return {
      kind: 'barline',
      measureNumber: bestM,
      x: m.cx,
      y: m.cy,
      confidence: 0.9,
      label: `Neuer Takt nach T.${bestM}`,
    };
  }
  return null;
}

function detectScribbleDeleteFromMetrics(
  m: StrokeMetrics,
  geom: ScoreGeometryMap,
  avgLs: number
): DirectInkDeleteAction | null {
  const measure = findMeasureForPoint(geom, m.cx, m.cy);
  const ls = measure?.lineSpacing ?? avgLs;
  if (!isScribbleGestureMetrics(m, ls)) {
    return null;
  }

  // Priority 1: small scribble over an augmentation dot right of an existing pitched note
  if (measure && m.width <= ls * 1.65 && m.height <= ls * 1.55) {
    for (const h of measure.notes) {
      if (h.isRest) continue;
      const dx = m.cx - h.x;
      const dy = Math.abs(m.cy - h.y);
      if (dx >= ls * 0.3 && dx <= ls * 2.2 && dy <= ls * 1.2) {
        return {
          kind: 'delete',
          modifier: 'dot',
          targets: [{ measureNumber: h.measureNumber, noteIndex: h.chordRootNoteIndex ?? h.noteIndex }],
          x: m.cx,
          y: m.cy,
          confidence: 0.9,
          label: 'Punktierung gelöscht',
        };
      }
    }
  }

  // Priority 2: small scribble over an accidental left of an existing pitched note
  if (measure && m.width <= ls * 1.85 && m.height <= ls * 2.3) {
    for (const h of measure.notes) {
      if (h.isRest) continue;
      const dx = h.x - m.cx;
      const dy = Math.abs(m.cy - h.y);
      if (dx >= ls * 0.35 && dx <= ls * 2.35 && dy <= ls * 1.35) {
        return {
          kind: 'delete',
          modifier: 'accidental',
          targets: [{ measureNumber: h.measureNumber, noteIndex: h.noteIndex }],
          x: m.cx,
          y: m.cy,
          confidence: 0.9,
          label: 'Vorzeichen gelöscht',
        };
      }
    }
  }

  // Priority 2b: compact scribble in the stem/beam zone above or below beamed/flagged note(s)
  // (reduces 64th->32nd->16th->8th->quarter without deleting the notehead itself)
  if (measure && m.height <= ls * 1.95) {
    const noteheadHits = findOverlappingNotes(geom, m, Math.max(4, ls * 0.35));
    const hitsAnyNotehead = noteheadHits.some((h) => !h.isRest);
    if (!hitsAnyNotehead) {
      const beamDurations = new Set<EditorDuration>(['eighth', '16th', '32nd', '64th']);
      const beamTargets = new Map<string, NoteTarget>();
      for (const h of measure.notes) {
        if (h.isRest || !beamDurations.has(h.durationType)) continue;
        const absDy = Math.abs(m.cy - h.y);
        if (
          absDy >= ls * 1.35 &&
          absDy <= ls * 5.0 &&
          h.x >= m.minX - ls * 0.85 &&
          h.x <= m.maxX + ls * 0.85
        ) {
          beamTargets.set(`${h.measureNumber}:${h.noteIndex}`, {
            measureNumber: h.measureNumber,
            noteIndex: h.noteIndex,
          });
        }
      }
      if (beamTargets.size > 0) {
        return {
          kind: 'delete',
          modifier: 'beam',
          targets: Array.from(beamTargets.values()),
          x: m.cx,
          y: m.cy,
          confidence: 0.89,
          label: 'Balken reduziert',
        };
      }
    }
  }

  // Priority 3: whole-note OR explicit rest scribble delete
  // (prefer pitched notes if overlapped; skip only a single empty-measure placeholder rest)
  const rawHits = findOverlappingNotes(geom, m, Math.max(6, ls * 0.55));
  const pitchedHits = rawHits.filter((h) => !h.isRest);
  const deletableRestHits = rawHits.filter((h) => {
    if (!h.isRest) return false;
    const ms = geom.measures.find(
      (gm) => gm.measureNumber === h.measureNumber && gm.staff === h.staff
    );
    if (ms && ms.notes.length === 1 && ms.notes[0].isRest) return false;
    return true;
  });
  const hits = pitchedHits.length > 0 ? pitchedHits : deletableRestHits;
  if (hits.length > 0) {
    const dedupTargets = new Map<string, NoteTarget>();
    for (const h of hits) {
      dedupTargets.set(`${h.measureNumber}:${h.noteIndex}`, {
        measureNumber: h.measureNumber,
        noteIndex: h.noteIndex,
      });
    }
    const deletingRests = pitchedHits.length === 0;
    return {
      kind: 'delete',
      targets: Array.from(dedupTargets.values()),
      x: m.cx,
      y: m.cy,
      confidence: 0.92,
      label: deletingRests
        ? dedupTargets.size > 1
          ? `Pausen gelöscht (${dedupTargets.size})`
          : 'Pause gelöscht'
        : dedupTargets.size > 1
          ? `Löschen (${dedupTargets.size})`
          : 'Löschen',
    };
  }
  return null;
}

/**
 * Checks a single completed ink stroke for an instant scratch-out / scribble delete gesture
 * over existing rendered notes (allowing immediate deletion without waiting for "Set").
 */
export function detectScribbleDeleteStroke(
  stroke: InkStroke,
  geom: ScoreGeometryMap
): DirectInkDeleteAction | null {
  if (!stroke || stroke.length < 4 || !geom.measures.length) return null;
  const avgLs = defaultLineSpacing(geom);
  const m = analyzeStroke(stroke, 0, avgLs);
  return detectScribbleDeleteFromMetrics(m, geom, avgLs);
}

/**
 * Recognizes handwritten notation strokes drawn directly over an OSMD score sheet.
 * Supports:
 * - Scratch-out / scribble delete over existing notes
 * - Slur / tie arcs spanning two existing notes
 * - Single notes (whole, half, quarter, eighth, 16th, 32nd) with dots & accidentals (`#`, `b`, `♮`)
 * - Stacked vertical chord noteheads & chords drawn directly over an existing note column
 * - Beamed eighth / 16th note groups
 * - Rest gestures (quarter zig-zag, half/whole dash, eighth slash+hook)
 */
export function recognizeDirectInk(
  strokes: InkStroke[],
  geom: ScoreGeometryMap
): DirectInkAction[] {
  const rawValid = strokes.filter((s) => s && s.length > 0);
  if (!rawValid.length || !geom.measures.length) return [];

  const avgLs = defaultLineSpacing(geom);
  const validStrokes = splitCompoundStemBeamStrokes(rawValid, avgLs);
  const metrics = validStrokes.map((pts, idx) => analyzeStroke(pts, idx, avgLs));
  const consumed = new Set<number>();
  const actions: DirectInkAction[] = [];

  // =========================================================================
  // 1) Detect Scratch-Out / Scribble Delete over existing rendered notes
  // =========================================================================
  for (const m of metrics) {
    if (consumed.has(m.index)) continue;
    const delAction = detectScribbleDeleteFromMetrics(m, geom, avgLs);
    if (delAction) {
      consumed.add(m.index);
      actions.push(delAction);
    }
  }

  // =========================================================================
  // 2) Detect connecting Beams FIRST (BEFORE hairpins & slurs!) so parallel
  //    16th-note beams or slightly curved 8th beams are NEVER stolen as `<`/`>`
  //    hairpins or slurs!
  //    (a) Beams over NEW strokes in this draw session
  //    (b) Beams spanning 2+ EXISTING rendered notes (`DirectInkBeamAction`)
  // =========================================================================
  interface BeamGroup {
    id: number;
    strokes: StrokeMetrics[];
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    cx: number;
    cy: number;
    measure: MeasureStaffGeometry;
    hasTriplet: boolean;
  }

  const newBatchBeamStrokes: StrokeMetrics[] = [];
  const existingNoteBeamStrokes: Array<{ stroke: StrokeMetrics; measure: MeasureStaffGeometry; hits: RenderedNoteHit[] }> = [];
  const remainingInitial = metrics.filter((m) => !consumed.has(m.index));

  for (const m of remainingInitial) {
    const measure = findMeasureForPoint(geom, m.cx, m.cy, 6.5);
    const ls = measure?.lineSpacing ?? avgLs;
    if (!isBeamLineStroke(m, ls)) continue;

    // (a) Check if at least 2 distinct newly drawn non-horizontal strokes lie under/over this sloped beam
    const touchedNew = remainingInitial.filter((other) => {
      if (other.index === m.index) return false;
      if (isHorizontalBarStroke(other, ls) || isBeamLineStroke(other, ls)) return false;
      if (other.cx < m.minX - ls * 0.9 || other.cx > m.maxX + ls * 0.9) return false;
      const by = beamYAtX(m, other.cx, ls);
      return (
        Math.min(Math.abs(other.minY - by), Math.abs(other.maxY - by)) <= ls * 2.8 ||
        Math.abs(other.cy - by) <= ls * 4.6
      );
    });
    const distinctNewCols = new Set(touchedNew.map((t) => Math.round(t.cx / Math.max(5, ls * 0.52))));
    if (distinctNewCols.size >= 2) {
      newBatchBeamStrokes.push(m);
      consumed.add(m.index);
      continue;
    }

    // (b) Check if this beam spans across 2+ EXISTING pitched rendered notes in the same measure & staff
    if (measure) {
      const spannedHits = measure.notes.filter(
        (h) =>
          !h.isRest &&
          h.x >= m.minX - ls * 1.1 &&
          h.x <= m.maxX + ls * 1.1 &&
          Math.abs(h.y - beamYAtX(m, h.x, ls)) <= ls * 5.8
      );
      const uniqueGroups = new Map<string, RenderedNoteHit>();
      for (const h of spannedHits) {
        if (!uniqueGroups.has(h.chordGroupId) || !h.isChord) {
          uniqueGroups.set(h.chordGroupId, h);
        }
      }
      if (uniqueGroups.size >= 2) {
        existingNoteBeamStrokes.push({
          stroke: m,
          measure,
          hits: Array.from(uniqueGroups.values()).sort((a, b) => a.x - b.x || a.noteIndex - b.noteIndex),
        });
        consumed.add(m.index);
      }
    }
  }

  // Group parallel existing-note beams into DirectInkBeamActions (1=eighth, 2=16th, 3=32nd) + optional triplet '3'
  const usedExistingBeamIdx = new Set<number>();
  for (let i = 0; i < existingNoteBeamStrokes.length; i++) {
    if (usedExistingBeamIdx.has(i)) continue;
    usedExistingBeamIdx.add(i);
    const seed = existingNoteBeamStrokes[i];
    const ls = seed.measure.lineSpacing;
    const groupItems = [seed];

    for (let j = i + 1; j < existingNoteBeamStrokes.length; j++) {
      if (usedExistingBeamIdx.has(j)) continue;
      const cand = existingNoteBeamStrokes[j];
      if (
        cand.measure.measureNumber !== seed.measure.measureNumber ||
        cand.measure.staff !== seed.measure.staff
      ) {
        continue;
      }
      const overlapX =
        Math.min(seed.stroke.maxX, cand.stroke.maxX) - Math.max(seed.stroke.minX, cand.stroke.minX);
      const minW = Math.min(seed.stroke.width, cand.stroke.width);
      const yDist = Math.abs(seed.stroke.cy - cand.stroke.cy);
      if (overlapX >= minW * 0.35 && yDist <= ls * 2.4) {
        usedExistingBeamIdx.add(j);
        groupItems.push(cand);
      }
    }

    const gMinX = Math.min(...groupItems.map((g) => g.stroke.minX));
    const gMaxX = Math.max(...groupItems.map((g) => g.stroke.maxX));
    const gMinY = Math.min(...groupItems.map((g) => g.stroke.minY));
    const gMaxY = Math.max(...groupItems.map((g) => g.stroke.maxY));
    const gCx = (gMinX + gMaxX) / 2;
    const gCy = (gMinY + gMaxY) / 2;

    // Collect deduplicated NoteTargets across all beams in this parallel group
    const targetMap = new Map<string, { target: NoteTarget; x: number }>();
    for (const item of groupItems) {
      for (const h of item.hits) {
        const key = `${h.measureNumber}:${h.chordRootNoteIndex}`;
        if (!targetMap.has(key)) {
          targetMap.set(key, {
            target: { measureNumber: h.measureNumber, noteIndex: h.chordRootNoteIndex },
            x: h.x,
          });
        }
      }
    }
    const orderedTargets = Array.from(targetMap.values())
      .sort((a, b) => a.x - b.x || a.target.noteIndex - b.target.noteIndex)
      .map((t) => t.target);
    if (orderedTargets.length < 2) continue;

    // Check for an unconsumed `"3"` triplet numeral near this beam group
    let isTriplet = false;
    for (const cand of metrics) {
      if (consumed.has(cand.index)) continue;
      if (
        isTripletDigitStroke(cand, ls) &&
        cand.cx >= gMinX - ls * 1.5 &&
        cand.cx <= gMaxX + ls * 1.5 &&
        cand.cy >= gMinY - ls * 3.5 &&
        cand.cy <= gMaxY + ls * 3.5
      ) {
        isTriplet = true;
        consumed.add(cand.index);
        break;
      }
    }

    const beamCount = Math.min(3, groupItems.length);
    const durationType: 'eighth' | '16th' | '32nd' =
      beamCount === 1 ? 'eighth' : beamCount === 2 ? '16th' : '32nd';
    const beamLabel = isTriplet
      ? `Triole (${orderedTargets.length})`
      : durationType === 'eighth'
        ? `Achtelbalken (${orderedTargets.length})`
        : durationType === '16th'
          ? `16tel-Balken (${orderedTargets.length})`
          : `32stel-Balken (${orderedTargets.length})`;

    actions.push({
      kind: 'beam',
      targets: orderedTargets,
      durationType,
      isTriplet,
      x: gCx,
      y: gCy,
      confidence: 0.88,
      label: beamLabel,
    });
  }

  // Group parallel new-batch beam strokes and check for nearby `"3"` triplet numerals
  const newBeamGroups: BeamGroup[] = [];
  const usedNewBeamIdx = new Set<number>();
  for (let i = 0; i < newBatchBeamStrokes.length; i++) {
    if (usedNewBeamIdx.has(i)) continue;
    usedNewBeamIdx.add(i);
    const seed = newBatchBeamStrokes[i];
    const seedMeasure = findMeasureForPoint(geom, seed.cx, seed.cy, 6.5);
    if (!seedMeasure) continue;
    const ls = seedMeasure.lineSpacing;
    const strokesInGroup = [seed];

    for (let j = i + 1; j < newBatchBeamStrokes.length; j++) {
      if (usedNewBeamIdx.has(j)) continue;
      const cand = newBatchBeamStrokes[j];
      const overlapX = Math.min(seed.maxX, cand.maxX) - Math.max(seed.minX, cand.minX);
      const minW = Math.min(seed.width, cand.width);
      if (overlapX >= minW * 0.35 && Math.abs(seed.cy - cand.cy) <= ls * 2.4) {
        usedNewBeamIdx.add(j);
        strokesInGroup.push(cand);
      }
    }

    const gMinX = Math.min(...strokesInGroup.map((s) => s.minX));
    const gMaxX = Math.max(...strokesInGroup.map((s) => s.maxX));
    const gMinY = Math.min(...strokesInGroup.map((s) => s.minY));
    const gMaxY = Math.max(...strokesInGroup.map((s) => s.maxY));
    const gCx = (gMinX + gMaxX) / 2;
    const gCy = (gMinY + gMaxY) / 2;

    let hasTriplet = false;
    for (const cand of metrics) {
      if (consumed.has(cand.index)) continue;
      if (
        isTripletDigitStroke(cand, ls) &&
        cand.cx >= gMinX - ls * 1.5 &&
        cand.cx <= gMaxX + ls * 1.5 &&
        cand.cy >= gMinY - ls * 3.5 &&
        cand.cy <= gMaxY + ls * 3.5
      ) {
        hasTriplet = true;
        consumed.add(cand.index);
        break;
      }
    }

    newBeamGroups.push({
      id: newBeamGroups.length + 1,
      strokes: strokesInGroup,
      minX: gMinX,
      maxX: gMaxX,
      minY: gMinY,
      maxY: gMaxY,
      cx: gCx,
      cy: gCy,
      measure: seedMeasure,
      hasTriplet,
    });
  }

  // Secondary / partial beam absorption pass: attach shorter 16th/32nd secondary beams & hooks
  // to their matching primary `newBeamGroup` using sloped `beamYAtX` interpolation!
  for (const m of metrics) {
    if (consumed.has(m.index)) continue;
    const meas = findMeasureForPoint(geom, m.cx, m.cy, 6.5);
    if (!meas) continue;
    const ls = meas.lineSpacing;
    if (isSmallDotStroke(m, ls)) continue;
    const straightLen = Math.hypot(m.width, m.height);
    const isPartialBar =
      m.width >= Math.max(7, ls * 0.65) &&
      m.height <= Math.max(ls * 1.4, m.width * 0.78) &&
      countAxisReversals(m.points, 'x', Math.max(4, ls * 0.45)) <= 1 &&
      m.pathLen <= straightLen * 1.48 &&
      m.maxArcSagitta <= Math.max(ls * 0.48, m.width * 0.22);
    if (!isPartialBar) continue;

    let bestBg: BeamGroup | null = null;
    let bestYDist = Infinity;
    for (const bg of newBeamGroups) {
      if (
        bg.measure.measureNumber !== meas.measureNumber ||
        bg.measure.staff !== meas.staff
      ) {
        continue;
      }
      const overlapsHoriz = m.maxX >= bg.minX - ls * 0.8 && m.minX <= bg.maxX + ls * 0.8;
      if (!overlapsHoriz) continue;
      const minYDist = Math.min(...bg.strokes.map((bs) => Math.abs(beamYAtX(bs, m.cx, ls) - m.cy)));
      if (minYDist <= ls * 2.15 && minYDist < bestYDist) {
        bestYDist = minYDist;
        bestBg = bg;
      }
    }
    if (bestBg) {
      bestBg.strokes.push(m);
      bestBg.minX = Math.min(bestBg.minX, m.minX);
      bestBg.maxX = Math.max(bestBg.maxX, m.maxX);
      bestBg.minY = Math.min(bestBg.minY, m.minY);
      bestBg.maxY = Math.max(bestBg.maxY, m.maxY);
      bestBg.cx = (bestBg.minX + bestBg.maxX) / 2;
      bestBg.cy = (bestBg.minY + bestBg.maxY) / 2;
      consumed.add(m.index);
    }
  }

  // =========================================================================
  // 2b) Detect Crescendo (`<`) & Diminuendo (`>`) Hairpins above/below staff
  //     (runs AFTER beam detection so parallel beams are never misread!)
  // =========================================================================
  for (const m of metrics) {
    if (consumed.has(m.index)) continue;
    const measure = findMeasureForPoint(geom, m.cx, m.cy, 8.0);
    if (!measure) continue;
    const ls = measure.lineSpacing;
    const outsideMiddleStaff =
      m.cy <= measure.staffTopY + ls * 1.0 || m.cy >= measure.staffBottomY - ls * 1.0;
    if (!outsideMiddleStaff) continue;

    const hpType = classifySingleStrokeHairpin(m, ls);
    if (hpType) {
      consumed.add(m.index);
      const span = mapHorizontalSpanToMeasures(geom, measure, m.minX, m.maxX);
      const spanLabel =
        span.endMeasure > span.startMeasure
          ? `T.${span.startMeasure}–${span.endMeasure}`
          : `T.${span.startMeasure}`;
      actions.push({
        kind: 'hairpin',
        hairpinType: hpType,
        startMeasure: span.startMeasure,
        endMeasure: span.endMeasure,
        staff: measure.staff,
        x: m.cx,
        y: m.cy,
        confidence: 0.88,
        label: hpType === 'crescendo' ? `Crescendo ${spanLabel}` : `Decrescendo ${spanLabel}`,
      });
    }
  }

  // Also detect 2-stroke `<` / `>` hairpins, rejecting pairs touched by >= 2 vertical stem strokes
  const unconsumedForPairHp = metrics.filter((m) => !consumed.has(m.index));
  for (let i = 0; i < unconsumedForPairHp.length; i++) {
    const a = unconsumedForPairHp[i];
    if (consumed.has(a.index)) continue;
    const mA = findMeasureForPoint(geom, a.cx, a.cy, 8.0);
    if (!mA) continue;
    const ls = mA.lineSpacing;
    for (let j = i + 1; j < unconsumedForPairHp.length; j++) {
      const b = unconsumedForPairHp[j];
      if (consumed.has(b.index)) continue;
      const combinedCy = (Math.min(a.minY, b.minY) + Math.max(a.maxY, b.maxY)) / 2;
      const outsideMiddleStaff =
        combinedCy <= mA.staffTopY + ls * 1.0 || combinedCy >= mA.staffBottomY - ls * 1.0;
      if (!outsideMiddleStaff) continue;

      const hpType = classifyTwoStrokeHairpin(a, b, ls);
      if (hpType) {
        const minX = Math.min(a.minX, b.minX);
        const maxX = Math.max(a.maxX, b.maxX);
        const touchingStems = unconsumedForPairHp.filter(
          (st) =>
            st.index !== a.index &&
            st.index !== b.index &&
            isVerticalStemStroke(st, ls) &&
            st.cx >= minX - ls * 0.6 &&
            st.cx <= maxX + ls * 0.6 &&
            (Math.abs(st.minY - combinedCy) <= ls * 2.2 || Math.abs(st.maxY - combinedCy) <= ls * 2.2)
        );
        if (touchingStems.length >= 2) continue;
        consumed.add(a.index);
        consumed.add(b.index);
        const cx = (minX + maxX) / 2;
        const span = mapHorizontalSpanToMeasures(geom, mA, minX, maxX);
        const spanLabel =
          span.endMeasure > span.startMeasure
            ? `T.${span.startMeasure}–${span.endMeasure}`
            : `T.${span.startMeasure}`;
        actions.push({
          kind: 'hairpin',
          hairpinType: hpType,
          startMeasure: span.startMeasure,
          endMeasure: span.endMeasure,
          staff: mA.staff,
          x: cx,
          y: combinedCy,
          confidence: 0.86,
          label: hpType === 'crescendo' ? `Crescendo ${spanLabel}` : `Decrescendo ${spanLabel}`,
        });
        break;
      }
    }
  }

  // =========================================================================
  // 3) Detect Slur / Tie Arc spanning two existing rendered notes
  // =========================================================================
  for (const m of metrics) {
    if (consumed.has(m.index)) continue;
    const measure = findMeasureForPoint(geom, m.cx, m.cy);
    const ls = measure?.lineSpacing ?? avgLs;
    const isArcShape =
      m.width >= Math.max(22, ls * 2.1) &&
      m.aspect >= 1.35 &&
      m.xReversals === 0 &&
      m.startEndDist >= m.width * 0.78 &&
      m.maxArcSagitta >= Math.max(3.5, ls * 0.32) &&
      m.maxArcSagitta <= m.width * 0.55;

    if (!isArcShape) continue;

    const endSearchRadius = Math.max(26, ls * 3.2);
    const startHit = findNearestNoteHit(geom, m.start.x, m.start.y, endSearchRadius);
    const endHit = findNearestNoteHit(geom, m.end.x, m.end.y, endSearchRadius);

    if (
      startHit &&
      endHit &&
      !startHit.isRest &&
      !endHit.isRest &&
      startHit.staff === endHit.staff &&
      (startHit.measureNumber !== endHit.measureNumber ||
        startHit.noteIndex !== endHit.noteIndex)
    ) {
      consumed.add(m.index);
      const ordered =
        startHit.x <= endHit.x ? [startHit, endHit] : [endHit, startHit];
      actions.push({
        kind: 'slur',
        from: {
          measureNumber: ordered[0].measureNumber,
          noteIndex: ordered[0].noteIndex,
        },
        to: {
          measureNumber: ordered[1].measureNumber,
          noteIndex: ordered[1].noteIndex,
        },
        x: m.cx,
        y: m.cy,
        confidence: 0.86,
        label: 'Bindebogen',
      });
    }
  }

  const coveredBeamStrokeIndices = new Set<number>();
  const countBeamsCoveringX = (
    noteX: number,
    groups: BeamGroup[],
    ls: number
  ): number => {
    let count = 0;
    for (const bg of groups) {
      const bgSpan = Math.max(1, bg.maxX - bg.minX);
      for (const bs of bg.strokes) {
        const isFull = bs.width >= bgSpan * 0.72;
        const pad = isFull ? ls * 0.85 : ls * 0.48;
        if (noteX >= bs.minX - pad && noteX <= bs.maxX + pad) {
          count++;
          coveredBeamStrokeIndices.add(bs.index);
        }
      }
    }
    return count;
  };

  // =========================================================================
  // 4) Per-(measure, staff) Stem-First & Beam-First Column Assembly
  //    (replaces fragile BFS chaining so rapid multi-note runs NEVER drop heads or merge!)
  // =========================================================================
  const activeMetrics = metrics.filter((m) => !consumed.has(m.index));
  const strokesByStaff = new Map<string, { measure: MeasureStaffGeometry; strokes: StrokeMetrics[] }>();
  for (const m of activeMetrics) {
    const meas = findMeasureForPoint(geom, m.cx, m.cy, 5.0);
    if (!meas) continue;
    const key = `${meas.measureNumber}:${meas.staff}`;
    let entry = strokesByStaff.get(key);
    if (!entry) {
      entry = { measure: meas, strokes: [] };
      strokesByStaff.set(key, entry);
    }
    entry.strokes.push(m);
  }

  const clusters: StrokeMetrics[][] = [];

  for (const { measure: meas, strokes } of strokesByStaff.values()) {
    const ls = meas.lineSpacing;
    const rawStems: StrokeMetrics[] = [];
    const rawHeads: Array<{ m: StrokeMetrics; head: HeadCandidate }> = [];
    const others: StrokeMetrics[] = [];

    for (const s of strokes) {
      if (isVerticalStemStroke(s, ls)) {
        rawStems.push(s);
      } else {
        const h = classifyNoteheadStroke(s, ls);
        if (h) rawHeads.push({ m: s, head: h });
        else others.push(s);
      }
    }

    // Protect accidental vertical bars (`#`, `b`, `♮`) sitting strictly left of a notehead/stem
    const noteStems: StrokeMetrics[] = [];
    for (const st of rawStems) {
      const hasRightAnchor =
        rawHeads.some((rh) => rh.m.cx > st.cx + ls * 0.95 && Math.abs(rh.m.cy - st.cy) <= ls * 3.0) ||
        rawStems.some((o) => o !== st && o.cx > st.cx + ls * 0.95 && Math.abs(o.cy - st.cy) <= ls * 3.0);
      const crossesHorizBar = others.some(
        (o) =>
          o.width >= o.height * 0.9 &&
          Math.abs(o.cy - st.cy) <= st.height * 0.7 &&
          o.minX <= st.maxX + ls * 0.5 &&
          o.maxX >= st.minX - ls * 0.5
      );
      const besideVertAcc = rawStems.some(
        (o) => o !== st && Math.abs(o.cx - st.cx) <= ls * 0.95 && Math.abs(o.cy - st.cy) <= ls * 1.4
      );
      if (hasRightAnchor && (crossesHorizBar || besideVertAcc)) {
        others.push(st);
      } else {
        noteStems.push(st);
      }
    }

    // Build stem columns sorted left-to-right (tight ls * 0.32 dedup so rapid 16th stems never merge!)
    interface ColBucket {
      cx: number;
      stems: StrokeMetrics[];
      strokes: StrokeMetrics[];
      heads: StrokeMetrics[];
      hasVirtualStem?: boolean;
    }
    const cols: ColBucket[] = [];
    for (const st of [...noteStems].sort((a, b) => a.cx - b.cx)) {
      const existing = cols.find((c) => c.stems.length > 0 && Math.abs(c.cx - st.cx) <= ls * 0.32);
      if (existing) {
        existing.stems.push(st);
        existing.strokes.push(st);
        existing.cx = existing.stems.reduce((acc, s) => acc + s.cx, 0) / existing.stems.length;
      } else {
        cols.push({ cx: st.cx, stems: [st], strokes: [st], heads: [] });
      }
    }

    // Seed single-stroke attached notehead+stem candidates as their own column so rapid runs never merge
    const unattachedHeads: StrokeMetrics[] = [];
    for (const rh of rawHeads) {
      if (rh.head.hasAttachedStem) {
        cols.push({
          cx: rh.head.cx,
          stems: [],
          strokes: [rh.m],
          heads: [rh.m],
          hasVirtualStem: true,
        });
        continue;
      }
      let bestCol: ColBucket | null = null;
      let bestDist = Infinity;
      for (const col of cols) {
        if (col.stems.length === 0) continue;
        const sMinY = Math.min(...col.stems.map((s) => s.minY));
        const sMaxY = Math.max(...col.stems.map((s) => s.maxY));
        const dx = Math.abs(rh.m.cx - col.cx);
        if (
          dx <= ls * 1.45 &&
          rh.m.cy >= sMinY - ls * 1.15 &&
          rh.m.cy <= sMaxY + ls * 1.15 &&
          dx < bestDist
        ) {
          bestDist = dx;
          bestCol = col;
        }
      }
      if (bestCol) {
        bestCol.heads.push(rh.m);
        bestCol.strokes.push(rh.m);
      } else {
        unattachedHeads.push(rh.m);
      }
    }

    // Rescue stem columns that still have 0 HeadCandidates by grabbing ALL compact strokes hugging the stem
    const usedOthers = new Set<number>();
    for (const col of cols) {
      if (col.heads.length > 0) continue;
      const sMinY = Math.min(...col.stems.map((s) => s.minY));
      const sMaxY = Math.max(...col.stems.map((s) => s.maxY));
      for (const u of others) {
        if (usedOthers.has(u.index)) continue;
        const diagDx = u.end.x - u.start.x;
        const diagDy = u.end.y - u.start.y;
        const isTipFlag =
          diagDx * diagDy > 0 &&
          u.xReversals === 0 &&
          u.yReversals === 0 &&
          u.cx > col.cx + ls * 0.25 &&
          (Math.abs(u.cy - sMinY) <= ls * 1.1 || Math.abs(u.cy - sMaxY) <= ls * 1.1);
        const isRightDot = isSmallDotStroke(u, ls) && u.cx > col.cx + ls * 0.45;
        if (
          !isTipFlag &&
          !isRightDot &&
          u.width <= ls * 2.1 &&
          u.height <= ls * 1.6 &&
          u.pathLen >= ls * 0.3 &&
          Math.abs(u.cx - col.cx) <= ls * 1.35 &&
          u.cy >= sMinY - ls * 0.7 &&
          u.cy <= sMaxY + ls * 0.7
        ) {
          col.heads.push(u);
          col.strokes.push(u);
          usedOthers.add(u.index);
        }
      }
    }

    // Group remaining unattached heads into tight stemless columns (tighter ls * 0.45 under a beam!)
    for (const hm of [...unattachedHeads].sort((a, b) => a.cx - b.cx)) {
      const underBeam = newBeamGroups.some(
        (bg) =>
          bg.measure.measureNumber === meas.measureNumber &&
          bg.measure.staff === meas.staff &&
          hm.cx >= bg.minX - ls * 0.95 &&
          hm.cx <= bg.maxX + ls * 0.95 &&
          Math.abs(hm.cy - beamYAtX(bg.strokes[0], hm.cx, ls)) <= ls * 4.8
      );
      const mergeTol = underBeam ? ls * 0.45 : ls * 0.78;
      const existing = cols.find(
        (c) => c.stems.length === 0 && !c.hasVirtualStem && Math.abs(c.cx - hm.cx) <= mergeTol
      );
      if (existing) {
        existing.heads.push(hm);
        existing.strokes.push(hm);
        existing.cx = existing.heads.reduce((acc, h) => acc + h.cx, 0) / existing.heads.length;
      } else {
        cols.push({ cx: hm.cx, stems: [], strokes: [hm], heads: [hm] });
      }
    }

    cols.sort((a, b) => a.cx - b.cx);

    // Attach remaining non-head, non-stem strokes (ledgers, flags, dots, accidentals) or keep isolated
    const isolatedOthers: StrokeMetrics[] = [];
    for (const u of others) {
      if (usedOthers.has(u.index)) continue;
      if (cols.length === 0) {
        isolatedOthers.push(u);
        continue;
      }
      // Find nearest column horizontally
      let targetCol: ColBucket | null = null;
      let bestScore = Infinity;
      for (const col of cols) {
        const dx = u.cx - col.cx;
        const absDx = Math.abs(dx);
        const hYs = col.heads.length > 0 ? col.heads.map((h) => h.cy) : col.stems.map((s) => s.cy);
        const minY = Math.min(...hYs) - ls * 1.5;
        const maxY = Math.max(...hYs) + ls * 1.5;
        const isLedger =
          isHorizontalBarStroke(u, ls) &&
          u.width <= ls * 2.8 &&
          absDx <= ls * 1.4 &&
          (u.cy > meas.staffBottomY + ls * 0.35 || u.cy < meas.staffTopY - ls * 0.35);
        const isDot =
          isSmallDotStroke(u, ls) && dx >= ls * 0.35 && dx <= ls * 2.2 && u.cy >= minY && u.cy <= maxY;
        const isAcc = dx <= -ls * 0.55 && dx >= -ls * 3.4 && u.cy >= minY - ls * 1.2 && u.cy <= maxY + ls * 1.2;
        const isFlag =
          col.stems.length > 0 &&
          dx >= -ls * 0.4 &&
          dx <= ls * 2.1 &&
          (Math.abs(u.cy - Math.min(...col.stems.map((s) => s.minY))) <= ls * 2.1 ||
            Math.abs(u.cy - Math.max(...col.stems.map((s) => s.maxY))) <= ls * 2.1);

        if (isLedger || isDot || isAcc || isFlag) {
          if (absDx < bestScore) {
            bestScore = absDx;
            targetCol = col;
          }
        }
      }
      if (targetCol) {
        targetCol.strokes.push(u);
      } else {
        isolatedOthers.push(u);
      }
    }

    for (const col of cols) {
      if (col.strokes.length > 0) clusters.push(col.strokes);
    }

    // Group any leftover isolated strokes tightly (e.g. 2-stroke eighth rests, standalone accidentals, '3')
    const isoVisited = new Set<number>();
    for (const seed of isolatedOthers) {
      if (isoVisited.has(seed.index)) continue;
      const isoCluster: StrokeMetrics[] = [];
      const q: StrokeMetrics[] = [seed];
      isoVisited.add(seed.index);
      while (q.length > 0) {
        const cur = q.shift()!;
        isoCluster.push(cur);
        for (const cand of isolatedOthers) {
          if (isoVisited.has(cand.index)) continue;
          if (boxesClose(cur, cand, Math.max(8, ls * 1.05), Math.max(16, ls * 2.0))) {
            isoVisited.add(cand.index);
            q.push(cand);
          }
        }
      }
      clusters.push(isoCluster);
    }
  }

  // Sort clusters chronologically left-to-right per measure/staff
  clusters.sort((a, b) => {
    const aCx = (Math.min(...a.map((s) => s.minX)) + Math.max(...a.map((s) => s.maxX))) / 2;
    const aCy = (Math.min(...a.map((s) => s.minY)) + Math.max(...a.map((s) => s.maxY))) / 2;
    const bCx = (Math.min(...b.map((s) => s.minX)) + Math.max(...b.map((s) => s.maxX))) / 2;
    const bCy = (Math.min(...b.map((s) => s.minY)) + Math.max(...b.map((s) => s.maxY))) / 2;
    const mA = findMeasureForPoint(geom, aCx, aCy);
    const mB = findMeasureForPoint(geom, bCx, bCy);
    const numA = mA?.measureNumber ?? 0;
    const numB = mB?.measureNumber ?? 0;
    if (numA !== numB) return numA - numB;
    const stA = mA?.staff ?? 1;
    const stB = mB?.staff ?? 1;
    if (stA !== stB) return stA - stB;
    return aCx - bCx;
  });

  // Track which emitted insert/chord actions belong to each newBeamGroup (for triplet propagation)
  const actionsByNewBeamGroup = new Map<
    number,
    Array<DirectInkInsertAction | DirectInkChordAction>
  >();
  const orphanTripletStrokes: StrokeMetrics[] = [];
  const pendingBatchAccidentals: Array<{
    measureNumber: number;
    staff: number;
    x: number;
    y: number;
    alter: EditorAccidental;
    ls: number;
  }> = [];

  // Precompute cluster bounding centers so cross-cluster batch accidentals can detect a right neighbor
  const clusterMeta = clusters.map((c) => {
    const minX = Math.min(...c.map((s) => s.minX));
    const maxX = Math.max(...c.map((s) => s.maxX));
    const minY = Math.min(...c.map((s) => s.minY));
    const maxY = Math.max(...c.map((s) => s.maxY));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const m = findMeasureForPoint(geom, cx, cy);
    return { cx, cy, measureNumber: m?.measureNumber ?? -1, staff: m?.staff ?? 1 };
  });

  // =========================================================================
  // 5) Classify each stroke cluster into a musical notation action
  // =========================================================================
  for (let clusterIdx = 0; clusterIdx < clusters.length; clusterIdx++) {
    const cluster = clusters[clusterIdx];
    const allMinX = Math.min(...cluster.map((s) => s.minX));
    const allMaxX = Math.max(...cluster.map((s) => s.maxX));
    const allMinY = Math.min(...cluster.map((s) => s.minY));
    const allMaxY = Math.max(...cluster.map((s) => s.maxY));
    const clusterCx = (allMinX + allMaxX) / 2;
    const clusterCy = (allMinY + allMaxY) / 2;

    const measure = findMeasureForPoint(geom, clusterCx, clusterCy);
    if (!measure) continue;
    const ls = measure.lineSpacing;

    // Count connecting new-batch beams overlapping this cluster horizontally (sloped beamYAtX aware!)
    const matchedBeamGroups = newBeamGroups.filter((bg) => {
      if (bg.measure.measureNumber !== measure.measureNumber || bg.measure.staff !== measure.staff) {
        return false;
      }
      if (clusterCx < bg.minX - ls * 0.95 || clusterCx > bg.maxX + ls * 0.95) return false;
      const primaryBeam = bg.strokes[0];
      const by = primaryBeam ? beamYAtX(primaryBeam, clusterCx, ls) : bg.cy;
      return (
        Math.min(Math.abs(allMinY - by), Math.abs(allMaxY - by)) <= ls * 3.1 ||
        Math.abs(clusterCy - by) <= ls * 4.8
      );
    });
    const overlappingBeams = matchedBeamGroups.reduce((acc, bg) => acc + bg.strokes.length, 0);
    const beamHasTriplet = matchedBeamGroups.some((bg) => bg.hasTriplet);

    // -----------------------------------------------------------------------
    // 5.0) Standalone Accidental (`#`, `b`, `♮`) — retroactive onto existing note
    //      OR deferred for a chord/note drawn immediately to its right in this batch
    // -----------------------------------------------------------------------
    if (
      overlappingBeams === 0 &&
      !clusterLooksLikeNote(cluster, ls) &&
      allMaxX - allMinX <= ls * 2.8 &&
      allMaxY - allMinY >= ls * 0.75 &&
      allMaxY - allMinY <= ls * 4.2
    ) {
      let nearestRightHit: RenderedNoteHit | null = null;
      let bestScore = Infinity;
      for (const h of measure.notes) {
        if (h.isRest) continue;
        const dx = h.x - clusterCx;
        const dy = Math.abs(h.y - clusterCy);
        if (
          dx >= ls * 0.55 &&
          dx <= ls * 3.8 &&
          allMaxX <= h.x + ls * 0.45 &&
          dy <= ls * 2.0
        ) {
          const score = dx + dy * 1.8;
          if (score < bestScore) {
            bestScore = score;
            nearestRightHit = h;
          }
        }
      }
      const hasRightBatchCluster = clusterMeta.some(
        (cm, otherIdx) =>
          otherIdx !== clusterIdx &&
          cm.measureNumber === measure.measureNumber &&
          cm.staff === measure.staff &&
          cm.cx > clusterCx + ls * 0.4 &&
          cm.cx - clusterCx <= ls * 2.5 &&
          Math.abs(cm.cy - clusterCy) <= ls * 1.45
      );
      if (nearestRightHit) {
        const retroAlter = classifyAccidentalGroup(cluster, ls);
        if (retroAlter !== null) {
          const sym = accidentalSymbol(retroAlter);
          actions.push({
            kind: 'accidental',
            target: {
              measureNumber: nearestRightHit.measureNumber,
              noteIndex: nearestRightHit.noteIndex,
            },
            alter: retroAlter,
            x: clusterCx,
            y: nearestRightHit.y,
            confidence: 0.87,
            label: `Vorzeichen ${sym}`,
          });
          continue;
        }
      } else if (hasRightBatchCluster) {
        const batchAlter = classifyAccidentalGroup(cluster, ls);
        if (batchAlter !== null) {
          pendingBatchAccidentals.push({
            measureNumber: measure.measureNumber,
            staff: measure.staff,
            x: clusterCx,
            y: clusterCy,
            alter: batchAlter,
            ls,
          });
          continue;
        }
      }
    }

    // -----------------------------------------------------------------------
    // 5.0b) Retroactive Augmentation Dot (`.` drawn right of an existing note)
    // -----------------------------------------------------------------------
    if (cluster.length === 1 && overlappingBeams === 0) {
      const dotStroke = cluster[0];
      const dotPred = isSmallDotStroke(dotStroke, ls)
        ? { label: 'Dot' as const, confidence: 0.9 }
        : classifyHomusCluster([dotStroke.points]);
      if (dotPred && dotPred.label === 'Dot' && dotPred.confidence >= 0.65) {
        let nearestLeftHit: RenderedNoteHit | null = null;
        let bestDotScore = Infinity;
        for (const h of measure.notes) {
          if (h.isRest) continue;
          const dx = dotStroke.cx - h.x;
          const dy = Math.abs(dotStroke.cy - h.y);
          if (dx >= ls * 0.32 && dx <= ls * 3.4 && dy <= ls * 1.6) {
            const score = dx + dy * 1.8;
            if (score < bestDotScore) {
              bestDotScore = score;
              nearestLeftHit = h;
            }
          }
        }
        if (nearestLeftHit) {
          actions.push({
            kind: 'dot',
            target: {
              measureNumber: nearestLeftHit.measureNumber,
              noteIndex: nearestLeftHit.chordRootNoteIndex ?? nearestLeftHit.noteIndex,
            },
            x: dotStroke.cx,
            y: nearestLeftHit.y,
            confidence: dotPred.confidence,
            label: 'Punktierung (.)',
          });
          continue;
        }
      }
    }

    // -----------------------------------------------------------------------
    // 5.0c) Retroactive Articulations (`.` staccato, `−` tenuto, `>` accent)
    //       drawn strictly ABOVE or BELOW an existing pitched notehead
    // -----------------------------------------------------------------------
    if (cluster.length === 1 && overlappingBeams === 0) {
      const s = cluster[0];
      let nearestVertHit: RenderedNoteHit | null = null;
      let bestArtScore = Infinity;
      for (const h of measure.notes) {
        if (h.isRest) continue;
        const absDx = Math.abs(s.cx - h.x);
        const absDy = Math.abs(s.cy - h.y);
        if (absDx <= ls * 1.25 && absDy >= ls * 0.55 && absDy <= ls * 2.8) {
          const score = absDx * 2.2 + absDy;
          if (score < bestArtScore) {
            bestArtScore = score;
            nearestVertHit = h;
          }
        }
      }
      if (nearestVertHit) {
        const absDx = Math.abs(s.cx - nearestVertHit.x);
        // Staccato dot directly above/below notehead
        if (isSmallDotStroke(s, ls) && absDx <= ls * 0.85) {
          actions.push({
            kind: 'articulation',
            target: {
              measureNumber: nearestVertHit.measureNumber,
              noteIndex: nearestVertHit.chordRootNoteIndex ?? nearestVertHit.noteIndex,
            },
            articulation: 'staccato',
            x: s.cx,
            y: s.cy,
            confidence: 0.86,
            label: 'Staccato (·)',
          });
          continue;
        }
        // Tenuto horizontal bar directly above/below notehead
        if (isHorizontalBarStroke(s, ls) && s.width <= ls * 2.0 && absDx <= ls * 1.1) {
          actions.push({
            kind: 'articulation',
            target: {
              measureNumber: nearestVertHit.measureNumber,
              noteIndex: nearestVertHit.chordRootNoteIndex ?? nearestVertHit.noteIndex,
            },
            articulation: 'tenuto',
            x: s.cx,
            y: s.cy,
            confidence: 0.84,
            label: 'Tenuto (−)',
          });
          continue;
        }
        // Accent (`>`) compact right-pointing chevron above/below notehead
        const xRevsAcc = countAxisReversals(s.points, 'x', Math.max(2, ls * 0.18));
        if (
          s.width >= ls * 0.65 &&
          s.width <= ls * 2.45 &&
          s.height >= ls * 0.4 &&
          s.height <= ls * 1.9 &&
          xRevsAcc === 1
        ) {
          const band = Math.max(2.5, s.width * 0.32);
          const leftPts = s.points.filter((p) => p.x <= s.minX + band);
          const rightPts = s.points.filter((p) => p.x >= s.maxX - band);
          const spreadY = (pts: InkPoint[]) => {
            if (!pts.length) return 0;
            let lo = Infinity;
            let hi = -Infinity;
            for (const p of pts) {
              if (p.y < lo) lo = p.y;
              if (p.y > hi) hi = p.y;
            }
            return hi - lo;
          };
          if (leftPts.length && rightPts.length && spreadY(leftPts) >= Math.max(ls * 0.35, spreadY(rightPts) * 1.6)) {
            actions.push({
              kind: 'articulation',
              target: {
                measureNumber: nearestVertHit.measureNumber,
                noteIndex: nearestVertHit.chordRootNoteIndex ?? nearestVertHit.noteIndex,
              },
              articulation: 'accent',
              x: s.cx,
              y: s.cy,
              confidence: 0.85,
              label: 'Akzent (>)',
            });
            continue;
          }
        }
      }
    }

    // Hold compact standalone `"3"` strokes that sit near a new beam group so they aren't misread as quarter rests
    if (
      cluster.length === 1 &&
      overlappingBeams === 0 &&
      isTripletDigitStroke(cluster[0], ls) &&
      newBeamGroups.some(
        (bg) =>
          bg.measure.measureNumber === measure.measureNumber &&
          bg.measure.staff === measure.staff &&
          cluster[0].cx >= bg.minX - ls * 1.6 &&
          cluster[0].cx <= bg.maxX + ls * 1.6
      )
    ) {
      orphanTripletStrokes.push(cluster[0]);
      continue;
    }

    // -----------------------------------------------------------------------
    // 5a) Check Rest gestures first (HOMUS classifier + geometric fallbacks)
    // -----------------------------------------------------------------------
    if (cluster.length <= 2 && overlappingBeams === 0) {
      const restPred = classifyHomusCluster(cluster.map((s) => s.points));
      if (restPred && restPred.confidence >= 0.72) {
        let restDur: EditorDuration | null = null;
        if (restPred.label === 'Quarter-Rest') {
          const rejectQuarterRest =
            cluster.length === 1 &&
            (() => {
              const s0 = cluster[0];
              const sc = isScribbleGestureMetrics(s0, ls);
              const revStep = Math.max(2.0, ls * 0.18);
              const xRevs = countAxisReversals(s0.points, 'x', revStep);
              const yRevs = countAxisReversals(s0.points, 'y', revStep);
              return (
                !!sc ||
                yRevs >= 2 ||
                xRevs >= 4 ||
                s0.pathLen >= Math.max(s0.width, s0.height) * 2.5
              );
            })();
          if (!rejectQuarterRest) restDur = 'quarter';
        }
        else if (restPred.label === 'Eighth-Rest') restDur = 'eighth';
        else if (restPred.label === 'Sixteenth-Rest') restDur = '16th';
        else if (restPred.label === 'Thirty-Two-Rest') restDur = '32nd';
        else if (
          restPred.label === 'Whole-Half-Rest' &&
          clusterCy >= measure.staffTopY - ls * 0.5 &&
          clusterCy <= measure.staffBottomY + ls * 0.5
        ) {
          const staffStep = Math.round((measure.staffBottomY - clusterCy) / (ls / 2));
          restDur = staffStep >= 5 ? 'whole' : 'half';
        }
        if (restDur) {
          const placement = resolvePointerPlacement(geom, clusterCx, clusterCy, 'single', true);
          if (placement) {
            actions.push({
              kind: 'insert',
              measureNumber: placement.measureNumber,
              staff: placement.staff,
              placementKind: 'single',
              step: placement.step,
              octave: placement.octave,
              alter: null,
              durationType: restDur,
              dotted: false,
              isRest: true,
              atNoteIndex: placement.insertAtNoteIndex,
              x: clusterCx,
              y: clusterCy,
              confidence: restPred.confidence,
              label: REST_LABEL[restDur],
            });
            continue;
          }
        }
      }
    }

    if (cluster.length === 1 && overlappingBeams === 0) {
      const s = cluster[0];

      // Half / Whole rest: short flat horizontal dash inside the staff
      if (
        isHorizontalBarStroke(s, ls) &&
        s.width <= ls * 2.6 &&
        s.cy >= measure.staffTopY - ls * 0.5 &&
        s.cy <= measure.staffBottomY + ls * 0.5
      ) {
        const staffStep = Math.round((measure.staffBottomY - s.cy) / (ls / 2));
        const durType: EditorDuration = staffStep >= 5 ? 'whole' : 'half';
        const placement = resolvePointerPlacement(geom, s.cx, s.cy, 'single', true);
        if (placement) {
          actions.push({
            kind: 'insert',
            measureNumber: placement.measureNumber,
            staff: placement.staff,
            placementKind: 'single',
            step: placement.step,
            octave: placement.octave,
            alter: null,
            durationType: durType,
            dotted: false,
            isRest: true,
            atNoteIndex: placement.insertAtNoteIndex,
            x: s.cx,
            y: s.cy,
            confidence: 0.84,
            label: REST_LABEL[durType],
          });
          continue;
        }
      }

      // Quarter rest: tall narrow vertical zig-zag drawn top-to-bottom (never matches back-and-forth scribbles)
      const qRevStep = Math.max(2.5, ls * 0.22);
      const xRevs = countAxisReversals(s.points, 'x', qRevStep);
      const yRevs = countAxisReversals(s.points, 'y', qRevStep);
      if (
        !isScribbleGestureMetrics(s, ls) &&
        s.height >= ls * 1.75 &&
        s.width <= s.height * 0.78 &&
        s.end.y > s.start.y + s.height * 0.35 &&
        yRevs <= 1 &&
        xRevs >= 2 &&
        xRevs <= 3 &&
        s.pathLen >= s.height * 1.32 &&
        s.pathLen <= s.height * 2.55
      ) {
        const placement = resolvePointerPlacement(geom, s.cx, s.cy, 'single', true);
        if (placement) {
          actions.push({
            kind: 'insert',
            measureNumber: placement.measureNumber,
            staff: placement.staff,
            placementKind: 'single',
            step: placement.step,
            octave: placement.octave,
            alter: null,
            durationType: 'quarter',
            dotted: false,
            isRest: true,
            atNoteIndex: placement.insertAtNoteIndex,
            x: s.cx,
            y: s.cy,
            confidence: 0.82,
            label: REST_LABEL.quarter,
          });
          continue;
        }
      }

      // Eighth rest: diagonal slash down-left with small hook near top-left
      const goesDownLeft =
        s.end.y > s.start.y + ls * 0.8 &&
        s.end.x < s.start.x + ls * 0.2 &&
        s.height >= ls * 1.3 &&
        s.width >= ls * 0.45 &&
        s.width <= s.height * 1.15 &&
        xRevs === 1;
      if (goesDownLeft) {
        const placement = resolvePointerPlacement(geom, s.cx, s.cy, 'single', true);
        if (placement) {
          actions.push({
            kind: 'insert',
            measureNumber: placement.measureNumber,
            staff: placement.staff,
            placementKind: 'single',
            step: placement.step,
            octave: placement.octave,
            alter: null,
            durationType: 'eighth',
            dotted: false,
            isRest: true,
            atNoteIndex: placement.insertAtNoteIndex,
            x: s.cx,
            y: s.cy,
            confidence: 0.78,
            label: REST_LABEL.eighth,
          });
          continue;
        }
      }
    }

    // Also detect 2-stroke eighth rest (diagonal slash + small top-left dot/hook)
    if (cluster.length === 2 && overlappingBeams === 0) {
      const sortedByLen = [...cluster].sort((a, b) => b.pathLen - a.pathLen);
      const [slash, hook] = sortedByLen;
      const isDiagSlash =
        slash.height >= ls * 1.3 &&
        slash.width >= ls * 0.4 &&
        slash.start.x > slash.end.x &&
        slash.end.y > slash.start.y &&
        slash.xReversals === 0 &&
        slash.pathLen <= Math.hypot(slash.width, slash.height) * 1.35;
      const isTopLeftHook =
        hook.width <= ls * 0.9 &&
        hook.height <= ls * 0.9 &&
        hook.cx <= slash.cx + ls * 0.25 &&
        hook.cy <= slash.cy;
      if (isDiagSlash && isTopLeftHook) {
        const placement = resolvePointerPlacement(geom, slash.cx, slash.cy, 'single', true);
        if (placement) {
          actions.push({
            kind: 'insert',
            measureNumber: placement.measureNumber,
            staff: placement.staff,
            placementKind: 'single',
            step: placement.step,
            octave: placement.octave,
            alter: null,
            durationType: 'eighth',
            dotted: false,
            isRest: true,
            atNoteIndex: placement.insertAtNoteIndex,
            x: slash.cx,
            y: slash.cy,
            confidence: 0.8,
            label: REST_LABEL.eighth,
          });
          continue;
        }
      }
    }

    // -----------------------------------------------------------------------
    // 5b) Separate stems, noteheads, dots, flags, and accidentals
    // -----------------------------------------------------------------------
    const stems: StrokeMetrics[] = [];
    const heads: HeadCandidate[] = [];
    const unassigned: StrokeMetrics[] = [];

    for (const s of cluster) {
      if (isVerticalStemStroke(s, ls)) {
        stems.push(s);
        continue;
      }
      const head = classifyNoteheadStroke(s, ls);
      if (head) {
        heads.push(head);
        continue;
      }
      unassigned.push(s);
    }

    // If a cluster has multiple strokes to the left of a clear notehead+stem, some strokes
    // (like `#` vertical bars or `b` stem) might have landed in `stems` or `heads`!
    // Identify primary note column X:
    if (heads.length === 0) {
      // Fallback: collect ALL compact strokes hugging the stem (so chord stacks of slashes/blobs aren't reduced to 1 note)
      if (stems.length > 0 && unassigned.length > 0) {
        const mainStem = stems[0];
        const stemHugging = unassigned.filter(
          (u) =>
            u.width <= ls * 2.1 &&
            u.height <= ls * 1.5 &&
            u.pathLen >= ls * 0.35 &&
            Math.abs(u.cx - mainStem.cx) <= ls * 1.3 &&
            u.cy >= mainStem.minY - ls * 0.65 &&
            u.cy <= mainStem.maxY + ls * 0.65 &&
            !(isSmallDotStroke(u, ls) && u.cx > mainStem.cx + ls * 0.45)
        );
        if (stemHugging.length > 0) {
          const used = new Set(stemHugging);
          for (const hStroke of stemHugging) {
            heads.push({
              cx: hStroke.cx,
              cy: hStroke.cy,
              width: hStroke.width,
              height: hStroke.height,
              isHollow: false,
              hasAttachedStem: false,
              strokeIndex: hStroke.index,
            });
          }
          for (let ui = unassigned.length - 1; ui >= 0; ui--) {
            if (used.has(unassigned[ui])) unassigned.splice(ui, 1);
          }
        }
      }
      if (heads.length === 0) continue;
    }

    // Separate true noteheads from small right-side augmentation dots and left-side accidental pieces
    // Sort heads left-to-right; noteheads sit in the main vertical column (usually rightmost non-dot column)
    const primaryHeadX = (() => {
      // Prefer heads that aren't tiny dots
      const solidHeads = heads.filter(
        (h) => !(h.width <= ls * 0.55 && h.height <= ls * 0.55)
      );
      const pool = solidHeads.length > 0 ? solidHeads : heads;
      // Pick the X column with the most heads (or rightmost if tied, since accidentals sit to the left!)
      let bestX = pool[pool.length - 1].cx;
      let bestCount = 0;
      for (const h of pool) {
        const count = pool.filter((o) => Math.abs(o.cx - h.cx) <= ls * 1.1).length;
        if (count > bestCount || (count === bestCount && h.cx > bestX)) {
          bestCount = count;
          bestX = h.cx;
        }
      }
      return bestX;
    })();

    const finalHeads: HeadCandidate[] = [];
    const dotStrokes: StrokeMetrics[] = [];
    const leftAccidentalStrokes: StrokeMetrics[] = [];
    const flagCandidates: StrokeMetrics[] = [];
    const ledgerLineStrokes: StrokeMetrics[] = [];

    for (const h of heads) {
      const m = cluster.find((s) => s.index === h.strokeIndex)!;
      if (h.cx > primaryHeadX + ls * 0.65 && isSmallDotStroke(m, ls)) {
        dotStrokes.push(m);
      } else if (
        h.cx < primaryHeadX - ls * 1.55 &&
        heads.some((o) => o !== h && Math.abs(o.cy - h.cy) <= ls * 0.75)
      ) {
        leftAccidentalStrokes.push(m);
      } else {
        finalHeads.push(h);
      }
    }

    if (finalHeads.length === 0) continue;

    const headAvgX = finalHeads.reduce((acc, h) => acc + h.cx, 0) / finalHeads.length;
    const headMinY = Math.min(...finalHeads.map((h) => h.cy));
    const headMaxY = Math.max(...finalHeads.map((h) => h.cy));

    // Re-classify stems: vertical strokes far to the LEFT of `headAvgX` belong to an accidental (`#`, `b`, `♮`), not the note stem!
    const noteStems: StrokeMetrics[] = [];
    for (const st of stems) {
      if (st.cx < headAvgX - ls * 1.0) {
        leftAccidentalStrokes.push(st);
      } else {
        noteStems.push(st);
      }
    }

    // Classify remaining unassigned strokes into dots (right of head), accidentals (left of head), or flags (near stem tip)
    const activeStem = noteStems[0];
    const hasStem =
      noteStems.length > 0 || finalHeads.some((h) => h.hasAttachedStem);

    let stemTipY: number | undefined;
    if (activeStem) {
      const distTop = Math.abs(activeStem.minY - headMinY);
      const distBot = Math.abs(activeStem.maxY - headMaxY);
      stemTipY = distTop > distBot ? activeStem.minY : activeStem.maxY;
    } else {
      stemTipY = finalHeads.find((h) => h.stemEndY !== undefined)?.stemEndY;
    }

    for (const u of unassigned) {
      const isLedger =
        isHorizontalBarStroke(u, ls) &&
        u.width <= ls * 2.8 &&
        (u.cy > measure.staffBottomY + ls * 0.35 || u.cy < measure.staffTopY - ls * 0.35) &&
        finalHeads.some(
          (fh) => Math.abs(u.cx - fh.cx) <= ls * 1.4 && Math.abs(u.cy - fh.cy) <= ls * 0.9
        );
      if (isLedger) {
        ledgerLineStrokes.push(u);
      } else if (
        isSmallDotStroke(u, ls) &&
        u.cx > headAvgX + ls * 0.45 &&
        u.cy >= headMinY - ls * 1.1 &&
        u.cy <= headMaxY + ls * 1.1
      ) {
        dotStrokes.push(u);
      } else if (u.cx < headAvgX - ls * 0.85) {
        leftAccidentalStrokes.push(u);
      } else if (
        hasStem &&
        stemTipY !== undefined &&
        Math.abs(u.cy - stemTipY) <= ls * 2.1 &&
        u.cx >= headAvgX - ls * 0.6
      ) {
        flagCandidates.push(u);
      }
    }

    // Reclassify a bottom-tip `/` stroke strictly to the right of a downward stem as a flag
    // (when the true notehead sits near the top end of the stem) so it never forms a fake chord.
    if (activeStem && finalHeads.length >= 2) {
      const hasTopHead = finalHeads.some((fh) => fh.cy <= activeStem.minY + ls * 1.4);
      if (hasTopHead) {
        for (let hi = finalHeads.length - 1; hi >= 0; hi--) {
          const fh = finalHeads[hi];
          const fm = cluster.find((s) => s.index === fh.strokeIndex);
          if (
            fm &&
            fm.minX >= activeStem.cx - ls * 0.35 &&
            fh.cx > activeStem.cx + ls * 0.35 &&
            Math.abs(fh.cy - activeStem.maxY) <= ls * 1.35 &&
            fh.cy > activeStem.minY + ls * 1.4
          ) {
            finalHeads.splice(hi, 1);
            flagCandidates.push(fm);
          }
        }
      }
    }

    if (finalHeads.length === 0) continue;

    // Ledger-line-aware pitch resolution:
    // A notehead drawn below the bottom staff line WITHOUT a ledger line snaps to the space just
    // beneath the staff (Treble D4 / Bass F2) instead of drifting down to C4 / B3.
    const resolveInkHeadPitch = (
      headCx: number,
      headCy: number,
      colLedgers: StrokeMetrics[] = ledgerLineStrokes
    ): ReturnType<typeof staffYToPitch> => {
      const nearLedger = colLedgers.find(
        (l) => Math.abs(l.cx - headCx) <= ls * 1.4 && Math.abs(l.cy - headCy) <= ls * 0.9
      );
      if (headCy > measure.staffBottomY + ls * 0.15) {
        if (!nearLedger && headCy <= measure.staffBottomY + ls * 1.4) {
          return staffYToPitch(
            measure.staffBottomY + ls * 0.5,
            measure.clef,
            measure.staffBottomY,
            ls
          );
        }
        if (nearLedger && Math.abs(headCy - nearLedger.cy) <= ls * 0.35) {
          const raw = staffYToPitch(nearLedger.cy, measure.clef, measure.staffBottomY, ls);
          const evenStep =
            raw.staffStepOffset % 2 !== 0
              ? raw.staffStepOffset <= -1
                ? raw.staffStepOffset - 1
                : raw.staffStepOffset
              : raw.staffStepOffset;
          const evenY = measure.staffBottomY - evenStep * (ls / 2);
          return staffYToPitch(evenY, measure.clef, measure.staffBottomY, ls);
        }
      } else if (headCy < measure.staffTopY - ls * 0.15) {
        if (!nearLedger && headCy >= measure.staffTopY - ls * 1.4) {
          return staffYToPitch(
            measure.staffTopY - ls * 0.5,
            measure.clef,
            measure.staffBottomY,
            ls
          );
        }
        if (nearLedger && Math.abs(headCy - nearLedger.cy) <= ls * 0.35) {
          const raw = staffYToPitch(nearLedger.cy, measure.clef, measure.staffBottomY, ls);
          const evenStep =
            raw.staffStepOffset % 2 !== 0
              ? raw.staffStepOffset >= 9
                ? raw.staffStepOffset + 1
                : raw.staffStepOffset
              : raw.staffStepOffset;
          const evenY = measure.staffBottomY - evenStep * (ls / 2);
          return staffYToPitch(evenY, measure.clef, measure.staffBottomY, ls);
        }
      }
      return staffYToPitch(headCy, measure.clef, measure.staffBottomY, ls);
    };

    // Helper emitting one vertical note/chord column (used for normal clusters & multi-stem splits)
    const emitColumn = (
      colHeads: HeadCandidate[],
      colStems: StrokeMetrics[],
      colDots: StrokeMetrics[],
      colAccStrokes: StrokeMetrics[],
      colFlags: StrokeMetrics[],
      colLedgers: StrokeMetrics[],
      colStrokesForHomus: StrokeMetrics[]
    ) => {
      if (colHeads.length === 0) return;
      const colHeadAvgX = colHeads.reduce((acc, h) => acc + h.cx, 0) / colHeads.length;
      const colHeadMinY = Math.min(...colHeads.map((h) => h.cy));
      const colHeadMaxY = Math.max(...colHeads.map((h) => h.cy));
      const colHasStem = colStems.length > 0 || colHeads.some((h) => h.hasAttachedStem);
      const colRefX = colStems.length > 0 ? (colStems[0].cx + colHeadAvgX) / 2 : colHeadAvgX;
      const colBeams =
        matchedBeamGroups.length > 0
          ? countBeamsCoveringX(colRefX, matchedBeamGroups, ls)
          : 0;
      const colBeamGroupId =
        matchedBeamGroups.length > 0 && colBeams > 0 ? matchedBeamGroups[0].id : undefined;
      const colPlacementMode: 'auto' | 'single' =
        matchedBeamGroups.length > 0 ? 'single' : 'auto';

      const dotted = colDots.length > 0;
      const accSubGroups: StrokeMetrics[][] = [];
      if (colAccStrokes.length > 0) {
        const sortedAcc = [...colAccStrokes].sort((a, b) => a.cy - b.cy);
        for (const st of sortedAcc) {
          const matchGroup = accSubGroups.find((grp) => {
            const avgY = grp.reduce((acc, g) => acc + g.cy, 0) / grp.length;
            return Math.abs(st.cy - avgY) <= ls * 1.9;
          });
          if (matchGroup) matchGroup.push(st);
          else accSubGroups.push([st]);
        }
      }
      const classifiedAccidentals: Array<{ alter: EditorAccidental; cy: number }> = [];
      for (const grp of accSubGroups) {
        const a = classifyAccidentalGroup(grp, ls);
        if (a !== null) {
          const cy = grp.reduce((acc, g) => acc + g.cy, 0) / grp.length;
          classifiedAccidentals.push({ alter: a, cy });
        }
      }
      const alter: EditorAccidental = classifiedAccidentals[0]?.alter ?? null;
      const flagOrBeamCount = colFlags.length + colBeams;
      const allHollow = colHeads.every((h) => h.isHollow);

      let durationType: EditorDuration;
      if (allHollow && !colHasStem && flagOrBeamCount === 0) {
        durationType = 'whole';
      } else if (allHollow && colHasStem && flagOrBeamCount === 0) {
        durationType = 'half';
      } else {
        durationType = durationFromFlagsOrBeams(flagOrBeamCount);
      }

      // Refine single-note duration via HOMUS-2.0 online stroke classifier when confident
      if (
        colHeads.length === 1 &&
        colBeams === 0 &&
        colAccStrokes.length === 0 &&
        colStrokesForHomus.length > 0
      ) {
        const notePred = classifyHomusCluster(colStrokesForHomus.map((s) => s.points));
        if (notePred && notePred.confidence >= 0.75) {
          const durMap: Partial<Record<typeof notePred.label, EditorDuration>> = {
            'Whole-Note': 'whole',
            'Half-Note': 'half',
            'Quarter-Note': 'quarter',
            'Eighth-Note': 'eighth',
            'Sixteenth-Note': '16th',
            'Thirty-Two-Note': '32nd',
          };
          const mapped = durMap[notePred.label];
          if (mapped) durationType = mapped;
        }
      }

      if (colHeads.length >= 2) {
        const chordNotes: Array<{
          step: string;
          octave: number;
          alter: EditorAccidental;
          y: number;
        }> = [];
        const seenPitch = new Set<string>();
        const sortedHeads = [...colHeads].sort((a, b) => b.cy - a.cy);

        for (const h of sortedHeads) {
          const p = resolveInkHeadPitch(h.cx, h.cy, colLedgers);
          const key = `${p.step}:${p.octave}`;
          if (seenPitch.has(key)) continue;
          seenPitch.add(key);
          chordNotes.push({
            step: p.step,
            octave: p.octave,
            alter: null,
            y: p.snapY,
          });
        }

        const assignedNoteIndices = new Set<number>();
        for (const acc of classifiedAccidentals) {
          let bestIdx = -1;
          let bestDist = Infinity;
          for (let ni = 0; ni < chordNotes.length; ni++) {
            const d = Math.abs(chordNotes[ni].y - acc.cy);
            if (d <= ls * 1.85 && (!assignedNoteIndices.has(ni) || bestIdx === -1)) {
              if (d < bestDist) {
                bestDist = d;
                bestIdx = ni;
              }
            }
          }
          if (bestIdx >= 0) {
            chordNotes[bestIdx].alter = acc.alter;
            assignedNoteIndices.add(bestIdx);
          }
        }

        if (chordNotes.length >= 2) {
          const anchorPlacement = resolvePointerPlacement(
            geom,
            colHeadAvgX,
            chordNotes[0].y,
            colPlacementMode,
            false
          );
          const pitchNames = chordNotes
            .map((n) => formatPitchLabel(n.step, n.octave, n.alter))
            .join('+');
          const chordAction: DirectInkChordAction = {
            kind: 'chord',
            measureNumber: anchorPlacement?.measureNumber ?? measure.measureNumber,
            staff: anchorPlacement?.staff ?? measure.staff,
            notes: chordNotes,
            durationType,
            dotted,
            isTriplet: beamHasTriplet || undefined,
            beamGroupId: colBeamGroupId,
            hasOwnStem: colHasStem,
            chordTargetNoteIndex:
              anchorPlacement?.placementKind === 'chord'
                ? anchorPlacement.chordTargetNoteIndex
                : undefined,
            atNoteIndex:
              anchorPlacement?.placementKind === 'single'
                ? anchorPlacement.insertAtNoteIndex
                : undefined,
            targetBeatOffset:
              anchorPlacement?.placementKind === 'single'
                ? anchorPlacement.targetBeatOffset
                : undefined,
            x: colHeadAvgX,
            y: (colHeadMinY + colHeadMaxY) / 2,
            confidence: 0.86,
            label: `${pitchNames} Akkord${beamHasTriplet ? ' ³' : ''}`,
          };
          actions.push(chordAction);
          for (const bg of matchedBeamGroups) {
            if (colBeamGroupId === bg.id) {
              const list = actionsByNewBeamGroup.get(bg.id) ?? [];
              list.push(chordAction);
              actionsByNewBeamGroup.set(bg.id, list);
            }
          }
          return;
        }
      }

      const head = colHeads[0];
      const resolvedPitch = resolveInkHeadPitch(head.cx, head.cy, colLedgers);

      // Detect compact slashed Grace Note (acciaccatura): short stem + small head + diagonal `/` crossing stem mid-height
      let isGrace = false;
      if (colBeams === 0 && colStems.length > 0 && head.width <= ls * 1.15) {
        const stem0 = colStems[0];
        if (stem0.height <= ls * 2.15) {
          const crossingSlash = [...colFlags, ...colAccStrokes].find(
            (s) =>
              s.width >= ls * 0.35 &&
              s.width <= ls * 1.5 &&
              s.minX < stem0.cx &&
              s.maxX > stem0.cx &&
              s.cy > stem0.minY + stem0.height * 0.15 &&
              s.cy < stem0.maxY - stem0.height * 0.15 &&
              (s.end.x - s.start.x) * (s.end.y - s.start.y) < 0
          );
          if (crossingSlash) {
            isGrace = true;
            durationType = 'eighth';
          }
        }
      }

      const placement = resolvePointerPlacement(
        geom,
        head.cx,
        resolvedPitch.snapY,
        colPlacementMode,
        false
      );
      if (!placement) return;

      const pitchStr = formatPitchLabel(resolvedPitch.step, resolvedPitch.octave, alter);
      const glyph = DURATION_GLYPH[durationType] ?? '♩';
      const dotStr = dotted ? '.' : '';
      const chordSuffix = !isGrace && placement.placementKind === 'chord' ? ' (Akkord)' : '';
      const tripletSuffix = !isGrace && beamHasTriplet ? ' ³' : '';

      // If drawn directly over an existing rest (leading, interior, or trailing), target that
      // exact rest's noteIndex and beatOffset for true in-place non-sequential replacement!
      let targetAtIdx = placement.insertAtNoteIndex;
      let targetBeatOff =
        placement.placementKind === 'single' ? placement.targetBeatOffset : undefined;
      if (placement.placementKind === 'single') {
        const restHit = measure.notes
          .filter((h) => h.isRest && h.staff === placement.staff)
          .find((h) => Math.abs(h.x - head.cx) <= Math.max(ls * 2.2, h.width * 0.85));
        if (restHit) {
          targetAtIdx = restHit.noteIndex;
          if (typeof restHit.beatOffset === 'number' && Number.isFinite(restHit.beatOffset)) {
            targetBeatOff = Math.round(restHit.beatOffset * 2) / 2;
          }
        }
      }

      const insertAction: DirectInkInsertAction = {
        kind: 'insert',
        measureNumber: placement.measureNumber,
        staff: placement.staff,
        placementKind: isGrace ? 'single' : placement.placementKind,
        step: resolvedPitch.step,
        octave: resolvedPitch.octave,
        alter,
        durationType,
        dotted: isGrace ? false : dotted,
        isRest: false,
        isGrace: isGrace || undefined,
        isTriplet: !isGrace && beamHasTriplet ? true : undefined,
        beamGroupId: isGrace ? undefined : colBeamGroupId,
        hasOwnStem: colHasStem,
        chordTargetNoteIndex: isGrace ? undefined : placement.chordTargetNoteIndex,
        atNoteIndex: targetAtIdx,
        targetBeatOffset: targetBeatOff,
        x: placement.snapX,
        y: resolvedPitch.snapY,
        confidence: colHasStem || allHollow ? 0.88 : 0.78,
        label: isGrace
          ? `${pitchStr} ♪ (Vorschlag)`
          : `${pitchStr} ${glyph}${dotStr}${tripletSuffix}${chordSuffix}`,
      };
      actions.push(insertAction);
      for (const bg of matchedBeamGroups) {
        if (colBeamGroupId === bg.id) {
          const list = actionsByNewBeamGroup.get(bg.id) ?? [];
          list.push(insertAction);
          actionsByNewBeamGroup.set(bg.id, list);
        }
      }
    };

    // Multi-stem splitter: deduplicate `noteStems` horizontally within `ls * 0.32` sorted left-to-right.
    // If >= 2 distinct stems exist inside one cluster, split into independent melodic columns!
    const distinctStems: StrokeMetrics[] = [];
    for (const st of [...noteStems].sort((a, b) => a.cx - b.cx)) {
      if (distinctStems.every((ds) => Math.abs(ds.cx - st.cx) > ls * 0.32)) {
        distinctStems.push(st);
      }
    }

    if (distinctStems.length >= 2) {
      const nearestStemIdx = (xVal: number): number => {
        let best = 0;
        let bestD = Infinity;
        for (let si = 0; si < distinctStems.length; si++) {
          const d = Math.abs(xVal - distinctStems[si].cx);
          if (d < bestD) {
            bestD = d;
            best = si;
          }
        }
        return best;
      };
      const buckets = distinctStems.map(() => ({
        heads: [] as HeadCandidate[],
        stems: [] as StrokeMetrics[],
        dots: [] as StrokeMetrics[],
        accs: [] as StrokeMetrics[],
        flags: [] as StrokeMetrics[],
        ledgers: [] as StrokeMetrics[],
        raw: [] as StrokeMetrics[],
      }));
      for (const st of noteStems) {
        const bi = nearestStemIdx(st.cx);
        buckets[bi].stems.push(st);
        buckets[bi].raw.push(st);
      }
      for (const h of finalHeads) {
        const bi = nearestStemIdx(h.cx);
        buckets[bi].heads.push(h);
        const hm = cluster.find((s) => s.index === h.strokeIndex);
        if (hm) buckets[bi].raw.push(hm);
      }
      for (const d of dotStrokes) buckets[nearestStemIdx(d.cx)].dots.push(d);
      for (const a of leftAccidentalStrokes) buckets[nearestStemIdx(a.cx)].accs.push(a);
      for (const f of flagCandidates) buckets[nearestStemIdx(f.cx)].flags.push(f);
      for (const l of ledgerLineStrokes) buckets[nearestStemIdx(l.cx)].ledgers.push(l);

      for (const b of buckets) {
        emitColumn(b.heads, b.stems, b.dots, b.accs, b.flags, b.ledgers, b.raw);
      }
      continue;
    }

    // Beamed horizontal spread splitter: if a beamed cluster has >= 2 heads spread horizontally
    // (> ls * 1.1), split into separate X columns (<= ls * 0.85) so beamed runs never collapse!
    const minHeadX = Math.min(...finalHeads.map((h) => h.cx));
    const maxHeadX = Math.max(...finalHeads.map((h) => h.cx));
    if (matchedBeamGroups.length > 0 && finalHeads.length >= 2 && maxHeadX - minHeadX > ls * 1.1) {
      const headCols: Array<{ cx: number; heads: HeadCandidate[] }> = [];
      for (const h of [...finalHeads].sort((a, b) => a.cx - b.cx)) {
        const matchCol = headCols.find((hc) => Math.abs(hc.cx - h.cx) <= ls * 0.85);
        if (matchCol) {
          matchCol.heads.push(h);
          matchCol.cx = matchCol.heads.reduce((acc, hh) => acc + hh.cx, 0) / matchCol.heads.length;
        } else {
          headCols.push({ cx: h.cx, heads: [h] });
        }
      }
      if (headCols.length >= 2) {
        const nearestColIdx = (xVal: number): number => {
          let best = 0;
          let bestD = Infinity;
          for (let ci = 0; ci < headCols.length; ci++) {
            const d = Math.abs(xVal - headCols[ci].cx);
            if (d < bestD) {
              bestD = d;
              best = ci;
            }
          }
          return best;
        };
        for (let ci = 0; ci < headCols.length; ci++) {
          const hc = headCols[ci];
          const colStems = noteStems.filter((s) => nearestColIdx(s.cx) === ci);
          const colDots = dotStrokes.filter((d) => nearestColIdx(d.cx) === ci);
          const colAccs = leftAccidentalStrokes.filter((a) => nearestColIdx(a.cx) === ci);
          const colFlags = flagCandidates.filter((f) => nearestColIdx(f.cx) === ci);
          const colLedgers = ledgerLineStrokes.filter((l) => nearestColIdx(l.cx) === ci);
          const rawStrokes = hc.heads
            .map((h) => cluster.find((s) => s.index === h.strokeIndex))
            .filter((s): s is StrokeMetrics => !!s);
          emitColumn(hc.heads, colStems, colDots, colAccs, colFlags, colLedgers, rawStrokes);
        }
        continue;
      }
    }

    emitColumn(
      finalHeads,
      noteStems,
      dotStrokes,
      leftAccidentalStrokes,
      flagCandidates,
      ledgerLineStrokes,
      cluster
    );
  }

  // Upgrade the nearest note in a beam group if a short partial beam stroke narrowly missed every note X
  for (const bg of newBeamGroups) {
    const groupActions = actionsByNewBeamGroup.get(bg.id);
    if (!groupActions || groupActions.length === 0) continue;
    const ls = bg.measure.lineSpacing;
    const bgSpan = Math.max(1, bg.maxX - bg.minX);
    for (const bs of bg.strokes) {
      if (coveredBeamStrokeIndices.has(bs.index)) continue;
      if (bs.width >= bgSpan * 0.72) continue;
      const bsCx = (bs.minX + bs.maxX) / 2;
      let nearestAct: DirectInkInsertAction | DirectInkChordAction | null = null;
      let bestDist = Infinity;
      for (const act of groupActions) {
        const d =
          act.x < bs.minX ? bs.minX - act.x : act.x > bs.maxX ? act.x - bs.maxX : Math.abs(act.x - bsCx) * 0.25;
        if (d <= ls * 1.15 && d < bestDist) {
          bestDist = d;
          nearestAct = act;
        }
      }
      if (nearestAct) {
        const upgraded: EditorDuration =
          nearestAct.durationType === 'eighth'
            ? '16th'
            : nearestAct.durationType === '16th'
              ? '32nd'
              : nearestAct.durationType;
        if (upgraded !== nearestAct.durationType) {
          nearestAct.durationType = upgraded;
          const glyph = DURATION_GLYPH[upgraded] ?? '♬';
          const tripletSuffix = nearestAct.isTriplet ? ' ³' : '';
          if (nearestAct.kind === 'insert') {
            const pitchStr = formatPitchLabel(nearestAct.step, nearestAct.octave, nearestAct.alter);
            const dotStr = nearestAct.dotted ? '.' : '';
            const chordSuffix = nearestAct.placementKind === 'chord' ? ' (Akkord)' : '';
            nearestAct.label = `${pitchStr} ${glyph}${dotStr}${tripletSuffix}${chordSuffix}`;
          } else {
            const pitchNames = nearestAct.notes
              .map((n) => formatPitchLabel(n.step, n.octave, n.alter))
              .join('+');
            nearestAct.label = `${pitchNames} Akkord${tripletSuffix}`;
          }
        }
      }
    }
  }

  // Attach any orphan `"3"` stroke drawn above or below a 3-note beamed batch
  for (const bg of newBeamGroups) {
    const groupActions = actionsByNewBeamGroup.get(bg.id);
    if (!groupActions || groupActions.length !== 3 || bg.hasTriplet) continue;
    const ls = bg.measure.lineSpacing;
    const allYs = [...groupActions.map((a) => a.y), bg.minY, bg.maxY];
    const minY = Math.min(...allYs);
    const maxY = Math.max(...allYs);
    const match3 = orphanTripletStrokes.find(
      (s) =>
        s.cx >= bg.minX - ls * 1.6 &&
        s.cx <= bg.maxX + ls * 1.6 &&
        s.cy >= minY - ls * 4.0 &&
        s.cy <= maxY + ls * 4.0
    );
    if (match3) {
      for (const act of groupActions) {
        act.isTriplet = true;
        if (!act.label.includes('³')) act.label = `${act.label} ³`;
      }
    }
  }

  // Order actions cleanly: existing-note edits first (delete, accidental/dot, beam, slur, hairpin),
  // then new inserts/chords strictly left-to-right per measure
  actions.sort((a, b) => {
    const rank = (k: DirectInkAction['kind']) => {
      if (k === 'delete') return 0;
      if (k === 'accidental' || k === 'dot' || k === 'articulation') return 1;
      if (k === 'beam') return 2;
      if (k === 'slur') return 3;
      if (k === 'hairpin') return 4;
      if (k === 'barline') return 6;
      return 5;
    };
    const ra = rank(a.kind);
    const rb = rank(b.kind);
    if (ra !== rb) return ra - rb;
    const ma = 'measureNumber' in a ? a.measureNumber : 0;
    const mb = 'measureNumber' in b ? b.measureNumber : 0;
    if (ma !== mb) return ma - mb;
    return a.x - b.x;
  });

  // Post-merge pass: combine any vertically aligned pitched `insert` actions in the same
  // measure & staff (drawn as separate noteheads in one column) into a single `DirectInkChordAction`
  const mergedActions: DirectInkAction[] = [];
  let ai = 0;
  while (ai < actions.length) {
    const cur = actions[ai];
    if (cur.kind !== 'insert' || cur.isRest) {
      mergedActions.push(cur);
      ai++;
      continue;
    }

    const colLs =
      geom.measures.find(
        (m) => m.measureNumber === cur.measureNumber && m.staff === cur.staff
      )?.lineSpacing ?? avgLs;
    const colTol = Math.max(8, colLs * 0.85);
    const colGroup: DirectInkInsertAction[] = [cur];
    let aj = ai + 1;
    while (aj < actions.length) {
      const nxt = actions[aj];
      if (
        nxt.kind === 'insert' &&
        !nxt.isRest &&
        !cur.isGrace &&
        !nxt.isGrace &&
        cur.beamGroupId === undefined &&
        nxt.beamGroupId === undefined &&
        !(cur.hasOwnStem && nxt.hasOwnStem) &&
        nxt.measureNumber === cur.measureNumber &&
        nxt.staff === cur.staff &&
        Math.abs(nxt.x - cur.x) <= colTol &&
        nxt.chordTargetNoteIndex === cur.chordTargetNoteIndex
      ) {
        colGroup.push(nxt);
        aj++;
      } else {
        break;
      }
    }

    if (colGroup.length >= 2) {
      const seenPitch = new Set<string>();
      const sortedNotes = [...colGroup]
        .sort((p, q) => q.y - p.y)
        .filter((n) => {
          const k = `${n.step}:${n.octave}`;
          if (seenPitch.has(k)) return false;
          seenPitch.add(k);
          return true;
        })
        .map((n) => ({
          step: n.step,
          octave: n.octave,
          alter: n.alter,
          y: n.y,
        }));

      if (sortedNotes.length >= 2) {
        const pitchNames = sortedNotes
          .map((n) => formatPitchLabel(n.step, n.octave, n.alter))
          .join('+');
        const hasTrip = colGroup.some((n) => n.isTriplet);
        const avgX = colGroup.reduce((s, n) => s + n.x, 0) / colGroup.length;
        const avgY = colGroup.reduce((s, n) => s + n.y, 0) / colGroup.length;
        mergedActions.push({
          kind: 'chord',
          measureNumber: cur.measureNumber,
          staff: cur.staff,
          notes: sortedNotes,
          durationType: cur.durationType,
          dotted: colGroup.some((n) => n.dotted),
          isTriplet: hasTrip || undefined,
          chordTargetNoteIndex: cur.chordTargetNoteIndex,
          atNoteIndex: cur.atNoteIndex,
          targetBeatOffset: cur.targetBeatOffset,
          x: avgX,
          y: avgY,
          confidence: Math.min(...colGroup.map((n) => n.confidence)),
          label: `${pitchNames} Akkord${hasTrip ? ' ³' : ''}`,
        });
        ai = aj;
        continue;
      }
    }

    mergedActions.push(cur);
    ai++;
  }

  // Attach any cross-cluster batch accidentals to the nearest emitted chord/insert notehead to their right
  for (const pend of pendingBatchAccidentals) {
    let bestAct: DirectInkInsertAction | DirectInkChordAction | null = null;
    let bestScore = Infinity;
    for (const act of mergedActions) {
      if (act.kind !== 'insert' && act.kind !== 'chord') continue;
      if (act.kind === 'insert' && act.isRest) continue;
      if (act.measureNumber !== pend.measureNumber || act.staff !== pend.staff) continue;
      const dx = act.x - pend.x;
      if (dx < pend.ls * 0.25 || dx > pend.ls * 4.8) continue;
      const dy =
        act.kind === 'chord'
          ? Math.min(...act.notes.map((n) => Math.abs(n.y - pend.y)))
          : Math.abs(act.y - pend.y);
      if (dy > pend.ls * 2.4) continue;
      const score = dx + dy * 1.4;
      if (score < bestScore) {
        bestScore = score;
        bestAct = act;
      }
    }
    if (!bestAct) continue;

    if (bestAct.kind === 'insert') {
      bestAct.alter = pend.alter;
      const pitchStr = formatPitchLabel(bestAct.step, bestAct.octave, bestAct.alter);
      const glyph = DURATION_GLYPH[bestAct.durationType] ?? '♩';
      const dotStr = bestAct.dotted ? '.' : '';
      const chordSuffix = bestAct.placementKind === 'chord' ? ' (Akkord)' : '';
      const tripletSuffix = bestAct.isTriplet ? ' ³' : '';
      bestAct.label = `${pitchStr} ${glyph}${dotStr}${tripletSuffix}${chordSuffix}`;
    } else {
      let bestNoteIdx = -1;
      let bestDy = Infinity;
      for (let ni = 0; ni < bestAct.notes.length; ni++) {
        const dy = Math.abs(bestAct.notes[ni].y - pend.y);
        if (dy <= pend.ls * 1.85 && dy < bestDy) {
          bestDy = dy;
          bestNoteIdx = ni;
        }
      }
      if (bestNoteIdx >= 0) {
        bestAct.notes[bestNoteIdx].alter = pend.alter;
        const pitchNames = bestAct.notes
          .map((n) => formatPitchLabel(n.step, n.octave, n.alter))
          .join('+');
        bestAct.label = `${pitchNames} Akkord${bestAct.isTriplet ? ' ³' : ''}`;
      }
    }
  }

  // Suppress intermediate `targetBeatOffset` on sequential notes in the same batch & staff
  // so melodic runs NEVER get phantom rests inserted between notes.
  const seenBatchStaffKey = new Set<string>();
  for (const act of mergedActions) {
    if (act.kind !== 'insert' && act.kind !== 'chord') continue;
    if (act.kind === 'insert' && act.isRest) continue;
    const key = `${act.measureNumber}:${act.staff}`;
    if (seenBatchStaffKey.has(key)) {
      act.targetBeatOffset = undefined;
    } else {
      seenBatchStaffKey.add(key);
    }
  }

  return mergedActions;
}
