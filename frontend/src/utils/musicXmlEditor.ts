export type EditorDuration = 'whole' | 'half' | 'quarter' | 'eighth' | '16th';
export type EditorAccidental = null | -1 | 0 | 1;

export interface EditorNoteInfo {
  measureNumber: number;
  noteIndex: number; // 0-based index among <note> children of this <measure>
  staff: number;
  voice: string;
  step?: string;
  alter?: number;
  octave?: number;
  isChord: boolean;
  isRest: boolean;
  durationType: EditorDuration;
  dotted: boolean;
}

export interface EditorInsertOptions {
  staff: number;
  step: string;
  octave: number;
  alter: EditorAccidental;
  durationType: EditorDuration;
  dotted: boolean;
  isRest: boolean;
  atNoteIndex?: number;
}

export interface EditorModifyPatch {
  stepDelta?: number; // diatonic scale steps (+1 = step up, -1 = step down)
  step?: string;
  octave?: number;
  alter?: EditorAccidental;
  durationType?: EditorDuration;
  dotted?: boolean;
}

const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;

const DURATION_WEIGHTS: Record<EditorDuration, number> = {
  whole: 4,
  half: 2,
  quarter: 1,
  eighth: 0.5,
  '16th': 0.25,
};

function parseXmlDoc(xml: string): Document | null {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) return null;
    return doc;
  } catch {
    return null;
  }
}

function serializeXmlDoc(doc: Document): string {
  const s = new XMLSerializer().serializeToString(doc);
  return s.startsWith('<?xml') ? s : `<?xml version="1.0" encoding="utf-8"?>\n${s}`;
}

function findMeasureEl(doc: Document, measureNumber: number): Element | null {
  const part = doc.getElementsByTagName('part')[0];
  if (!part) return null;
  const measures = part.getElementsByTagName('measure');
  for (let i = 0; i < measures.length; i++) {
    const m = measures[i];
    if (Number(m.getAttribute('number')) === measureNumber) return m;
  }
  return measures[measureNumber - 1] || null;
}

function getDivisionsForMeasure(doc: Document, measureNumber: number): number {
  const part = doc.getElementsByTagName('part')[0];
  if (!part) return 12;
  const measures = part.getElementsByTagName('measure');
  let div = 12;
  for (let i = 0; i < measures.length; i++) {
    const m = measures[i];
    const num = Number(m.getAttribute('number') || i + 1);
    const attrs = m.getElementsByTagName('attributes');
    for (let a = 0; a < attrs.length; a++) {
      const d = attrs[a].getElementsByTagName('divisions')[0];
      if (d?.textContent) {
        const parsed = parseInt(d.textContent, 10);
        if (Number.isFinite(parsed) && parsed > 0) div = parsed;
      }
    }
    if (num >= measureNumber) break;
  }
  return div;
}

function computeTicks(divisions: number, durType: EditorDuration, dotted: boolean): number {
  const base = divisions * (DURATION_WEIGHTS[durType] ?? 1);
  return Math.max(1, Math.round(dotted ? base * 1.5 : base));
}

function alterToAccidentalTag(alter: EditorAccidental): string | null {
  if (alter === 1) return 'sharp';
  if (alter === -1) return 'flat';
  if (alter === 0) return 'natural';
  return null;
}

function createTextEl(doc: Document, tag: string, text: string): Element {
  const el = doc.createElement(tag);
  el.textContent = text;
  return el;
}

function buildNoteElement(
  doc: Document,
  divisions: number,
  opts: {
    staff: number;
    voice: string;
    step: string;
    octave: number;
    alter: EditorAccidental;
    durationType: EditorDuration;
    dotted: boolean;
    isRest: boolean;
  }
): Element {
  const note = doc.createElement('note');
  if (opts.isRest) {
    note.appendChild(doc.createElement('rest'));
  } else {
    const pitch = doc.createElement('pitch');
    pitch.appendChild(createTextEl(doc, 'step', opts.step));
    if (opts.alter === 1 || opts.alter === -1) {
      pitch.appendChild(createTextEl(doc, 'alter', String(opts.alter)));
    }
    pitch.appendChild(createTextEl(doc, 'octave', String(opts.octave)));
    note.appendChild(pitch);
  }

  note.appendChild(
    createTextEl(doc, 'duration', String(computeTicks(divisions, opts.durationType, opts.dotted)))
  );
  note.appendChild(createTextEl(doc, 'voice', opts.voice));
  note.appendChild(createTextEl(doc, 'type', opts.durationType));
  if (opts.dotted) {
    note.appendChild(doc.createElement('dot'));
  }
  const accTag = opts.isRest ? null : alterToAccidentalTag(opts.alter);
  if (accTag) {
    note.appendChild(createTextEl(doc, 'accidental', accTag));
  }
  note.appendChild(createTextEl(doc, 'staff', String(opts.staff)));
  note.appendChild(doc.createElement('notations'));
  return note;
}

/**
 * Maps a normalized vertical position `yFrac` (0 = top of staff region, 1 = bottom)
 * into a diatonic pitch suitable for touch-drag-release placement in G2 (Treble) or F4 (Bass).
 */
export function yRatioToPitch(
  yFrac: number,
  staffNumber: number
): { step: string; octave: number; label: string } {
  const clamped = Math.max(0, Math.min(1, yFrac));
  // Reference scale degrees around standard 5-line staff:
  // Treble (staff 1): top above-ledger G5 -> bottom C4 (~14 diatonic steps across region)
  // Bass   (staff 2): top B3 -> bottom E2
  const baseIdx = staffNumber === 2 ? 2 * 7 + 2 : 4 * 7 + 0; // E2 or C4 (bottom ledger)
  const topSteps = 16; // 2+ octaves comfortable range across padded box
  const diatonicOffset = Math.round((1 - clamped) * topSteps);
  const absIdx = baseIdx + diatonicOffset;
  const octave = Math.max(1, Math.min(7, Math.floor(absIdx / 7)));
  const step = STEPS[((absIdx % 7) + 7) % 7];
  return { step, octave, label: `${step}${octave}` };
}

export function stepDiatonicPitch(
  step: string,
  octave: number,
  delta: number
): { step: string; octave: number } {
  const sIdx = STEPS.indexOf((step.toUpperCase() as (typeof STEPS)[number]) || 'C');
  const abs = octave * 7 + (sIdx >= 0 ? sIdx : 0) + delta;
  return {
    step: STEPS[((abs % 7) + 7) % 7],
    octave: Math.max(1, Math.min(7, Math.floor(abs / 7))),
  };
}

export function listMeasureNotes(xml: string, measureNumber: number): EditorNoteInfo[] {
  const doc = parseXmlDoc(xml);
  if (!doc) return [];
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return [];

  const notes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  return notes.map((n, idx) => {
    const isRest = n.getElementsByTagName('rest').length > 0;
    const isChord = n.getElementsByTagName('chord').length > 0;
    const staffEl = n.getElementsByTagName('staff')[0];
    const staff = staffEl?.textContent ? Math.max(1, parseInt(staffEl.textContent, 10) || 1) : 1;
    const voiceEl = n.getElementsByTagName('voice')[0];
    const voice = voiceEl?.textContent || (staff === 2 ? '5' : '1');
    const typeEl = n.getElementsByTagName('type')[0];
    const rawType = (typeEl?.textContent || 'quarter') as EditorDuration;
    const durationType: EditorDuration = ['whole', 'half', 'quarter', 'eighth', '16th'].includes(
      rawType
    )
      ? rawType
      : 'quarter';
    const dotted = n.getElementsByTagName('dot').length > 0;
    const pitchEl = n.getElementsByTagName('pitch')[0];
    const step = pitchEl?.getElementsByTagName('step')[0]?.textContent || undefined;
    const alterTxt = pitchEl?.getElementsByTagName('alter')[0]?.textContent;
    const alter = alterTxt ? parseInt(alterTxt, 10) : undefined;
    const octTxt = pitchEl?.getElementsByTagName('octave')[0]?.textContent;
    const octave = octTxt ? parseInt(octTxt, 10) : undefined;
    return {
      measureNumber,
      noteIndex: idx,
      staff,
      voice,
      step,
      alter,
      octave,
      isChord,
      isRest,
      durationType,
      dotted,
    };
  });
}

export function insertNoteInMeasure(
  xml: string,
  measureNumber: number,
  opts: EditorInsertOptions
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;

  const divisions = getDivisionsForMeasure(doc, measureNumber);
  const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  const defaultVoice = opts.staff === 2 ? '5' : '1';
  const newTicks = computeTicks(divisions, opts.durationType, opts.dotted);

  // Check if targeting a specific slot (e.g. replacing/splitting a rest on the clicked note!)
  if (typeof opts.atNoteIndex === 'number' && directNotes[opts.atNoteIndex]) {
    const target = directNotes[opts.atNoteIndex];
    const isRestTarget = target.getElementsByTagName('rest').length > 0;
    const voice = target.getElementsByTagName('voice')[0]?.textContent || defaultVoice;
    const oldTicks = parseInt(target.getElementsByTagName('duration')[0]?.textContent || '0', 10);
    const newEl = buildNoteElement(doc, divisions, { ...opts, voice });

    if (isRestTarget) {
      measureEl.insertBefore(newEl, target);
      if (oldTicks > newTicks) {
        // Shrink remaining rest so measure sum stays balanced!
        const remTicks = oldTicks - newTicks;
        const durEl = target.getElementsByTagName('duration')[0];
        if (durEl) durEl.textContent = String(remTicks);
        const typeEl = target.getElementsByTagName('type')[0];
        const remRatio = remTicks / divisions;
        const bestType: EditorDuration =
          remRatio >= 3.5
            ? 'whole'
            : remRatio >= 1.75
            ? 'half'
            : remRatio >= 0.85
            ? 'quarter'
            : remRatio >= 0.42
            ? 'eighth'
            : '16th';
        if (typeEl) typeEl.textContent = bestType;
      } else {
        measureEl.removeChild(target);
      }
      return serializeXmlDoc(doc);
    }

    // Insert right after the tapped note on that staff (or chord if user chose chord, here sequential)
    measureEl.insertBefore(newEl, target.nextSibling);
    return serializeXmlDoc(doc);
  }

  // Otherwise check if measure currently holds a whole/measure rest on that staff -> replace it!
  const firstStaffRest = directNotes.find((n) => {
    const st = parseInt(n.getElementsByTagName('staff')[0]?.textContent || '1', 10);
    const rest = n.getElementsByTagName('rest')[0];
    return st === opts.staff && rest;
  });
  if (firstStaffRest) {
    const voice = firstStaffRest.getElementsByTagName('voice')[0]?.textContent || defaultVoice;
    const newEl = buildNoteElement(doc, divisions, { ...opts, voice });
    measureEl.insertBefore(newEl, firstStaffRest);
    const oldTicks = parseInt(
      firstStaffRest.getElementsByTagName('duration')[0]?.textContent || '0',
      10
    );
    if (oldTicks > newTicks) {
      const rem = oldTicks - newTicks;
      const dEl = firstStaffRest.getElementsByTagName('duration')[0];
      if (dEl) dEl.textContent = String(rem);
      const tEl = firstStaffRest.getElementsByTagName('type')[0];
      const bestType: EditorDuration =
        rem >= divisions * 2
          ? 'half'
          : rem >= divisions
          ? 'quarter'
          : rem >= divisions * 0.5
          ? 'eighth'
          : '16th';
      if (tEl) tEl.textContent = bestType;
      firstStaffRest.getElementsByTagName('rest')[0]?.removeAttribute('measure');
    } else {
      measureEl.removeChild(firstStaffRest);
    }
    return serializeXmlDoc(doc);
  }

  // Otherwise insert before trailing <barline> or at end of <measure>
  const newEl = buildNoteElement(doc, divisions, { ...opts, voice: defaultVoice });
  const barline = Array.from(measureEl.children).find((c) => c.tagName === 'barline');
  if (barline) {
    measureEl.insertBefore(newEl, barline);
  } else {
    measureEl.appendChild(newEl);
  }
  return serializeXmlDoc(doc);
}

export function modifyNoteInMeasure(
  xml: string,
  measureNumber: number,
  noteIndex: number,
  patch: EditorModifyPatch
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;

  const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  const note = directNotes[noteIndex];
  if (!note) return xml;

  const divisions = getDivisionsForMeasure(doc, measureNumber);

  // Pitch adjustment
  const pitchEl = note.getElementsByTagName('pitch')[0];
  if (pitchEl && (patch.stepDelta || patch.step || patch.octave || patch.alter !== undefined)) {
    const stepEl = pitchEl.getElementsByTagName('step')[0];
    const octEl = pitchEl.getElementsByTagName('octave')[0];
    let step = patch.step || stepEl?.textContent || 'C';
    let octave = patch.octave ?? parseInt(octEl?.textContent || '4', 10);
    if (patch.stepDelta) {
      const next = stepDiatonicPitch(step, octave, patch.stepDelta);
      step = next.step;
      octave = next.octave;
    }
    if (stepEl) stepEl.textContent = step;
    if (octEl) octEl.textContent = String(octave);

    if (patch.alter !== undefined) {
      const existingAlter = pitchEl.getElementsByTagName('alter')[0];
      if (patch.alter === null || patch.alter === 0) {
        if (existingAlter) pitchEl.removeChild(existingAlter);
      } else if (existingAlter) {
        existingAlter.textContent = String(patch.alter);
      } else {
        const ref = octEl || null;
        pitchEl.insertBefore(createTextEl(doc, 'alter', String(patch.alter)), ref);
      }
      const existingAcc = note.getElementsByTagName('accidental')[0];
      const accTag = alterToAccidentalTag(patch.alter);
      if (accTag) {
        if (existingAcc) existingAcc.textContent = accTag;
        else note.insertBefore(createTextEl(doc, 'accidental', accTag), note.getElementsByTagName('staff')[0] || null);
      } else if (existingAcc) {
        note.removeChild(existingAcc);
      }
    }
  }

  // Duration / Dotted adjustment
  if (patch.durationType !== undefined || patch.dotted !== undefined) {
    const curType =
      patch.durationType ||
      ((note.getElementsByTagName('type')[0]?.textContent || 'quarter') as EditorDuration);
    const hasDot = note.getElementsByTagName('dot').length > 0;
    const nextDot = patch.dotted !== undefined ? patch.dotted : hasDot;
    const newTicks = computeTicks(divisions, curType, nextDot);

    const durEl = note.getElementsByTagName('duration')[0];
    if (durEl) durEl.textContent = String(newTicks);
    const typeEl = note.getElementsByTagName('type')[0];
    if (typeEl) {
      typeEl.textContent = curType;
    } else {
      note.insertBefore(createTextEl(doc, 'type', curType), note.getElementsByTagName('staff')[0] || null);
    }
    const existingDot = note.getElementsByTagName('dot')[0];
    if (nextDot && !existingDot) {
      note.insertBefore(doc.createElement('dot'), typeEl?.nextSibling || null);
    } else if (!nextDot && existingDot) {
      note.removeChild(existingDot);
    }
  }

  return serializeXmlDoc(doc);
}

export function deleteNoteFromMeasure(
  xml: string,
  measureNumber: number,
  noteIndex: number
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;

  const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  const note = directNotes[noteIndex];
  if (!note) return xml;

  const isRest = note.getElementsByTagName('rest').length > 0;
  const isChord = note.getElementsByTagName('chord').length > 0;

  if (isRest || isChord) {
    measureEl.removeChild(note);
  } else {
    // Convert pitched note into equivalent rest so bar rhythmic timing stays intact
    const pitchEl = note.getElementsByTagName('pitch')[0];
    if (pitchEl) note.removeChild(pitchEl);
    const accEl = note.getElementsByTagName('accidental')[0];
    if (accEl) note.removeChild(accEl);
    note.insertBefore(doc.createElement('rest'), note.firstChild);
  }
  return serializeXmlDoc(doc);
}

export interface StrokeRecognitionResult {
  durationType: EditorDuration;
  isRest: boolean;
  dotted: boolean;
  yCenterFrac: number;
}

/**
 * Lightweight local handwriting gesture classifier for quick pen/touch note entry on a pad/staff.
 * Evaluates stroke bounding aspect ratio, compactness, vertical stem dominance, and horizontal sweep
 * so basic notes/rests can be drawn naturally and adjusted via the Select tool afterward.
 */
export function recognizeHandwrittenStroke(
  strokes: Array<Array<{ x: number; y: number }>>,
  padHeight: number
): StrokeRecognitionResult {
  const allPts = strokes.flat();
  if (allPts.length === 0 || padHeight <= 0) {
    return { durationType: 'quarter', isRest: false, dotted: false, yCenterFrac: 0.5 };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let pathLen = 0;

  for (const st of strokes) {
    for (let i = 0; i < st.length; i++) {
      const p = st[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      if (i > 0) {
        pathLen += Math.hypot(p.x - st[i - 1].x, p.y - st[i - 1].y);
      }
    }
  }

  const w = Math.max(4, maxX - minX);
  const h = Math.max(4, maxY - minY);
  const aspect = w / h;
  const yCenter = (minY + maxY) / 2 / padHeight;

  // Multi-stroke heuristic: stem + dot (2nd short stroke) or stem + flag/beam!
  let dotted = false;
  let hasFlagStroke = false;
  if (strokes.length >= 2) {
    const second = strokes[strokes.length - 1];
    let sLen = 0;
    for (let i = 1; i < second.length; i++) {
      sLen += Math.hypot(second[i].x - second[i - 1].x, second[i].y - second[i - 1].y);
    }
    if (sLen < 16) dotted = true;
    else hasFlagStroke = true;
  }

  // Flat short dash -> whole/half rest or whole note if circular
  if (aspect > 2.2 && h < padHeight * 0.2) {
    return { durationType: 'whole', isRest: true, dotted, yCenterFrac: yCenter };
  }

  // Circular loop without tall stem (width ~ height and moderate compactness) -> whole note
  const mainStroke = strokes[0];
  const endDist = Math.hypot(
    mainStroke[mainStroke.length - 1].x - mainStroke[0].x,
    mainStroke[mainStroke.length - 1].y - mainStroke[0].y
  );
  if (aspect >= 0.7 && aspect <= 1.55 && h < padHeight * 0.28 && endDist < w * 0.75 && strokes.length === 1) {
    return { durationType: 'whole', isRest: false, dotted, yCenterFrac: yCenter };
  }

  // Vertical zigzag / tall rest stroke -> rest if > 3 direction reversals
  if (strokes.length === 1 && aspect < 0.65 && pathLen > h * 1.45 && mainStroke.length > 10) {
    return { durationType: 'quarter', isRest: true, dotted, yCenterFrac: yCenter };
  }

  // Flagged / 3+ strokes -> 8th or 16th note
  if (strokes.length >= 3) {
    return { durationType: '16th', isRest: false, dotted, yCenterFrac: yCenter };
  }
  if (hasFlagStroke) {
    return { durationType: 'eighth', isRest: false, dotted, yCenterFrac: yCenter };
  }

  // Long single continuous stem + open vs filled head approximation:
  // Dense scribble / high pathLen relative to bounding perimeter -> filled head (quarter)
  // Low pathLen / taller open oval -> half note
  if (pathLen < (w + h) * 1.45 && endDist > h * 0.25 && h > w * 1.35) {
    return { durationType: 'half', isRest: false, dotted, yCenterFrac: yCenter };
  }

  return { durationType: 'quarter', isRest: false, dotted, yCenterFrac: yCenter };
}
