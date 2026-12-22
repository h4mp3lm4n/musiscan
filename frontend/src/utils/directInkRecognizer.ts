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

export interface InkPoint {
  x: number;
  y: number;
  t?: number;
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
  chordTargetNoteIndex?: number;
  atNoteIndex?: number;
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
  chordTargetNoteIndex?: number;
  atNoteIndex?: number;
  x: number;
  y: number;
  confidence: number;
  label: string;
}

export interface DirectInkDeleteAction {
  kind: 'delete';
  targets: NoteTarget[];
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

export type DirectInkAction =
  | DirectInkInsertAction
  | DirectInkChordAction
  | DirectInkDeleteAction
  | DirectInkSlurAction;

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
  y: number
): MeasureStaffGeometry | null {
  let best: MeasureStaffGeometry | null = null;
  let bestScore = Infinity;
  for (const m of geom.measures) {
    const ledgerZone = m.lineSpacing * 6.0;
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
    m.height >= ls * 1.5 &&
    m.width <= Math.max(ls * 0.85, m.height * 0.42) &&
    m.xReversals <= 1 &&
    m.pathLen <= m.height * 1.45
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
    const isOpenStraightOrCurve =
      m.startEndDist >= Math.max(m.width, m.height) * 0.78 &&
      m.pathLen <= m.startEndDist * 1.45 &&
      m.xReversals <= 1 &&
      m.yReversals <= 1;
    if (isOpenStraightOrCurve) {
      return null;
    }

    const perimeterApprox = Math.PI * ((m.width + m.height) / 2);
    const isClosed = m.startEndDist <= Math.max(m.width, m.height) * 0.72;
    const isVerySmallFilled = m.width <= ls * 0.85 && m.height <= ls * 0.85 && m.pathLen >= (m.width + m.height) * 1.2;
    const isDenseFilled =
      m.interiorDensity >= 0.14 ||
      m.pathLen >= perimeterApprox * 1.55 ||
      m.xReversals >= 3 ||
      m.yReversals >= 3 ||
      isVerySmallFilled;

    const isHollowOval =
      isClosed &&
      !isDenseFilled &&
      m.aspect >= 0.55 &&
      m.aspect <= 2.15 &&
      m.width >= ls * 0.55 &&
      m.height >= ls * 0.45 &&
      m.pathLen >= perimeterApprox * 0.65 &&
      m.pathLen <= perimeterApprox * 1.52;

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

    if (isDenseFilled || (isClosed && m.aspect >= 0.5 && m.aspect <= 2.1)) {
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
function classifyAccidentalGroup(strokes: StrokeMetrics[], ls: number): EditorAccidental {
  if (strokes.length === 0) return null;

  // Sharp `#`: 3-4 strokes (at least 1 vertical-ish + at least 1 horizontal-ish crossing)
  if (strokes.length >= 3 && strokes.length <= 5) {
    let vertCount = 0;
    let horizCount = 0;
    for (const s of strokes) {
      if (s.height >= s.width * 1.15) vertCount++;
      else if (s.width >= s.height * 1.15) horizCount++;
    }
    if (vertCount >= 2 && horizCount >= 1) return 1;
    if (vertCount >= 1 && horizCount >= 2) return 1;
  }

  // Natural `♮`: 2 strokes forming left-down+right and right-down+left L-shapes
  if (strokes.length === 2) {
    const [a, b] = strokes;
    const minY = Math.min(a.minY, b.minY);
    const maxY = Math.max(a.maxY, b.maxY);
    const totalH = maxY - minY;
    const bothTallish = a.height >= ls * 0.7 && b.height >= ls * 0.7;
    const overlapX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
    const yShift = Math.abs(a.cy - b.cy);
    if (bothTallish && totalH >= ls * 1.3 && overlapX > -ls * 0.3 && yShift >= ls * 0.2) {
      return 0;
    }
  }

  // Flat `b`: 1-2 strokes with tall stem on the left and a belly loop in the lower half to the right
  if (strokes.length <= 2) {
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
    if (h >= ls * 1.25 && w <= h * 0.95 && w >= ls * 0.35) {
      const midY = (minY + maxY) / 2;
      const upperPts = allPts.filter((p) => p.y < midY);
      const lowerPts = allPts.filter((p) => p.y >= midY);
      const maxXOf = (pts: InkPoint[]) =>
        pts.reduce((m, p) => (p.x > m ? p.x : m), -Infinity);
      const upperMaxX = maxXOf(upperPts);
      const lowerMaxX = maxXOf(lowerPts);
      if (lowerMaxX > upperMaxX + w * 0.18) {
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
  if (dx > hGap || dy > vGap) return false;
  if (a.tStart > 0 && b.tStart > 0) {
    const dt = Math.min(Math.abs(a.tStart - b.tEnd), Math.abs(b.tStart - a.tEnd));
    if (dt > 4000) return false;
  }
  return true;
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
  const validStrokes = strokes.filter((s) => s && s.length > 0);
  if (!validStrokes.length || !geom.measures.length) return [];

  const avgLs = defaultLineSpacing(geom);
  const metrics = validStrokes.map((pts, idx) => analyzeStroke(pts, idx, avgLs));
  const consumed = new Set<number>();
  const actions: DirectInkAction[] = [];

  // =========================================================================
  // 1) Detect Scratch-Out / Scribble Delete over existing rendered notes
  // =========================================================================
  for (const m of metrics) {
    if (consumed.has(m.index)) continue;
    const measure = findMeasureForPoint(geom, m.cx, m.cy);
    const ls = measure?.lineSpacing ?? avgLs;
    const xRevs = countAxisReversals(m.points, 'x', Math.max(3.5, ls * 0.32));
    if (xRevs >= 3 && m.width >= ls * 0.9 && m.pathLen >= (m.width + m.height) * 1.7) {
      const hits = findOverlappingNotes(geom, m, Math.max(6, ls * 0.6));
      if (hits.length > 0) {
        consumed.add(m.index);
        const dedupTargets = new Map<string, NoteTarget>();
        for (const h of hits) {
          dedupTargets.set(`${h.measureNumber}:${h.noteIndex}`, {
            measureNumber: h.measureNumber,
            noteIndex: h.noteIndex,
          });
        }
        actions.push({
          kind: 'delete',
          targets: Array.from(dedupTargets.values()),
          x: m.cx,
          y: m.cy,
          confidence: 0.92,
          label: dedupTargets.size > 1 ? `Löschen (${dedupTargets.size})` : 'Löschen',
        });
      }
    }
  }

  // =========================================================================
  // 2) Detect Slur / Tie Arc spanning two existing rendered notes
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

  // =========================================================================
  // 3) Detect connecting Beams spanning multiple note stems
  // =========================================================================
  const beamStrokes: StrokeMetrics[] = [];
  const remainingInitial = metrics.filter((m) => !consumed.has(m.index));
  for (const m of remainingInitial) {
    const measure = findMeasureForPoint(geom, m.cx, m.cy);
    const ls = measure?.lineSpacing ?? avgLs;
    if (
      m.width >= Math.max(24, ls * 2.4) &&
      m.height <= m.width * 0.45 &&
      m.xReversals === 0 &&
      m.pathLen <= m.width * 1.45
    ) {
      // Check if at least 2 other strokes (stems/noteheads) lie under/over this bar horizontally
      const touched = remainingInitial.filter(
        (other) =>
          other.index !== m.index &&
          !isHorizontalBarStroke(other, ls) &&
          other.cx >= m.minX - ls * 0.8 &&
          other.cx <= m.maxX + ls * 0.8 &&
          Math.min(Math.abs(other.minY - m.cy), Math.abs(other.maxY - m.cy)) <= ls * 2.2
      );
      // Require horizontally separated strokes (at least 2 distinct columns)
      const distinctCols = new Set(touched.map((t) => Math.round(t.cx / Math.max(10, ls * 1.3))));
      if (distinctCols.size >= 2) {
        beamStrokes.push(m);
        consumed.add(m.index);
      }
    }
  }

  // =========================================================================
  // 4) Cluster remaining strokes by spatial proximity on the same measure/staff
  // =========================================================================
  const activeMetrics = metrics.filter((m) => !consumed.has(m.index));
  const visited = new Set<number>();
  const clusters: StrokeMetrics[][] = [];

  for (const seed of activeMetrics) {
    if (visited.has(seed.index)) continue;
    const queue: StrokeMetrics[] = [seed];
    const cluster: StrokeMetrics[] = [];
    visited.add(seed.index);

    const seedMeasure = findMeasureForPoint(geom, seed.cx, seed.cy);
    const ls = seedMeasure?.lineSpacing ?? avgLs;

    while (queue.length > 0) {
      const cur = queue.shift()!;
      cluster.push(cur);

      for (const cand of activeMetrics) {
        if (visited.has(cand.index)) continue;
        const candMeasure = findMeasureForPoint(geom, cand.cx, cand.cy);
        if (
          seedMeasure &&
          candMeasure &&
          (seedMeasure.measureNumber !== candMeasure.measureNumber ||
            seedMeasure.staff !== candMeasure.staff)
        ) {
          continue;
        }
        // Allow vertical chord stacks at similar X even across a wider interval
        const sameColumn = Math.abs(cur.cx - cand.cx) <= Math.max(14, ls * 1.5);
        const hGap = Math.max(14, ls * 1.85);
        const vGap = sameColumn ? Math.max(36, ls * 4.5) : Math.max(22, ls * 2.8);
        if (boxesClose(cur, cand, hGap, vGap)) {
          visited.add(cand.index);
          queue.push(cand);
        }
      }
    }

    clusters.push(cluster);
  }

  // =========================================================================
  // 5) Classify each stroke cluster into a musical notation action
  // =========================================================================
  for (const cluster of clusters) {
    const allMinX = Math.min(...cluster.map((s) => s.minX));
    const allMaxX = Math.max(...cluster.map((s) => s.maxX));
    const allMinY = Math.min(...cluster.map((s) => s.minY));
    const allMaxY = Math.max(...cluster.map((s) => s.maxY));
    const clusterCx = (allMinX + allMaxX) / 2;
    const clusterCy = (allMinY + allMaxY) / 2;

    const measure = findMeasureForPoint(geom, clusterCx, clusterCy);
    if (!measure) continue;
    const ls = measure.lineSpacing;

    // Count connecting beams overlapping this cluster horizontally
    const overlappingBeams = beamStrokes.filter(
      (b) =>
        clusterCx >= b.minX - ls * 0.9 &&
        clusterCx <= b.maxX + ls * 0.9 &&
        Math.min(Math.abs(allMinY - b.cy), Math.abs(allMaxY - b.cy)) <= ls * 2.6
    ).length;

    // -----------------------------------------------------------------------
    // 5a) Check Rest gestures first when single stroke or clear rest pattern
    // -----------------------------------------------------------------------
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

      // Quarter rest: tall vertical zig-zag / squiggle
      const xRevs = countAxisReversals(s.points, 'x', Math.max(2.5, ls * 0.22));
      if (
        s.height >= ls * 1.55 &&
        s.width <= s.height * 0.95 &&
        xRevs >= 2 &&
        s.pathLen >= s.height * 1.32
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
      // Fallback: if there are small dot-like strokes alongside a stem, treat compact stroke near stem end as filled head
      if (stems.length > 0 && unassigned.length > 0) {
        const mainStem = stems[0];
        const nearEnd = unassigned.find(
          (u) =>
            Math.abs(u.cx - mainStem.cx) <= ls * 1.4 &&
            (Math.abs(u.cy - mainStem.maxY) <= ls * 1.1 ||
              Math.abs(u.cy - mainStem.minY) <= ls * 1.1)
        );
        if (nearEnd) {
          heads.push({
            cx: nearEnd.cx,
            cy: nearEnd.cy,
            width: nearEnd.width,
            height: nearEnd.height,
            isHollow: false,
            hasAttachedStem: false,
            strokeIndex: nearEnd.index,
          });
          const idx = unassigned.indexOf(nearEnd);
          if (idx >= 0) unassigned.splice(idx, 1);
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

    for (const h of heads) {
      const m = cluster.find((s) => s.index === h.strokeIndex)!;
      if (h.cx > primaryHeadX + ls * 0.65 && isSmallDotStroke(m, ls)) {
        dotStrokes.push(m);
      } else if (h.cx < primaryHeadX - ls * 1.05) {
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
      if (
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

    const dotted = dotStrokes.length > 0;
    const alter = classifyAccidentalGroup(leftAccidentalStrokes, ls);
    const flagOrBeamCount = flagCandidates.length + overlappingBeams;
    const allHollow = finalHeads.every((h) => h.isHollow);

    let durationType: EditorDuration;
    if (allHollow && !hasStem && flagOrBeamCount === 0) {
      durationType = 'whole';
    } else if (allHollow && hasStem && flagOrBeamCount === 0) {
      durationType = 'half';
    } else {
      durationType = durationFromFlagsOrBeams(flagOrBeamCount);
    }

    // -----------------------------------------------------------------------
    // 5c) Emit Chord Action (2+ stacked noteheads) or Single Note Action
    // -----------------------------------------------------------------------
    if (finalHeads.length >= 2) {
      const chordNotes: Array<{
        step: string;
        octave: number;
        alter: EditorAccidental;
        y: number;
      }> = [];
      const seenPitch = new Set<string>();
      const sortedHeads = [...finalHeads].sort((a, b) => b.cy - a.cy); // low to high pitch

      for (const h of sortedHeads) {
        const p = staffYToPitch(h.cy, measure.clef, measure.staffBottomY, ls);
        const key = `${p.step}:${p.octave}`;
        if (seenPitch.has(key)) continue;
        seenPitch.add(key);
        chordNotes.push({
          step: p.step,
          octave: p.octave,
          alter,
          y: p.snapY,
        });
      }

      if (chordNotes.length >= 2) {
        const anchorPlacement = resolvePointerPlacement(
          geom,
          headAvgX,
          chordNotes[0].y,
          'auto',
          false
        );
        const pitchNames = chordNotes
          .map((n) => formatPitchLabel(n.step, n.octave, n.alter))
          .join('+');
        actions.push({
          kind: 'chord',
          measureNumber: anchorPlacement?.measureNumber ?? measure.measureNumber,
          staff: anchorPlacement?.staff ?? measure.staff,
          notes: chordNotes,
          durationType,
          dotted,
          chordTargetNoteIndex:
            anchorPlacement?.placementKind === 'chord'
              ? anchorPlacement.chordTargetNoteIndex
              : undefined,
          atNoteIndex:
            anchorPlacement?.placementKind === 'single'
              ? anchorPlacement.insertAtNoteIndex
              : undefined,
          x: headAvgX,
          y: (headMinY + headMaxY) / 2,
          confidence: 0.86,
          label: `${pitchNames} Akkord`,
        });
        continue;
      }
    }

    // Single notehead
    const head = finalHeads[0];
    const placement = resolvePointerPlacement(geom, head.cx, head.cy, 'auto', false);
    if (!placement) continue;

    const pitchStr = formatPitchLabel(placement.step, placement.octave, alter);
    const glyph = DURATION_GLYPH[durationType] ?? '♩';
    const dotStr = dotted ? '.' : '';
    const chordSuffix = placement.placementKind === 'chord' ? ' (Akkord)' : '';

    actions.push({
      kind: 'insert',
      measureNumber: placement.measureNumber,
      staff: placement.staff,
      placementKind: placement.placementKind,
      step: placement.step,
      octave: placement.octave,
      alter,
      durationType,
      dotted,
      isRest: false,
      chordTargetNoteIndex: placement.chordTargetNoteIndex,
      atNoteIndex: placement.insertAtNoteIndex,
      x: placement.snapX,
      y: placement.snapY,
      confidence: hasStem || allHollow ? 0.88 : 0.78,
      label: `${pitchStr} ${glyph}${dotStr}${chordSuffix}`,
    });
  }

  // Order actions cleanly: deletes & slurs first, then inserts/chords left-to-right per measure
  actions.sort((a, b) => {
    const rank = (k: DirectInkAction['kind']) =>
      k === 'delete' ? 0 : k === 'slur' ? 1 : 2;
    const ra = rank(a.kind);
    const rb = rank(b.kind);
    if (ra !== rb) return ra - rb;
    return a.x - b.x;
  });

  return actions;
}
