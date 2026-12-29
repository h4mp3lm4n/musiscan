export type NotationInputMode = 'manual' | 'handwriting' | 'select';
export type ChordPlacementMode = 'auto' | 'chord' | 'single';
export type EditorDockPlacement = 'left' | 'right' | 'top' | 'bottom' | 'floating';
export type EditorArticulation = 'staccato' | 'accent' | 'tenuto' | 'fermata';
export type StaffClefId = 'G2' | 'F4' | 'C3' | 'C4';

export interface NoteTarget {
  measureNumber: number;
  noteIndex: number;
}

export type EditorDuration =
  | 'whole'
  | 'half'
  | 'quarter'
  | 'eighth'
  | '16th'
  | '32nd'
  | '64th';

export type EditorAccidental = null | -2 | -1 | 0 | 1 | 2;
export type EditorDots = 0 | 1 | 2;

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
  dots: EditorDots;
  dotted: boolean;
  hasTieStart?: boolean;
  hasSlurStart?: boolean;
  hasTuplet?: boolean;
  articulations?: string[];
}

export interface MeasureNoteSlot extends EditorNoteInfo {
  beatOffset: number;
  durationBeats: number;
  chordGroupIndex: number;
  chordRootNoteIndex: number;
  isFullMeasureRest: boolean;
}

export interface EditorInsertOptions {
  staff: number;
  step: string;
  octave: number;
  alter: EditorAccidental;
  durationType: EditorDuration;
  dotted?: boolean;
  dots?: EditorDots;
  isRest: boolean;
  isChord?: boolean;
  isTriplet?: boolean;
  atNoteIndex?: number;
  voiceLayer?: 1 | 2;
}

export interface SmartInsertOptions {
  staff: number;
  step: string;
  octave: number;
  alter: EditorAccidental;
  durationType: EditorDuration;
  dotted?: boolean;
  dots?: EditorDots;
  isRest: boolean;
  isGrace?: boolean;
  isTriplet?: boolean;
  /** Inserts as a <chord/> note stacked onto the chord group containing this XML noteIndex. */
  chordTargetNoteIndex?: number;
  /** Inserts a standalone note/rest before this XML noteIndex (or replaces placeholder rest). */
  atNoteIndex?: number;
  /** Optional target rhythmic beat offset (in quarter-note beats from measure start) for leading rests. */
  targetBeatOffset?: number;
  /** Explicit placement mode hint; defaults to 'chord' when chordTargetNoteIndex is defined. */
  placementKind?: 'chord' | 'single';
  /** Optional voice layer on the target staff (1 = primary, 2 = secondary polyphonic voice). */
  voiceLayer?: 1 | 2;
}

export interface EditorModifyPatch {
  stepDelta?: number; // diatonic scale steps (+1 = step up, -1 = step down)
  step?: string;
  octave?: number;
  alter?: EditorAccidental;
  durationType?: EditorDuration;
  dotted?: boolean;
  dots?: EditorDots;
}

const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;

const DURATION_WEIGHTS: Record<EditorDuration, number> = {
  whole: 4,
  half: 2,
  quarter: 1,
  eighth: 0.5,
  '16th': 0.25,
  '32nd': 0.125,
  '64th': 0.0625,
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
    const attr = m.getAttribute('number');
    if (attr !== null && attr.trim() !== '' && Number(attr) === measureNumber) return m;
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
    const attr = m.getAttribute('number');
    const parsedNum = attr !== null && attr.trim() !== '' ? Number(attr) : NaN;
    const num = Number.isFinite(parsedNum) ? parsedNum : i + 1;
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

function computeTicks(
  divisions: number,
  durType: EditorDuration,
  dots: number,
  isTriplet = false
): number {
  let base = divisions * (DURATION_WEIGHTS[durType] ?? 1);
  if (dots === 1) base *= 1.5;
  else if (dots >= 2) base *= 1.75;
  if (isTriplet) base = (base * 2) / 3;
  return Math.max(1, Math.round(base));
}

function alterToAccidentalTag(alter: EditorAccidental): string | null {
  if (alter === 2) return 'double-sharp';
  if (alter === 1) return 'sharp';
  if (alter === 0) return 'natural';
  if (alter === -1) return 'flat';
  if (alter === -2) return 'flat-flat';
  return null;
}

function accidentalTagToAlter(tag: string | null | undefined): number | null {
  if (!tag) return null;
  const norm = tag.trim().toLowerCase();
  if (norm === 'double-sharp' || norm === 'sharp-sharp') return 2;
  if (norm === 'sharp') return 1;
  if (norm === 'natural') return 0;
  if (norm === 'flat') return -1;
  if (norm === 'flat-flat' || norm === 'double-flat') return -2;
  return null;
}

const SHARP_KEY_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'] as const;
const FLAT_KEY_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'] as const;

function getMeasureNumberAttr(measureEl: Element, fallbackIndex: number): number {
  const attr = measureEl.getAttribute('number');
  if (attr !== null && attr.trim() !== '') {
    const parsed = Number(attr);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackIndex + 1;
}

function getKeyFifthsForMeasureDoc(doc: Document, measureNumber: number): number {
  const part = doc.getElementsByTagName('part')[0];
  if (!part) return 0;
  const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');
  let fifths = 0;
  for (let i = 0; i < measures.length; i++) {
    const m = measures[i];
    const num = getMeasureNumberAttr(m, i);
    const attrs = Array.from(m.children).filter((c) => c.tagName === 'attributes');
    for (const a of attrs) {
      const fEl = a.getElementsByTagName('fifths')[0];
      if (fEl?.textContent) {
        const parsed = parseInt(fEl.textContent, 10);
        if (Number.isFinite(parsed)) fifths = Math.max(-7, Math.min(7, parsed));
      }
    }
    if (num >= measureNumber) break;
  }
  return fifths;
}

function getKeyAlterForStep(fifths: number, step: string): number {
  const up = step.trim().toUpperCase();
  if (fifths > 0) {
    for (let i = 0; i < Math.min(7, fifths); i++) {
      if (SHARP_KEY_ORDER[i] === up) return 1;
    }
  } else if (fifths < 0) {
    for (let i = 0; i < Math.min(7, -fifths); i++) {
      if (FLAT_KEY_ORDER[i] === up) return -1;
    }
  }
  return 0;
}

function resolveEffectiveAlterInMeasureDoc(
  doc: Document,
  measureNumber: number,
  step: string,
  octave: number,
  staff: number,
  beforeNoteIndex?: number
): number {
  const upperStep = step.trim().toUpperCase();
  let effective = getKeyAlterForStep(getKeyFifthsForMeasureDoc(doc, measureNumber), upperStep);
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return effective;

  const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  const limit =
    typeof beforeNoteIndex === 'number'
      ? Math.max(0, Math.min(beforeNoteIndex, directNotes.length))
      : directNotes.length;

  for (let i = 0; i < limit; i++) {
    const note = directNotes[i];
    if (isRestNoteEl(note)) continue;
    if (getNoteStaff(note) !== staff) continue;
    const pitchEl = note.getElementsByTagName('pitch')[0];
    if (!pitchEl) continue;
    const nStep = (pitchEl.getElementsByTagName('step')[0]?.textContent || '').trim().toUpperCase();
    const nOct = parseInt(pitchEl.getElementsByTagName('octave')[0]?.textContent || '', 10);
    if (nStep !== upperStep || nOct !== octave) continue;

    const accVal = accidentalTagToAlter(note.getElementsByTagName('accidental')[0]?.textContent);
    const alterTxt = pitchEl.getElementsByTagName('alter')[0]?.textContent?.trim();
    if (accVal !== null) {
      effective = accVal;
    } else if (alterTxt !== undefined && alterTxt !== '') {
      const parsed = parseInt(alterTxt, 10);
      if (Number.isFinite(parsed)) effective = parsed;
    }
  }

  return effective;
}

/**
 * Resolves the effective sounding chromatic alteration (`-2..2`) for `(step, octave, staff)`
 * at `beforeNoteIndex` in `measureNumber`, accounting for the active key signature `<fifths>`
 * and any earlier accidentals on that same pitch within the measure.
 */
export function resolveEffectiveAlterInMeasure(
  xml: string,
  measureNumber: number,
  step: string,
  octave: number,
  staff = 1,
  beforeNoteIndex?: number
): number {
  const doc = parseXmlDoc(xml);
  if (!doc) return 0;
  return resolveEffectiveAlterInMeasureDoc(doc, measureNumber, step, octave, staff, beforeNoteIndex);
}

function resolveSmartNotePitchAlter(
  doc: Document,
  measureNumber: number,
  step: string,
  octave: number,
  staff: number,
  requestedAlter: EditorAccidental,
  beforeNoteIndex?: number
): { soundingAlter: number; accidentalTag: string | null } {
  const effective = resolveEffectiveAlterInMeasureDoc(
    doc,
    measureNumber,
    step,
    octave,
    staff,
    beforeNoteIndex
  );
  if (requestedAlter === null) {
    return { soundingAlter: effective, accidentalTag: null };
  }
  if (requestedAlter === 0) {
    return {
      soundingAlter: 0,
      accidentalTag: effective !== 0 ? 'natural' : null,
    };
  }
  return {
    soundingAlter: requestedAlter,
    accidentalTag: alterToAccidentalTag(requestedAlter),
  };
}

function getMeasureTimeInfoDoc(
  doc: Document,
  measureNumber: number,
  targetPart?: Element | null
): { divisions: number; beats: number; beatType: number; barTicks: number; stavesCount: number } {
  const part = targetPart || doc.getElementsByTagName('part')[0];
  if (!part) return { divisions: 12, beats: 4, beatType: 4, barTicks: 48, stavesCount: 1 };
  const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');
  let divisions = 12;
  let beats = 4;
  let beatType = 4;
  let stavesCount = 1;

  for (let i = 0; i < measures.length; i++) {
    const m = measures[i];
    const num = getMeasureNumberAttr(m, i);
    const attrs = Array.from(m.children).filter((c) => c.tagName === 'attributes');
    for (const a of attrs) {
      const d = a.getElementsByTagName('divisions')[0];
      if (d?.textContent) {
        const parsed = parseInt(d.textContent, 10);
        if (Number.isFinite(parsed) && parsed > 0) divisions = parsed;
      }
      const st = a.getElementsByTagName('staves')[0];
      if (st?.textContent) {
        const parsed = parseInt(st.textContent, 10);
        if (Number.isFinite(parsed) && parsed > 0) stavesCount = parsed;
      }
      const timeEl = a.getElementsByTagName('time')[0];
      if (timeEl) {
        const b = parseInt(timeEl.getElementsByTagName('beats')[0]?.textContent || '', 10);
        const bt = parseInt(timeEl.getElementsByTagName('beat-type')[0]?.textContent || '', 10);
        if (Number.isFinite(b) && b > 0) beats = b;
        if (Number.isFinite(bt) && bt > 0) beatType = bt;
      }
    }
    const staffEls = m.getElementsByTagName('staff');
    for (let s = 0; s < staffEls.length; s++) {
      const stVal = parseInt(staffEls[s].textContent || '1', 10);
      if (Number.isFinite(stVal) && stVal > stavesCount) stavesCount = stVal;
    }
    if (num >= measureNumber) break;
  }

  const barTicks = Math.max(1, Math.round((beats * divisions * 4) / Math.max(1, beatType)));
  return { divisions, beats, beatType, barTicks, stavesCount };
}

function getLastMeasureNumberDoc(doc: Document): number {
  const part = doc.getElementsByTagName('part')[0];
  if (!part) return 0;
  const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');
  if (!measures.length) return 0;
  return getMeasureNumberAttr(measures[measures.length - 1], measures.length - 1);
}

function detectPrimaryVoiceForStaffDoc(
  doc: Document,
  staff: number,
  targetPart?: Element | null
): string {
  const part = targetPart || doc.getElementsByTagName('part')[0];
  if (part) {
    const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');
    for (let i = measures.length - 1; i >= 0; i--) {
      const notes = Array.from(measures[i].children).filter((c) => c.tagName === 'note');
      for (const n of notes) {
        if (getNoteStaff(n) === staff) {
          const v = n.getElementsByTagName('voice')[0]?.textContent?.trim();
          if (v) return v;
        }
      }
    }
  }
  return staff === 2 ? '5' : String(staff);
}

function appendBlankMeasureDoc(doc: Document): Element | null {
  const parts = Array.from(doc.getElementsByTagName('part'));
  if (parts.length === 0) return null;

  let firstNewMeasure: Element | null = null;
  for (let pIdx = 0; pIdx < parts.length; pIdx++) {
    const part = parts[pIdx];
    const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');
    const lastMeasure = measures[measures.length - 1] || null;
    const lastNum = lastMeasure ? getMeasureNumberAttr(lastMeasure, measures.length - 1) : 0;
    const nextNum = lastNum + 1;
    const info = getMeasureTimeInfoDoc(doc, Math.max(1, lastNum), part);

    // Move any non-repeat final light-heavy barline from the previous last measure to the new last measure
    let hadFinalBarline = false;
    if (lastMeasure) {
      const barlines = Array.from(lastMeasure.children).filter((c) => c.tagName === 'barline');
      for (const b of barlines) {
        const loc = b.getAttribute('location') || 'right';
        const style = b.getElementsByTagName('bar-style')[0]?.textContent?.trim();
        const hasRepeat = b.getElementsByTagName('repeat').length > 0;
        if (loc === 'right' && style === 'light-heavy' && !hasRepeat) {
          lastMeasure.removeChild(b);
          hadFinalBarline = true;
        }
      }
    }

    const newM = doc.createElement('measure');
    newM.setAttribute('number', String(nextNum));

    for (let s = 1; s <= info.stavesCount; s++) {
      if (s > 1) {
        const backup = doc.createElement('backup');
        backup.appendChild(createTextEl(doc, 'duration', String(info.barTicks)));
        newM.appendChild(backup);
      }
      const voice = detectPrimaryVoiceForStaffDoc(doc, s, part);
      const restNote = doc.createElement('note');
      const r = doc.createElement('rest');
      r.setAttribute('measure', 'yes');
      restNote.appendChild(r);
      restNote.appendChild(createTextEl(doc, 'duration', String(info.barTicks)));
      restNote.appendChild(createTextEl(doc, 'voice', voice));
      restNote.appendChild(createTextEl(doc, 'staff', String(s)));
      newM.appendChild(restNote);
    }

    if (hadFinalBarline) {
      const bar = doc.createElement('barline');
      bar.setAttribute('location', 'right');
      bar.appendChild(createTextEl(doc, 'bar-style', 'light-heavy'));
      newM.appendChild(bar);
    }

    part.appendChild(newM);
    if (pIdx === 0) firstNewMeasure = newM;
  }

  return firstNewMeasure;
}

/**
 * Appends a fresh blank full-rest measure at the end of the score, cloning staves,
 * voices, divisions, and barTicks cleanly and moving any final `light-heavy` barline
 * onto the new last measure.
 */
export function appendBlankMeasure(xml: string): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const added = appendBlankMeasureDoc(doc);
  return added ? serializeXmlDoc(doc) : xml;
}

function getMeasureRemainingTicksDoc(
  doc: Document,
  measureNumber: number,
  staff: number,
  voice?: string
): { barTicks: number; usedTicks: number; remainingTicks: number } {
  const info = getMeasureTimeInfoDoc(doc, measureNumber);
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) {
    return { barTicks: info.barTicks, usedTicks: 0, remainingTicks: info.barTicks };
  }

  const staffNotes = Array.from(measureEl.children).filter(
    (c) => c.tagName === 'note' && getNoteStaff(c) === staff
  );
  const targetVoice =
    voice ||
    (staffNotes.length > 0 ? getNoteVoice(staffNotes[0], staff) : staff === 2 ? '5' : '1');

  const voiceEvents = staffNotes.filter(
    (n) =>
      getNoteVoice(n, staff) === targetVoice &&
      !isChordNoteEl(n) &&
      n.getElementsByTagName('grace').length === 0
  );

  let lastPitchedIdx = -1;
  for (let i = voiceEvents.length - 1; i >= 0; i--) {
    if (!isRestNoteEl(voiceEvents[i])) {
      lastPitchedIdx = i;
      break;
    }
  }

  let usedTicks = 0;
  if (lastPitchedIdx >= 0) {
    for (let i = 0; i <= lastPitchedIdx; i++) {
      const dur = parseInt(voiceEvents[i].getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
      usedTicks += Math.max(0, dur);
    }
  }

  return {
    barTicks: info.barTicks,
    usedTicks,
    remainingTicks: Math.max(0, info.barTicks - usedTicks),
  };
}

/**
 * Returns measure capacity (`barTicks`), currently occupied musical ticks (`usedTicks`),
 * and available remaining ticks (`remainingTicks`) for `(measureNumber, staff, voice)`.
 */
export function getMeasureRemainingTicks(
  xml: string,
  measureNumber: number,
  staff: number,
  voice?: string
): { barTicks: number; usedTicks: number; remainingTicks: number } {
  const doc = parseXmlDoc(xml);
  if (!doc) return { barTicks: 48, usedTicks: 0, remainingTicks: 48 };
  return getMeasureRemainingTicksDoc(doc, measureNumber, staff, voice);
}

function createTextEl(doc: Document, tag: string, text: string): Element {
  const el = doc.createElement(tag);
  el.textContent = text;
  return el;
}

function ensureAttributesEl(doc: Document, measureEl: Element): Element {
  const existing = Array.from(measureEl.children).find((c) => c.tagName === 'attributes');
  if (existing) return existing;
  const attrs = doc.createElement('attributes');
  measureEl.insertBefore(attrs, measureEl.firstChild);
  return attrs;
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
    dots: EditorDots;
    isRest: boolean;
    isChord?: boolean;
    isGrace?: boolean;
    isTriplet?: boolean;
    /** When provided, overrides the `<accidental>` tag derived from `opts.alter`. */
    explicitAccidentalTag?: string | null;
    /** Optional exact tick override (e.g. tied continuation segments). */
    durationTicksOverride?: number;
    tieTypes?: Array<'start' | 'stop'>;
  }
): Element {
  const note = doc.createElement('note');
  if (opts.isGrace && !opts.isRest) {
    const graceEl = doc.createElement('grace');
    graceEl.setAttribute('slash', 'yes');
    note.appendChild(graceEl);
  }
  if (opts.isChord && !opts.isRest) {
    note.appendChild(doc.createElement('chord'));
  }
  if (opts.isRest) {
    note.appendChild(doc.createElement('rest'));
  } else {
    const pitch = doc.createElement('pitch');
    pitch.appendChild(createTextEl(doc, 'step', opts.step));
    if (opts.alter !== null && opts.alter !== 0) {
      pitch.appendChild(createTextEl(doc, 'alter', String(opts.alter)));
    }
    pitch.appendChild(createTextEl(doc, 'octave', String(opts.octave)));
    note.appendChild(pitch);
  }

  if (!opts.isGrace) {
    const durTicks =
      typeof opts.durationTicksOverride === 'number'
        ? Math.max(1, Math.round(opts.durationTicksOverride))
        : computeTicks(divisions, opts.durationType, opts.dots, !!opts.isTriplet);
    note.appendChild(createTextEl(doc, 'duration', String(durTicks)));
  }
  if (!opts.isRest && !opts.isGrace && opts.tieTypes && opts.tieTypes.length > 0) {
    for (const tt of opts.tieTypes) {
      const tieEl = doc.createElement('tie');
      tieEl.setAttribute('type', tt);
      note.appendChild(tieEl);
    }
  }
  note.appendChild(createTextEl(doc, 'voice', opts.voice));
  note.appendChild(createTextEl(doc, 'type', opts.isGrace ? (opts.durationType || 'eighth') : opts.durationType));
  if (opts.isGrace) {
    note.appendChild(createTextEl(doc, 'stem', 'up'));
  }
  if (!opts.isGrace) {
    for (let d = 0; d < opts.dots; d++) {
      note.appendChild(doc.createElement('dot'));
    }
  }
  const accTag = opts.isRest
    ? null
    : opts.explicitAccidentalTag !== undefined
      ? opts.explicitAccidentalTag
      : alterToAccidentalTag(opts.alter);
  if (accTag) {
    note.appendChild(createTextEl(doc, 'accidental', accTag));
  }
  if (opts.isTriplet) {
    const tm = doc.createElement('time-modification');
    tm.appendChild(createTextEl(doc, 'actual-notes', '3'));
    tm.appendChild(createTextEl(doc, 'normal-notes', '2'));
    note.appendChild(tm);
  }
  note.appendChild(createTextEl(doc, 'staff', String(opts.staff)));
  const notations = doc.createElement('notations');
  if (!opts.isRest && opts.tieTypes && opts.tieTypes.length > 0) {
    for (const tt of opts.tieTypes) {
      const tiedEl = doc.createElement('tied');
      tiedEl.setAttribute('type', tt);
      notations.appendChild(tiedEl);
    }
  }
  note.appendChild(notations);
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
  const baseIdx = staffNumber === 2 ? 2 * 7 + 2 : 4 * 7 + 0;
  const topSteps = 16;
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
  return getMeasureNoteSlots(xml, measureNumber);
}

/** Alias for `listMeasureNotes` returning enhanced note metadata for a measure. */
export function getMeasureNotes(xml: string, measureNumber: number): MeasureNoteSlot[] {
  return getMeasureNoteSlots(xml, measureNumber);
}

/**
 * Parses all `<note>` children in a measure and computes exact staff, voice, beat offset,
 * chord group membership, and pitch/duration metadata.
 */
export function getMeasureNoteSlots(xml: string, measureNumber: number): MeasureNoteSlot[] {
  const doc = parseXmlDoc(xml);
  if (!doc) return [];
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return [];

  const divisions = getDivisionsForMeasure(doc, measureNumber);
  const validDurs: EditorDuration[] = [
    'whole',
    'half',
    'quarter',
    'eighth',
    '16th',
    '32nd',
    '64th',
  ];

  const slots: MeasureNoteSlot[] = [];
  let cursorDiv = 0;
  let prevNoteStartDiv = 0;
  let noteIdx = 0;
  const chordGroupCounterByStaff = new Map<number, number>();
  const lastRootByStaffVoice = new Map<string, { groupIndex: number; rootNoteIndex: number; beatOffset: number }>();

  for (const child of Array.from(measureEl.children)) {
    const tag = child.tagName;
    if (tag === 'backup') {
      const dur = parseInt(child.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
      cursorDiv = Math.max(0, cursorDiv - dur);
      continue;
    }
    if (tag === 'forward') {
      const dur = parseInt(child.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
      cursorDiv += dur;
      continue;
    }
    if (tag !== 'note') continue;

    const idx = noteIdx++;
    const restEl = child.getElementsByTagName('rest')[0];
    const isRest = !!restEl;
    const isFullMeasureRest = isRest && restEl.getAttribute('measure') === 'yes';
    const isChord = child.getElementsByTagName('chord').length > 0;
    const isGrace = child.getElementsByTagName('grace').length > 0;
    const staffEl = child.getElementsByTagName('staff')[0];
    const staff = staffEl?.textContent ? Math.max(1, parseInt(staffEl.textContent, 10) || 1) : 1;
    const voiceEl = child.getElementsByTagName('voice')[0];
    const voice = voiceEl?.textContent || (staff === 2 ? '5' : '1');
    const durDiv = isGrace
      ? 0
      : Math.max(0, parseInt(child.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0);
    const durationBeats = durDiv > 0 ? durDiv / Math.max(1, divisions) : 1;

    const svKey = `${staff}:${voice}`;
    let beatOffset: number;
    let chordGroupIndex: number;
    let chordRootNoteIndex: number;

    if (isChord) {
      const prev = lastRootByStaffVoice.get(svKey);
      beatOffset = prev ? prev.beatOffset : prevNoteStartDiv / Math.max(1, divisions);
      chordGroupIndex = prev ? prev.groupIndex : chordGroupCounterByStaff.get(staff) ?? 0;
      chordRootNoteIndex = prev ? prev.rootNoteIndex : Math.max(0, idx - 1);
    } else {
      prevNoteStartDiv = cursorDiv;
      beatOffset = cursorDiv / Math.max(1, divisions);
      const nextGroup = chordGroupCounterByStaff.get(staff) ?? 0;
      chordGroupIndex = nextGroup;
      chordRootNoteIndex = idx;
      chordGroupCounterByStaff.set(staff, nextGroup + 1);
      lastRootByStaffVoice.set(svKey, { groupIndex: chordGroupIndex, rootNoteIndex: idx, beatOffset });
      if (!isGrace) {
        cursorDiv += durDiv;
      }
    }

    const typeEl = child.getElementsByTagName('type')[0];
    const rawType = (typeEl?.textContent || '') as EditorDuration;
    const durationType: EditorDuration = validDurs.includes(rawType)
      ? rawType
      : durationNameForTicks(durationBeats);
    const dotCount = Math.min(2, child.getElementsByTagName('dot').length) as EditorDots;
    const pitchEl = child.getElementsByTagName('pitch')[0];
    const step = pitchEl?.getElementsByTagName('step')[0]?.textContent || undefined;
    const alterTxt = pitchEl?.getElementsByTagName('alter')[0]?.textContent;
    const alter = alterTxt !== undefined && alterTxt !== null && alterTxt !== '' ? parseInt(alterTxt, 10) : undefined;
    const octTxt = pitchEl?.getElementsByTagName('octave')[0]?.textContent;
    const octave = octTxt !== undefined && octTxt !== null && octTxt !== '' ? parseInt(octTxt, 10) : undefined;

    const hasTieStart = Array.from(child.getElementsByTagName('tie')).some(
      (t) => t.getAttribute('type') === 'start'
    );
    const hasSlurStart = Array.from(child.getElementsByTagName('slur')).some(
      (s) => s.getAttribute('type') === 'start'
    );
    const hasTuplet = child.getElementsByTagName('time-modification').length > 0;
    const arts: string[] = [];
    const artParent = child.getElementsByTagName('articulations')[0];
    if (artParent) {
      for (const ch of Array.from(artParent.children)) {
        arts.push(ch.tagName);
      }
    }
    if (child.getElementsByTagName('fermata').length > 0) arts.push('fermata');

    slots.push({
      measureNumber,
      noteIndex: idx,
      staff,
      voice,
      step,
      alter,
      octave,
      isChord,
      isRest,
      isFullMeasureRest,
      durationType,
      dots: dotCount,
      dotted: dotCount > 0,
      beatOffset,
      durationBeats,
      chordGroupIndex,
      chordRootNoteIndex,
      hasTieStart,
      hasSlurStart,
      hasTuplet,
      articulations: arts,
    });
  }

  return slots;
}

function durationNameForTicks(ratio: number): EditorDuration {
  if (ratio >= 3.5) return 'whole';
  if (ratio >= 1.75) return 'half';
  if (ratio >= 0.85) return 'quarter';
  if (ratio >= 0.42) return 'eighth';
  if (ratio >= 0.21) return '16th';
  if (ratio >= 0.1) return '32nd';
  return '64th';
}

function getNoteStaff(noteEl: Element): number {
  const txt = noteEl.getElementsByTagName('staff')[0]?.textContent;
  return txt ? Math.max(1, parseInt(txt, 10) || 1) : 1;
}

function getNoteVoice(noteEl: Element, fallbackStaff: number): string {
  return noteEl.getElementsByTagName('voice')[0]?.textContent || (fallbackStaff === 2 ? '5' : '1');
}

function isChordNoteEl(noteEl: Element): boolean {
  return Array.from(noteEl.children).some((c) => c.tagName === 'chord');
}

function isRestNoteEl(noteEl: Element): boolean {
  return Array.from(noteEl.children).some((c) => c.tagName === 'rest');
}

function getNotePitchKey(noteEl: Element): string | null {
  const pitch = noteEl.getElementsByTagName('pitch')[0];
  if (!pitch) return null;
  const step = (pitch.getElementsByTagName('step')[0]?.textContent || '').trim().toUpperCase();
  const octave = parseInt(pitch.getElementsByTagName('octave')[0]?.textContent || '4', 10);
  const alterRaw = pitch.getElementsByTagName('alter')[0]?.textContent;
  const alter = alterRaw ? parseInt(alterRaw, 10) || 0 : 0;
  if (!step || Number.isNaN(octave)) return null;
  return `${step}:${alter}:${octave}`;
}

/**
 * Given a measure's direct `<note>` children and a target index, returns the full
 * chord group (root note followed by all contiguous `<chord/>` sibling notes of the same voice/staff).
 */
function getChordGroupElements(directNotes: Element[], targetIndex: number): {
  rootIndex: number;
  lastIndex: number;
  elements: Element[];
} {
  if (targetIndex < 0 || targetIndex >= directNotes.length) {
    return { rootIndex: -1, lastIndex: -1, elements: [] };
  }
  const ref = directNotes[targetIndex];
  const refStaff = getNoteStaff(ref);
  const refVoice = getNoteVoice(ref, refStaff);

  let rootIndex = targetIndex;
  while (rootIndex > 0 && isChordNoteEl(directNotes[rootIndex])) {
    const prev = directNotes[rootIndex - 1];
    if (getNoteStaff(prev) !== refStaff || getNoteVoice(prev, refStaff) !== refVoice) break;
    rootIndex--;
  }

  let lastIndex = rootIndex;
  while (lastIndex + 1 < directNotes.length) {
    const next = directNotes[lastIndex + 1];
    if (!isChordNoteEl(next)) break;
    if (getNoteStaff(next) !== refStaff || getNoteVoice(next, refStaff) !== refVoice) break;
    lastIndex++;
  }

  return {
    rootIndex,
    lastIndex,
    elements: directNotes.slice(rootIndex, lastIndex + 1),
  };
}

/**
 * Splits remaining rest ticks cleanly into standard valid MusicXML rest `<note>` elements
 * (preferring dotted & standard binary note values so OSMD renders accurate rhythm).
 */
function buildRemainderRestElements(
  doc: Document,
  divisions: number,
  remTicks: number,
  voice: string,
  staff: number
): Element[] {
  const candidates: Array<{ type: EditorDuration; dots: EditorDots; ticks: number }> = [
    { type: 'whole', dots: 0, ticks: computeTicks(divisions, 'whole', 0) },
    { type: 'half', dots: 1, ticks: computeTicks(divisions, 'half', 1) },
    { type: 'half', dots: 0, ticks: computeTicks(divisions, 'half', 0) },
    { type: 'quarter', dots: 1, ticks: computeTicks(divisions, 'quarter', 1) },
    { type: 'quarter', dots: 0, ticks: computeTicks(divisions, 'quarter', 0) },
    { type: 'eighth', dots: 1, ticks: computeTicks(divisions, 'eighth', 1) },
    { type: 'eighth', dots: 0, ticks: computeTicks(divisions, 'eighth', 0) },
    { type: '16th', dots: 0, ticks: computeTicks(divisions, '16th', 0) },
    { type: '32nd', dots: 0, ticks: computeTicks(divisions, '32nd', 0) },
    { type: '64th', dots: 0, ticks: computeTicks(divisions, '64th', 0) },
  ];

  const out: Element[] = [];
  let left = Math.max(0, Math.round(remTicks));
  let guard = 0;

  while (left > 0 && guard < 6) {
    guard++;
    const match = candidates.find((c) => c.ticks <= left) || candidates[candidates.length - 1];
    const useTicks = Math.min(left, match.ticks);
    const restEl = buildNoteElement(doc, divisions, {
      staff,
      voice,
      step: 'C',
      octave: 4,
      alter: null,
      durationType: match.type,
      dots: match.dots,
      isRest: true,
      isChord: false,
    });
    const dEl = restEl.getElementsByTagName('duration')[0];
    if (dEl) dEl.textContent = String(useTicks);
    out.push(restEl);
    left -= useTicks;
  }

  return out;
}

/**
 * Generates beat-aligned rest `<note>` elements covering `[startTicks, startTicks + spanTicks)`
 * inside a measure of `barTicks`, merging consecutive rests into the cleanest engraved rest values
 * without awkwardly straddling major beats or half-measure boundaries.
 */
function buildBeatAlignedRestElements(
  doc: Document,
  divisions: number,
  startTicks: number,
  spanTicks: number,
  beats: number,
  beatType: number,
  barTicks: number,
  voice: string,
  staff: number
): Element[] {
  const safeSpan = Math.max(0, Math.round(spanTicks));
  if (safeSpan === 0) return [];
  if (startTicks === 0 && safeSpan >= barTicks) {
    const restNote = doc.createElement('note');
    const r = doc.createElement('rest');
    r.setAttribute('measure', 'yes');
    restNote.appendChild(r);
    restNote.appendChild(createTextEl(doc, 'duration', String(barTicks)));
    restNote.appendChild(createTextEl(doc, 'voice', voice));
    restNote.appendChild(createTextEl(doc, 'staff', String(staff)));
    return [restNote];
  }

  const beatTicks = Math.max(1, Math.round((divisions * 4) / Math.max(1, beatType)));
  const isCompound = beatType === 8 && beats >= 6 && beats % 3 === 0;
  const alignUnit = isCompound ? beatTicks * 3 : beatTicks;
  const allowDottedHalfInSimple = beats === 3 && beatType === 4;
  const halfTicks = computeTicks(divisions, 'half', 0);

  const candidates: Array<{ type: EditorDuration; dots: EditorDots; ticks: number }> = [
    { type: 'whole', dots: 0, ticks: computeTicks(divisions, 'whole', 0) },
    ...(isCompound || allowDottedHalfInSimple
      ? [{ type: 'half' as EditorDuration, dots: 1 as EditorDots, ticks: computeTicks(divisions, 'half', 1) }]
      : []),
    { type: 'half', dots: 0, ticks: halfTicks },
    ...(isCompound
      ? [{ type: 'quarter' as EditorDuration, dots: 1 as EditorDots, ticks: computeTicks(divisions, 'quarter', 1) }]
      : []),
    { type: 'quarter', dots: 0, ticks: computeTicks(divisions, 'quarter', 0) },
    { type: 'eighth', dots: 1, ticks: computeTicks(divisions, 'eighth', 1) },
    { type: 'eighth', dots: 0, ticks: computeTicks(divisions, 'eighth', 0) },
    { type: '16th', dots: 0, ticks: computeTicks(divisions, '16th', 0) },
    { type: '32nd', dots: 0, ticks: computeTicks(divisions, '32nd', 0) },
    { type: '64th', dots: 0, ticks: computeTicks(divisions, '64th', 0) },
  ];

  const out: Element[] = [];
  let pos = Math.max(0, Math.round(startTicks));
  const endPos = pos + safeSpan;
  let guard = 0;

  while (pos < endPos && guard < 16) {
    guard++;
    const rem = endPos - pos;
    const modAlign = pos % alignUnit;

    if (modAlign !== 0) {
      // Finish the current beat first so rests never drift off-beat
      const toNextBeat = Math.min(rem, alignUnit - modAlign);
      const exact = candidates.find((c) => c.ticks === toNextBeat);
      if (exact) {
        out.push(
          buildNoteElement(doc, divisions, {
            staff,
            voice,
            step: 'C',
            octave: 4,
            alter: null,
            durationType: exact.type,
            dots: exact.dots,
            isRest: true,
            isChord: false,
          })
        );
        pos += exact.ticks;
      } else {
        const parts = buildRemainderRestElements(doc, divisions, toNextBeat, voice, staff);
        out.push(...parts);
        pos += toNextBeat;
      }
      continue;
    }

    // On a beat boundary: pick largest cleanly aligned rest
    const canPlaceHalf =
      !isCompound &&
      beats % 2 === 0 &&
      (pos === 0 || pos % (beatTicks * 2) === 0);
    const match = candidates.find((c) => {
      if (c.ticks > rem) return false;
      if (c.type === 'whole' && pos !== 0) return false;
      if (c.type === 'half' && c.dots === 0 && !isCompound && beats % 2 === 0 && !canPlaceHalf) {
        return false;
      }
      if (c.type === 'half' && c.dots === 0 && beats === 3 && beatType === 4 && pos !== 0) {
        return false;
      }
      return true;
    });

    if (match) {
      const restEl = buildNoteElement(doc, divisions, {
        staff,
        voice,
        step: 'C',
        octave: 4,
        alter: null,
        durationType: match.type,
        dots: match.dots,
        isRest: true,
        isChord: false,
      });
      const dEl = restEl.getElementsByTagName('duration')[0];
      if (dEl) dEl.textContent = String(match.ticks);
      out.push(restEl);
      pos += match.ticks;
    } else {
      const chunk = Math.min(rem, alignUnit);
      const parts = buildRemainderRestElements(doc, divisions, chunk, voice, staff);
      out.push(...parts);
      pos += chunk;
    }
  }

  return out;
}

/**
 * Sets the duration/type/dots of every note in a pitched chord column to match `ticks`
 * (using the largest standard duration fitting `ticks`, dropping tuplet tags if clamped).
 */
function setColumnTicks(
  doc: Document,
  columnElements: Element[],
  divisions: number,
  targetTicks: number
): void {
  const safeTicks = Math.max(1, Math.round(targetTicks));
  const seg = decomposeTicksToStandardDurations(divisions, safeTicks)[0];
  for (const el of columnElements) {
    const durEl = el.getElementsByTagName('duration')[0];
    if (durEl) durEl.textContent = String(safeTicks);
    else {
      el.insertBefore(
        createTextEl(doc, 'duration', String(safeTicks)),
        el.getElementsByTagName('voice')[0] || null
      );
    }
    const typeEl = el.getElementsByTagName('type')[0];
    if (typeEl) typeEl.textContent = seg.type;
    else {
      el.insertBefore(
        createTextEl(doc, 'type', seg.type),
        el.getElementsByTagName('staff')[0] || null
      );
    }
    for (const d of Array.from(el.getElementsByTagName('dot'))) {
      el.removeChild(d);
    }
    const dotAnchor =
      el.getElementsByTagName('type')[0]?.nextSibling ||
      el.getElementsByTagName('staff')[0] ||
      null;
    for (let i = 0; i < seg.dots; i++) {
      el.insertBefore(doc.createElement('dot'), dotAnchor);
    }
    for (const tm of Array.from(el.children).filter((c) => c.tagName === 'time-modification')) {
      el.removeChild(tm);
    }
  }
}

/**
 * Normalizes the rhythm of one `(staff, voice)` stream inside `measureEl` so that:
 * - Case A (all rests): collapses to a single `<rest measure="yes"/>` of `barTicks`.
 * - Case B (has pitched notes): strictly enforces `sum(ticks) == barTicks` (shrinking/dropping
 *   trailing rests, then interior rests, then clamping overflowing pitched columns), merges
 *   consecutive rests into beat-aligned rest symbols, fills underfull measures up to `barTicks`,
 *   and keeps grand-staff `<backup><duration>` aligned to `barTicks`.
 */
function normalizeVoiceRhythmInMeasureDoc(
  doc: Document,
  measureEl: Element,
  measureNumber: number,
  staff: number,
  voice: string
): void {
  const { divisions, beats, beatType, barTicks, stavesCount } = getMeasureTimeInfoDoc(
    doc,
    measureNumber,
    measureEl.parentElement
  );
  const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');

  interface VoiceCol {
    elements: Element[];
    isRest: boolean;
    isGrace: boolean;
    ticks: number;
  }

  const columns: VoiceCol[] = [];
  for (let i = 0; i < directNotes.length; i++) {
    const n = directNotes[i];
    if (getNoteStaff(n) !== staff || getNoteVoice(n, staff) !== voice) continue;
    if (isChordNoteEl(n) && columns.length > 0 && !columns[columns.length - 1].isRest) {
      columns[columns.length - 1].elements.push(n);
      continue;
    }
    const isRest = isRestNoteEl(n);
    const isGrace = n.getElementsByTagName('grace').length > 0;
    const rawTicks = isGrace
      ? 0
      : Math.max(
          0,
          parseInt(n.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0
        );
    columns.push({ elements: [n], isRest, isGrace, ticks: rawTicks });
  }

  if (columns.length === 0) return;

  const hasPitched = columns.some((c) => !c.isRest);
  const insertAnchorBeforeFirst = columns[0].elements[0];

  // Case A: All rests -> single full-measure rest
  if (!hasPitched) {
    const firstEl = columns[0].elements[0];
    const isAlreadyClean =
      columns.length === 1 &&
      columns[0].elements.length === 1 &&
      firstEl.getElementsByTagName('rest')[0]?.getAttribute('measure') === 'yes' &&
      columns[0].ticks === barTicks;
    if (!isAlreadyClean) {
      const fullRest = buildBeatAlignedRestElements(
        doc,
        divisions,
        0,
        barTicks,
        beats,
        beatType,
        barTicks,
        voice,
        staff
      )[0];
      measureEl.insertBefore(fullRest, insertAnchorBeforeFirst);
      for (const col of columns) {
        for (const el of col.elements) {
          if (el.parentNode === measureEl) measureEl.removeChild(el);
        }
      }
    }
  } else {
    // Case B: Pitched notes present -> strictly enforce sum(ticks) <= barTicks
    const activeCols = columns.filter((c) => !c.isGrace);
    const sumTicks = () => activeCols.reduce((acc, c) => acc + c.ticks, 0);

    let total = sumTicks();
    if (total > barTicks) {
      // 1) Shrink / drop trailing rests from the end
      let excess = total - barTicks;
      for (let i = activeCols.length - 1; i >= 0 && excess > 0; i--) {
        if (!activeCols[i].isRest) break;
        const drop = Math.min(activeCols[i].ticks, excess);
        activeCols[i].ticks -= drop;
        excess -= drop;
      }
      // 2) Shrink / drop interior rests from the end
      for (let i = activeCols.length - 1; i >= 0 && excess > 0; i--) {
        if (!activeCols[i].isRest || activeCols[i].ticks <= 0) continue;
        const drop = Math.min(activeCols[i].ticks, excess);
        activeCols[i].ticks -= drop;
        excess -= drop;
      }
      // 3) Clamp overflowing pitched columns so measure NEVER exceeds barTicks
      if (excess > 0) {
        let cursor = 0;
        const pitchedCount = activeCols.filter((c) => !c.isRest).length;
        for (let i = 0; i < activeCols.length; i++) {
          const col = activeCols[i];
          if (col.ticks <= 0) continue;
          if (cursor >= barTicks) {
            if (pitchedCount > 1 || col.isRest) {
              col.ticks = 0;
            }
          } else if (cursor + col.ticks > barTicks) {
            const clamped = Math.max(1, barTicks - cursor);
            col.ticks = clamped;
            if (!col.isRest) {
              setColumnTicks(doc, col.elements, divisions, clamped);
            }
            cursor = barTicks;
          } else {
            cursor += col.ticks;
          }
        }
      }
    }

    // Rebuild stream in place, merging consecutive rests into beat-aligned rests
    // and appending remainder rests if underfull.
    const removedZeroCols: Element[] = [];
    const liveCols: VoiceCol[] = [];
    for (const col of columns) {
      if (!col.isGrace && col.ticks <= 0) {
        removedZeroCols.push(...col.elements);
      } else {
        liveCols.push(col);
      }
    }

    let cursor = 0;
    let i = 0;
    while (i < liveCols.length) {
      const col = liveCols[i];
      if (!col.isRest) {
        if (!col.isGrace) cursor += col.ticks;
        i++;
        continue;
      }

      // Collect consecutive rest run
      let j = i;
      let runTicks = 0;
      const runEls: Element[] = [];
      while (j < liveCols.length && liveCols[j].isRest) {
        runTicks += liveCols[j].ticks;
        runEls.push(...liveCols[j].elements);
        j++;
      }

      const alignedRests = buildBeatAlignedRestElements(
        doc,
        divisions,
        cursor,
        runTicks,
        beats,
        beatType,
        barTicks,
        voice,
        staff
      );

      // Check if existing rest run already matches exact count/durations/types
      const sameRun =
        runEls.length === alignedRests.length &&
        runEls.every((oldEl, idx) => {
          const newEl = alignedRests[idx];
          const oldDur = oldEl.getElementsByTagName('duration')[0]?.textContent || '';
          const newDur = newEl.getElementsByTagName('duration')[0]?.textContent || '';
          const oldType = oldEl.getElementsByTagName('type')[0]?.textContent || '';
          const newType = newEl.getElementsByTagName('type')[0]?.textContent || '';
          const oldMeas = oldEl.getElementsByTagName('rest')[0]?.getAttribute('measure') || '';
          const newMeas = newEl.getElementsByTagName('rest')[0]?.getAttribute('measure') || '';
          const oldDots = oldEl.getElementsByTagName('dot').length;
          const newDots = newEl.getElementsByTagName('dot').length;
          return (
            oldDur === newDur &&
            oldType === newType &&
            oldMeas === newMeas &&
            oldDots === newDots
          );
        });

      if (!sameRun) {
        const anchor = runEls[0];
        for (const nr of alignedRests) {
          measureEl.insertBefore(nr, anchor);
        }
        for (const oldEl of runEls) {
          if (oldEl.parentNode === measureEl) measureEl.removeChild(oldEl);
        }
      }

      cursor += runTicks;
      i = j;
    }

    for (const el of removedZeroCols) {
      if (el.parentNode === measureEl) measureEl.removeChild(el);
    }

    // Fill underfull measure cleanly up to barTicks
    if (cursor < barTicks) {
      const remRests = buildBeatAlignedRestElements(
        doc,
        divisions,
        cursor,
        barTicks - cursor,
        beats,
        beatType,
        barTicks,
        voice,
        staff
      );
      const anchor = findStaffAppendAnchor(measureEl, staff);
      for (const rr of remRests) {
        if (anchor) measureEl.insertBefore(rr, anchor);
        else measureEl.appendChild(rr);
      }
    }
  }

  // Sync grand-staff <backup><duration> safely without clobbering valid partial polyphonic backups
  if (stavesCount > 1) {
    let segTicks = 0;
    let sawEditedVoice = false;
    for (const child of Array.from(measureEl.children)) {
      if (child.tagName === 'note') {
        const isCh = Array.from(child.children).some((c) => c.tagName === 'chord');
        const isGr = child.getElementsByTagName('grace').length > 0;
        if (!isCh && !isGr) {
          segTicks += Math.max(
            0,
            parseInt(child.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0
          );
        }
        if (getNoteStaff(child) === staff && getNoteVoice(child, staff) === voice) {
          sawEditedVoice = true;
        }
      } else if (child.tagName === 'forward') {
        segTicks += Math.max(
          0,
          parseInt(child.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0
        );
      } else if (child.tagName === 'backup') {
        const dEl = child.getElementsByTagName('duration')[0];
        const curVal = parseInt(dEl?.textContent || '0', 10) || 0;
        const maxBack = Math.max(1, segTicks > 0 ? segTicks : barTicks);
        if (curVal <= 0 || curVal > maxBack || (sawEditedVoice && segTicks === barTicks)) {
          const nextVal = sawEditedVoice && segTicks === barTicks ? barTicks : maxBack;
          if (dEl) dEl.textContent = String(nextVal);
          else child.appendChild(createTextEl(doc, 'duration', String(nextVal)));
          segTicks = Math.max(0, segTicks - nextVal);
        } else {
          segTicks = Math.max(0, segTicks - curVal);
        }
        sawEditedVoice = false;
      }
    }
  }
}

/**
 * Finds the DOM node right after the last `<note>` of `staff` (respecting `<backup>` in grand staves
 * and `<barline>` at the end of a measure).
 */
function findStaffAppendAnchor(measureEl: Element, staff: number): ChildNode | null {
  const children = Array.from(measureEl.children);
  let lastStaffNote: Element | null = null;
  for (const ch of children) {
    if (ch.tagName === 'note' && getNoteStaff(ch) === staff) {
      lastStaffNote = ch;
    }
  }
  if (lastStaffNote) {
    return lastStaffNote.nextSibling;
  }
  if (staff === 1) {
    const firstBackup = children.find((c) => c.tagName === 'backup');
    if (firstBackup) return firstBackup;
  }
  return children.find((c) => c.tagName === 'barline') || null;
}

function replaceOrConsumeRest(
  doc: Document,
  measureEl: Element,
  restEl: Element,
  newEl: Element,
  divisions: number,
  newTicks: number,
  voice: string,
  staff: number
): void {
  const oldTicks = parseInt(restEl.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
  measureEl.insertBefore(newEl, restEl);
  if (oldTicks > newTicks) {
    const remRests = buildRemainderRestElements(doc, divisions, oldTicks - newTicks, voice, staff);
    for (const rr of remRests) {
      measureEl.insertBefore(rr, restEl);
    }
  }
  measureEl.removeChild(restEl);
}

function decomposeTicksToStandardDurations(
  divisions: number,
  totalTicks: number
): Array<{ type: EditorDuration; dots: EditorDots; ticks: number }> {
  const candidates: Array<{ type: EditorDuration; dots: EditorDots; ticks: number }> = [
    { type: 'whole', dots: 0, ticks: computeTicks(divisions, 'whole', 0) },
    { type: 'half', dots: 1, ticks: computeTicks(divisions, 'half', 1) },
    { type: 'half', dots: 0, ticks: computeTicks(divisions, 'half', 0) },
    { type: 'quarter', dots: 1, ticks: computeTicks(divisions, 'quarter', 1) },
    { type: 'quarter', dots: 0, ticks: computeTicks(divisions, 'quarter', 0) },
    { type: 'eighth', dots: 1, ticks: computeTicks(divisions, 'eighth', 1) },
    { type: 'eighth', dots: 0, ticks: computeTicks(divisions, 'eighth', 0) },
    { type: '16th', dots: 1, ticks: computeTicks(divisions, '16th', 1) },
    { type: '16th', dots: 0, ticks: computeTicks(divisions, '16th', 0) },
    { type: '32nd', dots: 0, ticks: computeTicks(divisions, '32nd', 0) },
    { type: '64th', dots: 0, ticks: computeTicks(divisions, '64th', 0) },
  ];

  const out: Array<{ type: EditorDuration; dots: EditorDots; ticks: number }> = [];
  let left = Math.max(1, Math.round(totalTicks));
  let guard = 0;

  while (left > 0 && guard < 6) {
    guard++;
    const match = candidates.find((c) => c.ticks <= left) || candidates[candidates.length - 1];
    const useTicks = Math.min(left, match.ticks);
    out.push({ type: match.type, dots: match.dots, ticks: useTicks });
    left -= useTicks;
  }

  return out;
}

function findVoiceTrailingRests(
  measureEl: Element,
  staff: number,
  voice: string
): { staffVoiceNotes: Element[]; lastPitchedIdx: number; trailingRests: Element[] } {
  const staffVoiceNotes = Array.from(measureEl.children).filter(
    (c) => c.tagName === 'note' && getNoteStaff(c) === staff && getNoteVoice(c, staff) === voice
  );
  let lastPitchedIdx = -1;
  for (let i = staffVoiceNotes.length - 1; i >= 0; i--) {
    if (!isRestNoteEl(staffVoiceNotes[i])) {
      lastPitchedIdx = i;
      break;
    }
  }
  const trailingRests = staffVoiceNotes.slice(lastPitchedIdx + 1);
  return { staffVoiceNotes, lastPitchedIdx, trailingRests };
}

/**
 * Rebuilds trailing remainder rests after the last pitched note of `(staff, voice)` so total
 * ticks stay aligned to `barTicks` without ever disturbing `<backup>` or `<barline>` elements.
 */
function rebalanceTrailingRestsForVoice(
  doc: Document,
  measureEl: Element,
  staff: number,
  voice: string,
  divisions: number,
  barTicks: number
): void {
  const { staffVoiceNotes, lastPitchedIdx, trailingRests } = findVoiceTrailingRests(
    measureEl,
    staff,
    voice
  );
  if (lastPitchedIdx < 0) return;

  let usedTicks = 0;
  for (let i = 0; i <= lastPitchedIdx; i++) {
    const n = staffVoiceNotes[i];
    if (isChordNoteEl(n) || n.getElementsByTagName('grace').length > 0) continue;
    usedTicks += Math.max(
      0,
      parseInt(n.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0
    );
  }

  const lastPitchedEl = staffVoiceNotes[lastPitchedIdx];
  for (const r of trailingRests) {
    if (r.parentNode === measureEl) measureEl.removeChild(r);
  }

  const remTicks = barTicks - usedTicks;
  if (remTicks > 0) {
    const { beats, beatType } = getMeasureTimeInfoDoc(
      doc,
      getMeasureNumberAttr(measureEl, 0),
      measureEl.parentElement
    );
    const remRests = buildBeatAlignedRestElements(
      doc,
      divisions,
      usedTicks,
      remTicks,
      beats,
      beatType,
      barTicks,
      voice,
      staff
    );
    const anchor = lastPitchedEl.nextSibling;
    for (const rr of remRests) {
      if (anchor) measureEl.insertBefore(rr, anchor);
      else measureEl.appendChild(rr);
    }
  }
}

function measureIndexHasAnyPitchedNoteDoc(doc: Document, measureIndex: number): boolean {
  const parts = Array.from(doc.getElementsByTagName('part'));
  for (const part of parts) {
    const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');
    const m = measures[measureIndex];
    if (!m) continue;
    const notes = Array.from(m.children).filter((c) => c.tagName === 'note');
    if (notes.some((n) => !isRestNoteEl(n))) return true;
  }
  return false;
}

/**
 * Always keeps at least `minTrailing` (default 2) completely empty buffer measures at the end
 * of the score so writing near the end never causes disruptive layout jumps.
 */
function ensureTrailingBlankMeasuresDoc(
  doc: Document,
  touchedMeasureNumber: number,
  minTrailing = 2
): void {
  const part0 = doc.getElementsByTagName('part')[0];
  if (!part0) return;
  const measures = Array.from(part0.children).filter((c) => c.tagName === 'measure');
  if (measures.length === 0) return;

  let trailingEmpty = 0;
  for (let i = measures.length - 1; i >= 0; i--) {
    if (measureIndexHasAnyPitchedNoteDoc(doc, i)) break;
    trailingEmpty++;
  }

  const lastNum = getLastMeasureNumberDoc(doc);
  const neededForTouched = touchedMeasureNumber >= lastNum - minTrailing ? 1 : 0;
  let guard = 0;
  while ((trailingEmpty < minTrailing || guard < neededForTouched && trailingEmpty < minTrailing) && guard < minTrailing + 2) {
    if (!appendBlankMeasureDoc(doc)) break;
    trailingEmpty++;
    guard++;
  }
}

function insertSingleNoteIntoMeasureDoc(
  doc: Document,
  measureNumber: number,
  opts: SmartInsertOptions,
  hopDepth = 0
): boolean {
  if (hopDepth > 3) return false;
  let measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) {
    // Auto-append measures up to target if stepping directly past last measure
    let guard = 0;
    while (!measureEl && guard < 4) {
      guard++;
      if (!appendBlankMeasureDoc(doc)) break;
      measureEl = findMeasureEl(doc, measureNumber);
    }
    if (!measureEl) return false;
  }

  const timeInfo = getMeasureTimeInfoDoc(doc, measureNumber);
  const { divisions, barTicks } = timeInfo;
  const dots: EditorDots = opts.dots ?? (opts.dotted ? 1 : 0);
  const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  const staffNotes = directNotes.filter((n) => getNoteStaff(n) === opts.staff);
  const defaultVoice =
    opts.voiceLayer === 2
      ? opts.staff === 2
        ? '6'
        : '2'
      : staffNotes.length > 0
        ? getNoteVoice(staffNotes[0], opts.staff)
        : opts.staff === 2
          ? '5'
          : '1';

  let voice = defaultVoice;
  let explicitTargetEl: Element | null = null;
  if (
    typeof opts.atNoteIndex === 'number' &&
    opts.atNoteIndex >= 0 &&
    opts.atNoteIndex < directNotes.length
  ) {
    const cand = directNotes[opts.atNoteIndex];
    if (getNoteStaff(cand) === opts.staff && !opts.voiceLayer) {
      explicitTargetEl = cand;
      voice = getNoteVoice(cand, opts.staff);
    }
  }
  // If adding to a brand-new secondary voice layer (V2) on a staff, insert a <backup> anchor first
  if (
    opts.voiceLayer === 2 &&
    !staffNotes.some((n) => getNoteVoice(n, opts.staff) === voice)
  ) {
    const anchor = findStaffAppendAnchor(measureEl, opts.staff);
    const backupEl = doc.createElement('backup');
    backupEl.appendChild(createTextEl(doc, 'duration', String(barTicks)));
    if (anchor) measureEl.insertBefore(backupEl, anchor);
    else measureEl.appendChild(backupEl);
  }

  // 0-tick Grace Note (acciaccatura) insertion — splices into ANY measure without consuming bar capacity!
  if (opts.isGrace && !opts.isRest) {
    const upperStep = opts.step.toUpperCase();
    const beforeNoteIndex = explicitTargetEl ? directNotes.indexOf(explicitTargetEl) : directNotes.length;
    const smartPitch = resolveSmartNotePitchAlter(
      doc,
      measureNumber,
      upperStep,
      opts.octave,
      opts.staff,
      opts.alter,
      beforeNoteIndex
    );
    const graceEl = buildNoteElement(doc, divisions, {
      staff: opts.staff,
      voice,
      step: upperStep,
      octave: opts.octave,
      alter: (smartPitch.soundingAlter === 0 ? null : smartPitch.soundingAlter) as EditorAccidental,
      explicitAccidentalTag: smartPitch.accidentalTag,
      durationType: opts.durationType || 'eighth',
      dots: 0,
      isRest: false,
      isChord: false,
      isGrace: true,
    });
    const anchor = explicitTargetEl || findStaffAppendAnchor(measureEl, opts.staff);
    if (anchor) measureEl.insertBefore(graceEl, anchor);
    else measureEl.appendChild(graceEl);
    ensureTrailingBlankMeasuresDoc(doc, measureNumber, 2);
    return true;
  }

  const newTicks = computeTicks(divisions, opts.durationType, dots, !!opts.isTriplet);

  // TRUE NON-SEQUENTIAL REST REPLACEMENT (supports both pitched notes AND explicit rests!):
  // When the user explicitly targets an existing pitched note (`!opts.isRest && explicitTargetEl && !isRest`),
  // skip rest redirection so the splice-in logic below inserts strictly before that pitched note.
  const explicitTargetsPitched = !opts.isRest && explicitTargetEl !== null && !isRestNoteEl(explicitTargetEl);
  if (!explicitTargetsPitched) {
    interface VoiceTimelineSlot {
      el: Element;
      indexInDirect: number;
      isRest: boolean;
      startTicks: number;
      durTicks: number;
    }
    const voiceSlots: VoiceTimelineSlot[] = [];
    let scanTicks = 0;
    directNotes.forEach((n, idx) => {
      if (getNoteStaff(n) !== opts.staff || getNoteVoice(n, opts.staff) !== voice) return;
      const isChord = Array.from(n.children).some((c) => c.tagName === 'chord');
      const isGrace = n.getElementsByTagName('grace').length > 0;
      if (isChord || isGrace) return;
      const dur = parseInt(n.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
      voiceSlots.push({
        el: n,
        indexInDirect: idx,
        isRest: isRestNoteEl(n),
        startTicks: scanTicks,
        durTicks: Math.max(0, dur),
      });
      scanTicks += Math.max(0, dur);
    });

    let targetRestIdx = -1;
    if (explicitTargetEl && isRestNoteEl(explicitTargetEl)) {
      targetRestIdx = voiceSlots.findIndex((s) => s.el === explicitTargetEl);
    }
    if (
      targetRestIdx < 0 &&
      typeof opts.targetBeatOffset === 'number' &&
      Number.isFinite(opts.targetBeatOffset)
    ) {
      const targetTicks = Math.max(0, Math.round(opts.targetBeatOffset * divisions));
      targetRestIdx = voiceSlots.findIndex(
        (s) =>
          s.isRest &&
          ((targetTicks >= s.startTicks && targetTicks < s.startTicks + s.durTicks) ||
            (targetTicks === 0 && s.startTicks <= Math.round(divisions / 4)))
      );
    }

    if (targetRestIdx >= 0) {
      const consumed: VoiceTimelineSlot[] = [voiceSlots[targetRestIdx]];
      let j = targetRestIdx + 1;
      while (j < voiceSlots.length && voiceSlots[j].isRest) {
        consumed.push(voiceSlots[j]);
        j++;
      }
      const spanStart = consumed[0].startTicks;
      const spanTicks = consumed.reduce((acc, s) => acc + s.durTicks, 0);
      if (spanTicks > 0) {
        let insStart =
          typeof opts.targetBeatOffset === 'number' && Number.isFinite(opts.targetBeatOffset)
            ? Math.max(spanStart, Math.min(spanStart + spanTicks - 1, Math.round(opts.targetBeatOffset * divisions)))
            : spanStart;
        if (newTicks > spanStart + spanTicks - insStart && insStart > spanStart && newTicks <= spanTicks) {
          insStart = spanStart + spanTicks - newTicks;
        }
        const beforeGap = Math.max(0, insStart - spanStart);
        const availFromIns = Math.max(1, spanStart + spanTicks - insStart);
        const effNoteTicks = Math.min(newTicks, availFromIns);
        const afterGap = Math.max(0, availFromIns - effNoteTicks);
        const upperStep = opts.step.toUpperCase();
        const beforeNoteIndex = consumed[0].indexInDirect;
        const smartPitch = opts.isRest
          ? { soundingAlter: 0, accidentalTag: null }
          : resolveSmartNotePitchAlter(
              doc,
              measureNumber,
              upperStep,
              opts.octave,
              opts.staff,
              opts.alter,
              beforeNoteIndex
            );
        const anchorEl = consumed[0].el;

        if (beforeGap > 0) {
          const beforeRests = buildBeatAlignedRestElements(
            doc,
            divisions,
            spanStart,
            beforeGap,
            timeInfo.beats,
            timeInfo.beatType,
            barTicks,
            voice,
            opts.staff
          );
          for (const br of beforeRests) measureEl.insertBefore(br, anchorEl);
        }

        if (effNoteTicks === newTicks) {
          const newEl = buildNoteElement(doc, divisions, {
            staff: opts.staff,
            voice,
            step: upperStep,
            octave: opts.octave,
            alter: (smartPitch.soundingAlter === 0 ? null : smartPitch.soundingAlter) as EditorAccidental,
            explicitAccidentalTag: smartPitch.accidentalTag,
            durationType: opts.durationType,
            dots,
            isRest: opts.isRest,
            isChord: false,
            isTriplet: opts.isTriplet,
          });
          measureEl.insertBefore(newEl, anchorEl);
        } else {
          const segs = decomposeTicksToStandardDurations(divisions, effNoteTicks);
          segs.forEach((seg, idx) => {
            const ties: Array<'start' | 'stop'> = [];
            if (!opts.isRest) {
              if (idx > 0) ties.push('stop');
              if (idx < segs.length - 1) ties.push('start');
            }
            const segEl = buildNoteElement(doc, divisions, {
              staff: opts.staff,
              voice,
              step: upperStep,
              octave: opts.octave,
              alter: (smartPitch.soundingAlter === 0 ? null : smartPitch.soundingAlter) as EditorAccidental,
              explicitAccidentalTag: idx === 0 ? smartPitch.accidentalTag : null,
              durationType: seg.type,
              dots: seg.dots,
              durationTicksOverride: seg.ticks,
              isRest: opts.isRest,
              isChord: false,
              tieTypes: ties,
            });
            measureEl.insertBefore(segEl, anchorEl);
          });
        }

        if (afterGap > 0) {
          const afterRests = buildBeatAlignedRestElements(
            doc,
            divisions,
            insStart + effNoteTicks,
            afterGap,
            timeInfo.beats,
            timeInfo.beatType,
            barTicks,
            voice,
            opts.staff
          );
          for (const ar of afterRests) measureEl.insertBefore(ar, anchorEl);
        }

        for (const cr of consumed) {
          if (cr.el.parentNode === measureEl) measureEl.removeChild(cr.el);
        }
        normalizeVoiceRhythmInMeasureDoc(doc, measureEl, measureNumber, opts.staff, voice);
        ensureTrailingBlankMeasuresDoc(doc, measureNumber, 2);
        return true;
      }
    }
  }

  const capacity = getMeasureRemainingTicksDoc(doc, measureNumber, opts.staff, voice);

  // TRUE SPLICE-IN ("Hineinflicken") inside a full measure: if the user explicitly inserts a
  // shorter note before an existing pitched note and the adjacent note is strictly longer,
  // subdivide that neighbor column so the new note fits cleanly without overflowing the bar!
  if (explicitTargetsPitched && capacity.remainingTicks < newTicks && explicitTargetEl) {
    const targetIdxInDirect = directNotes.indexOf(explicitTargetEl);
    const targetGroup = getChordGroupElements(directNotes, targetIdxInDirect);
    const targetRootEl = targetGroup.elements[0] || explicitTargetEl;
    const sameVoiceNotes = directNotes.filter(
      (n) =>
        getNoteStaff(n) === opts.staff &&
        getNoteVoice(n, opts.staff) === voice &&
        !isChordNoteEl(n) &&
        n.getElementsByTagName('grace').length === 0
    );
    const targetPos = sameVoiceNotes.indexOf(targetRootEl);
    const prevEl = targetPos > 0 ? sameVoiceNotes[targetPos - 1] : null;
    const candidateEl =
      prevEl && !isRestNoteEl(prevEl)
        ? prevEl
        : !isRestNoteEl(targetRootEl)
          ? targetRootEl
          : null;
    if (candidateEl) {
      const candGroup = getChordGroupElements(directNotes, directNotes.indexOf(candidateEl));
      const candTicks =
        parseInt(candGroup.elements[0].getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
      if (candTicks > newTicks) {
        const upperStep = opts.step.toUpperCase();
        setColumnTicks(doc, candGroup.elements, divisions, candTicks - newTicks);
        const smartPitch = resolveSmartNotePitchAlter(
          doc,
          measureNumber,
          upperStep,
          opts.octave,
          opts.staff,
          opts.alter,
          targetGroup.rootIndex >= 0 ? targetGroup.rootIndex : targetIdxInDirect
        );
        const newEl = buildNoteElement(doc, divisions, {
          staff: opts.staff,
          voice,
          step: upperStep,
          octave: opts.octave,
          alter: (smartPitch.soundingAlter === 0 ? null : smartPitch.soundingAlter) as EditorAccidental,
          explicitAccidentalTag: smartPitch.accidentalTag,
          durationType: opts.durationType,
          dots,
          isRest: false,
          isChord: false,
          isTriplet: opts.isTriplet,
        });
        measureEl.insertBefore(newEl, targetRootEl);
        normalizeVoiceRhythmInMeasureDoc(doc, measureEl, measureNumber, opts.staff, voice);
        ensureTrailingBlankMeasuresDoc(doc, measureNumber, 2);
        return true;
      }
    }
  }

  // Measure full -> automatically overflow into measureNumber + 1 (auto-appending if last)
  if (capacity.usedTicks >= capacity.barTicks) {
    const nextNum = measureNumber + 1;
    if (!findMeasureEl(doc, nextNum)) {
      appendBlankMeasureDoc(doc);
    }
    return insertSingleNoteIntoMeasureDoc(
      doc,
      nextNum,
      {
        ...opts,
        atNoteIndex: undefined,
        chordTargetNoteIndex: undefined,
        placementKind: 'single',
      },
      hopDepth + 1
    );
  }

  // Partial capacity remaining (0 < remainingTicks < newTicks) -> split with tie across barline
  if (capacity.remainingTicks > 0 && capacity.remainingTicks < newTicks) {
    const firstPartTicks = capacity.remainingTicks;
    const overflowTicks = newTicks - firstPartTicks;
    const upperStep = opts.step.toUpperCase();

    const { staffVoiceNotes, lastPitchedIdx, trailingRests } = findVoiceTrailingRests(
      measureEl,
      opts.staff,
      voice
    );
    const beforeNoteIndex =
      lastPitchedIdx >= 0
        ? directNotes.indexOf(staffVoiceNotes[lastPitchedIdx]) + 1
        : 0;
    const smartPitch = opts.isRest
      ? { soundingAlter: 0, accidentalTag: null }
      : resolveSmartNotePitchAlter(
          doc,
          measureNumber,
          upperStep,
          opts.octave,
          opts.staff,
          opts.alter,
          beforeNoteIndex
        );

    const firstSegments = decomposeTicksToStandardDurations(divisions, firstPartTicks);
    const firstEls = firstSegments.map((seg, idx) => {
      const ties: Array<'start' | 'stop'> = [];
      if (!opts.isRest) {
        if (idx > 0) ties.push('stop');
        ties.push('start');
      }
      return buildNoteElement(doc, divisions, {
        staff: opts.staff,
        voice,
        step: upperStep,
        octave: opts.octave,
        alter: (smartPitch.soundingAlter === 0 ? null : smartPitch.soundingAlter) as EditorAccidental,
        explicitAccidentalTag: idx === 0 ? smartPitch.accidentalTag : null,
        durationType: seg.type,
        dots: seg.dots,
        durationTicksOverride: seg.ticks,
        isRest: opts.isRest,
        isChord: false,
        tieTypes: ties,
      });
    });

    // Place Part 1 at the end of used content on `(staff, voice)` and remove consumed trailing rests
    const insertAnchor =
      lastPitchedIdx >= 0
        ? staffVoiceNotes[lastPitchedIdx].nextSibling
        : trailingRests[0] || findStaffAppendAnchor(measureEl, opts.staff);
    for (const el of firstEls) {
      if (insertAnchor) measureEl.insertBefore(el, insertAnchor);
      else measureEl.appendChild(el);
    }
    for (const r of trailingRests) {
      if (r.parentNode === measureEl) measureEl.removeChild(r);
    }
    rebalanceTrailingRestsForVoice(doc, measureEl, opts.staff, voice, divisions, barTicks);

    // Ensure next measure exists and insert tied continuation at start of measureNumber + 1
    const nextNum = measureNumber + 1;
    let nextMeasureEl = findMeasureEl(doc, nextNum);
    if (!nextMeasureEl) {
      nextMeasureEl = appendBlankMeasureDoc(doc);
    }
    if (nextMeasureEl) {
      const nextInfo = getMeasureTimeInfoDoc(doc, nextNum);
      const nextVoice = detectPrimaryVoiceForStaffDoc(doc, opts.staff);
      const contTicks = Math.min(overflowTicks, nextInfo.barTicks);
      const contSegments = decomposeTicksToStandardDurations(nextInfo.divisions, contTicks);
      const contEls = contSegments.map((seg, idx) => {
        const ties: Array<'start' | 'stop'> = [];
        if (!opts.isRest) {
          ties.push('stop');
          if (idx < contSegments.length - 1) ties.push('start');
        }
        return buildNoteElement(doc, nextInfo.divisions, {
          staff: opts.staff,
          voice: nextVoice,
          step: upperStep,
          octave: opts.octave,
          alter: (smartPitch.soundingAlter === 0 ? null : smartPitch.soundingAlter) as EditorAccidental,
          explicitAccidentalTag: null,
          durationType: seg.type,
          dots: seg.dots,
          durationTicksOverride: seg.ticks,
          isRest: opts.isRest,
          isChord: false,
          tieTypes: ties,
        });
      });

      const nextStaffNotes = Array.from(nextMeasureEl.children).filter(
        (c) => c.tagName === 'note' && getNoteStaff(c) === opts.staff
      );
      const nextInsertAnchor = nextStaffNotes[0] || findStaffAppendAnchor(nextMeasureEl, opts.staff);
      for (const cel of contEls) {
        if (nextInsertAnchor) nextMeasureEl.insertBefore(cel, nextInsertAnchor);
        else nextMeasureEl.appendChild(cel);
      }
      normalizeVoiceRhythmInMeasureDoc(
        doc,
        nextMeasureEl,
        nextNum,
        opts.staff,
        nextVoice
      );
      ensureTrailingBlankMeasuresDoc(doc, nextNum, 2);
    }

    normalizeVoiceRhythmInMeasureDoc(doc, measureEl, measureNumber, opts.staff, voice);
    return true;
  }

  // Fits cleanly inside `measureNumber` (remainingTicks >= newTicks)
  const upperStep = opts.step.toUpperCase();
  const { staffVoiceNotes, lastPitchedIdx, trailingRests } = findVoiceTrailingRests(
    measureEl,
    opts.staff,
    voice
  );

  // Determine exact DOM insertion target & beforeNoteIndex for smart accidental resolution
  let insertBeforeEl: ChildNode | null = null;
  let replaceRestEl: Element | null = null;
  let beforeNoteIndex = directNotes.length;

  if (explicitTargetEl) {
    if (isRestNoteEl(explicitTargetEl)) {
      beforeNoteIndex = directNotes.indexOf(explicitTargetEl);
      if (opts.isRest) {
        replaceRestEl = explicitTargetEl;
      } else {
        insertBeforeEl = explicitTargetEl;
      }
    } else {
      // Never split a chord group: snap insertion point to the root of the chord group
      const group = getChordGroupElements(directNotes, directNotes.indexOf(explicitTargetEl));
      const rootEl = group.elements[0] || explicitTargetEl;
      insertBeforeEl = rootEl;
      beforeNoteIndex = group.rootIndex >= 0 ? group.rootIndex : directNotes.indexOf(rootEl);
    }
  } else {
    if (opts.isRest) {
      replaceRestEl =
        trailingRests[0] ||
        staffVoiceNotes.find((n) => isRestNoteEl(n)) ||
        null;
      beforeNoteIndex = replaceRestEl ? directNotes.indexOf(replaceRestEl) : directNotes.length;
    } else if (trailingRests.length > 0) {
      insertBeforeEl = trailingRests[0];
      beforeNoteIndex = directNotes.indexOf(trailingRests[0]);
    } else if (lastPitchedIdx >= 0) {
      insertBeforeEl = staffVoiceNotes[lastPitchedIdx].nextSibling;
      beforeNoteIndex = directNotes.indexOf(staffVoiceNotes[lastPitchedIdx]) + 1;
    } else {
      insertBeforeEl = findStaffAppendAnchor(measureEl, opts.staff);
      beforeNoteIndex = directNotes.length;
    }
  }

  const smartPitch = opts.isRest
    ? { soundingAlter: 0, accidentalTag: null }
    : resolveSmartNotePitchAlter(
        doc,
        measureNumber,
        upperStep,
        opts.octave,
        opts.staff,
        opts.alter,
        beforeNoteIndex
      );

  const newEl = buildNoteElement(doc, divisions, {
    staff: opts.staff,
    voice,
    step: upperStep,
    octave: opts.octave,
    alter: (smartPitch.soundingAlter === 0 ? null : smartPitch.soundingAlter) as EditorAccidental,
    explicitAccidentalTag: smartPitch.accidentalTag,
    durationType: opts.durationType,
    dots,
    isRest: opts.isRest,
    isChord: false,
    isTriplet: opts.isTriplet,
  });

  // Rhythmic horizontal offset support (e.g., bass note on beat 1, treble note entered at beat 2/3):
  // insert leading rest(s) so the note lands at the requested beat offset rather than stacking on beat 1.
  const canPadLeadingRests =
    !opts.isRest &&
    typeof opts.targetBeatOffset === 'number' &&
    Number.isFinite(opts.targetBeatOffset) &&
    opts.targetBeatOffset > 0 &&
    (!explicitTargetEl || isRestNoteEl(explicitTargetEl));

  const targetOffsetTicks = canPadLeadingRests
    ? Math.round((opts.targetBeatOffset as number) * divisions)
    : 0;
  const leadingRestTicks =
    canPadLeadingRests &&
    targetOffsetTicks > capacity.usedTicks &&
    targetOffsetTicks + newTicks <= barTicks
      ? targetOffsetTicks - capacity.usedTicks
      : 0;

  if (leadingRestTicks > 0) {
    const leadAnchor =
      lastPitchedIdx >= 0
        ? staffVoiceNotes[lastPitchedIdx].nextSibling
        : trailingRests[0] || findStaffAppendAnchor(measureEl, opts.staff);
    const leadingRests = buildRemainderRestElements(
      doc,
      divisions,
      leadingRestTicks,
      voice,
      opts.staff
    );
    for (const lr of leadingRests) {
      if (leadAnchor) measureEl.insertBefore(lr, leadAnchor);
      else measureEl.appendChild(lr);
    }
    if (leadAnchor) measureEl.insertBefore(newEl, leadAnchor);
    else measureEl.appendChild(newEl);
    for (const tr of trailingRests) {
      if (tr.parentNode === measureEl) measureEl.removeChild(tr);
    }
    rebalanceTrailingRestsForVoice(doc, measureEl, opts.staff, voice, divisions, barTicks);
  } else if (opts.isRest && replaceRestEl) {
    replaceOrConsumeRest(doc, measureEl, replaceRestEl, newEl, divisions, newTicks, voice, opts.staff);
  } else {
    if (insertBeforeEl) measureEl.insertBefore(newEl, insertBeforeEl);
    else measureEl.appendChild(newEl);
    // If we inserted right before an interior rest (non-trailing), shrink/consume that rest cleanly
    if (
      !opts.isRest &&
      explicitTargetEl &&
      isRestNoteEl(explicitTargetEl) &&
      !trailingRests.includes(explicitTargetEl)
    ) {
      const oldTicks =
        parseInt(explicitTargetEl.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
      if (oldTicks > newTicks) {
        const remRests = buildRemainderRestElements(
          doc,
          divisions,
          oldTicks - newTicks,
          voice,
          opts.staff
        );
        for (const rr of remRests) {
          measureEl.insertBefore(rr, explicitTargetEl);
        }
      }
      if (explicitTargetEl.parentNode === measureEl) {
        measureEl.removeChild(explicitTargetEl);
      }
    }
    if (!opts.isRest) {
      rebalanceTrailingRestsForVoice(doc, measureEl, opts.staff, voice, divisions, barTicks);
    }
  }

  normalizeVoiceRhythmInMeasureDoc(doc, measureEl, measureNumber, opts.staff, voice);
  ensureTrailingBlankMeasuresDoc(doc, measureNumber, 2);
  return true;
}

/**
 * Smart MusicXML note/rest/chord insertion:
 * - Chord insertion (`chordTargetNoteIndex` or `placementKind === 'chord'`): inserts a `<chord/>`
 *   note matching the chord root's duration/voice/staff/type/dots/tuplet right after the full chord
 *   group, resolving key/bar accidentals cleanly and skipping duplicate identical pitch+alter tones.
 * - Single-note insertion: resolves key/measure accidentals (never emitting redundant `♮`),
 *   enforces measure capacity (`barTicks`) with automatic tie-splits or overflow into `measureNumber + 1`,
 *   preserves grand-staff `<backup>` alignment, and auto-grows the last measure at >= 50% fill.
 */
export function insertNoteSmart(
  xml: string,
  measureNumber: number,
  opts: SmartInsertOptions
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;

  const divisions = getDivisionsForMeasure(doc, measureNumber);
  const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  const wantChord =
    !opts.isRest &&
    (opts.placementKind === 'chord' || typeof opts.chordTargetNoteIndex === 'number');

  // 1) Chord insertion onto an existing pitched note / chord group
  if (wantChord) {
    const targetIdx =
      typeof opts.chordTargetNoteIndex === 'number'
        ? opts.chordTargetNoteIndex
        : typeof opts.atNoteIndex === 'number'
          ? opts.atNoteIndex
          : -1;
    const rawTarget = targetIdx >= 0 ? directNotes[targetIdx] : undefined;
    if (rawTarget && !isRestNoteEl(rawTarget)) {
      const group = getChordGroupElements(directNotes, targetIdx);
      const rootEl = group.elements[0] || rawTarget;
      const lastEl = group.elements[group.elements.length - 1] || rawTarget;
      const rootStaff = getNoteStaff(rootEl);
      const rootVoice = getNoteVoice(rootEl, rootStaff);
      const upperStep = opts.step.toUpperCase();

      const smartPitch = resolveSmartNotePitchAlter(
        doc,
        measureNumber,
        upperStep,
        opts.octave,
        rootStaff,
        opts.alter,
        group.rootIndex >= 0 ? group.rootIndex : targetIdx
      );

      // Prevent duplicate identical step + soundingAlter + octave in the same chord
      const newKey = `${upperStep}:${smartPitch.soundingAlter}:${opts.octave}`;
      for (const member of group.elements) {
        if (getNotePitchKey(member) === newKey) {
          return xml;
        }
      }

      const rootDurText = rootEl.getElementsByTagName('duration')[0]?.textContent;
      const rootTypeRaw = (rootEl.getElementsByTagName('type')[0]?.textContent ||
        opts.durationType) as EditorDuration;
      const rootDots = Math.min(2, rootEl.getElementsByTagName('dot').length) as EditorDots;
      const rootHasTuplet = rootEl.getElementsByTagName('time-modification').length > 0;

      const chordEl = buildNoteElement(doc, divisions, {
        staff: rootStaff,
        voice: rootVoice,
        step: upperStep,
        octave: opts.octave,
        alter: (smartPitch.soundingAlter === 0 ? null : smartPitch.soundingAlter) as EditorAccidental,
        explicitAccidentalTag: smartPitch.accidentalTag,
        durationType: rootTypeRaw,
        dots: rootDots,
        isRest: false,
        isChord: true,
        isTriplet: rootHasTuplet,
      });

      // Preserve exact duration & time-modification of root
      if (rootDurText) {
        const dEl = chordEl.getElementsByTagName('duration')[0];
        if (dEl) dEl.textContent = rootDurText;
      }
      const rootTm = rootEl.getElementsByTagName('time-modification')[0];
      if (rootTm) {
        const curTm = chordEl.getElementsByTagName('time-modification')[0];
        if (curTm) chordEl.removeChild(curTm);
        const anchor =
          chordEl.getElementsByTagName('staff')[0] ||
          chordEl.getElementsByTagName('notations')[0] ||
          null;
        chordEl.insertBefore(rootTm.cloneNode(true), anchor);
      }

      measureEl.insertBefore(chordEl, lastEl.nextSibling);
      return serializeXmlDoc(doc);
    }
  }

  // 2) Single-note / rest insertion with measure capacity quantization, tie-split & auto-grow
  const ok = insertSingleNoteIntoMeasureDoc(doc, measureNumber, opts);
  return ok ? serializeXmlDoc(doc) : xml;
}

export function insertNoteInMeasure(
  xml: string,
  measureNumber: number,
  opts: EditorInsertOptions
): string {
  if (opts.isChord && typeof opts.atNoteIndex === 'number' && !opts.isRest) {
    return insertNoteSmart(xml, measureNumber, {
      staff: opts.staff,
      step: opts.step,
      octave: opts.octave,
      alter: opts.alter,
      durationType: opts.durationType,
      dotted: opts.dotted,
      dots: opts.dots,
      isRest: false,
      isTriplet: opts.isTriplet,
      chordTargetNoteIndex: opts.atNoteIndex,
      placementKind: 'chord',
    });
  }

  // Preserve legacy semantics where non-chord `atNoteIndex` on a pitched note inserted after it
  if (typeof opts.atNoteIndex === 'number') {
    const doc = parseXmlDoc(xml);
    if (!doc) return xml;
    const measureEl = findMeasureEl(doc, measureNumber);
    if (!measureEl) return xml;
    const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
    const target = directNotes[opts.atNoteIndex];
    if (target && !isRestNoteEl(target)) {
      const group = getChordGroupElements(directNotes, opts.atNoteIndex);
      const afterIdx = group.lastIndex + 1;
      return insertNoteSmart(xml, measureNumber, {
        staff: opts.staff,
        step: opts.step,
        octave: opts.octave,
        alter: opts.alter,
        durationType: opts.durationType,
        dotted: opts.dotted,
        dots: opts.dots,
        isRest: opts.isRest,
        isTriplet: opts.isTriplet,
        atNoteIndex: afterIdx < directNotes.length ? afterIdx : undefined,
        placementKind: 'single',
      });
    }
  }

  return insertNoteSmart(xml, measureNumber, {
    staff: opts.staff,
    step: opts.step,
    octave: opts.octave,
    alter: opts.alter,
    durationType: opts.durationType,
    dotted: opts.dotted,
    dots: opts.dots,
    isRest: opts.isRest,
    isTriplet: opts.isTriplet,
    atNoteIndex: opts.atNoteIndex,
    placementKind: 'single',
  });
}

export function modifyNoteInMeasure(
  xml: string,
  measureNumber: number,
  noteIndex: number,
  patch: EditorModifyPatch
): string {
  return batchModifyNotes(xml, [{ measureNumber, noteIndex }], patch);
}

/** Toggles a tie (`Haltebogen`) between the selected note and the next note in the same staff/voice. */
export function toggleNoteTie(xml: string, measureNumber: number, noteIndex: number): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;
  const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  const note = directNotes[noteIndex];
  if (!note || note.getElementsByTagName('rest').length > 0) return xml;

  const ensureNotations = (el: Element): Element => {
    let n = Array.from(el.children).find((c) => c.tagName === 'notations');
    if (!n) {
      n = doc.createElement('notations');
      el.appendChild(n);
    }
    return n;
  };

  const existingStart = Array.from(note.children).find(
    (c) => c.tagName === 'tie' && c.getAttribute('type') === 'start'
  );
  const staff = note.getElementsByTagName('staff')[0]?.textContent || '1';

  // Find next pitched note in same staff (current or next measure)
  let nextNote: Element | null = directNotes
    .slice(noteIndex + 1)
    .find(
      (n) =>
        n.getElementsByTagName('rest').length === 0 &&
        (n.getElementsByTagName('staff')[0]?.textContent || '1') === staff
    ) || null;
  if (!nextNote) {
    const nextMeasure = findMeasureEl(doc, measureNumber + 1);
    if (nextMeasure) {
      nextNote =
        Array.from(nextMeasure.children).find(
          (c) =>
            c.tagName === 'note' &&
            c.getElementsByTagName('rest').length === 0 &&
            (c.getElementsByTagName('staff')[0]?.textContent || '1') === staff
        ) || null;
    }
  }

  if (existingStart) {
    note.removeChild(existingStart);
    const notEl = ensureNotations(note);
    for (const td of Array.from(notEl.getElementsByTagName('tied'))) {
      if (td.getAttribute('type') === 'start') notEl.removeChild(td);
    }
    if (nextNote) {
      for (const t of Array.from(nextNote.children)) {
        if (t.tagName === 'tie' && t.getAttribute('type') === 'stop') nextNote.removeChild(t);
      }
      const nextNot = ensureNotations(nextNote);
      for (const td of Array.from(nextNot.getElementsByTagName('tied'))) {
        if (td.getAttribute('type') === 'stop') nextNot.removeChild(td);
      }
    }
  } else {
    const tie = doc.createElement('tie');
    tie.setAttribute('type', 'start');
    note.insertBefore(tie, note.getElementsByTagName('voice')[0] || null);
    const notEl = ensureNotations(note);
    const tied = doc.createElement('tied');
    tied.setAttribute('type', 'start');
    notEl.appendChild(tied);

    if (nextNote) {
      const stopTie = doc.createElement('tie');
      stopTie.setAttribute('type', 'stop');
      nextNote.insertBefore(stopTie, nextNote.getElementsByTagName('voice')[0] || null);
      const nextNot = ensureNotations(nextNote);
      const stopTied = doc.createElement('tied');
      stopTied.setAttribute('type', 'stop');
      nextNot.appendChild(stopTied);
    }
  }

  return serializeXmlDoc(doc);
}

/** Toggles a slur (`Bindebogen`) start/stop spanning from the selected note to the next note. */
export function toggleNoteSlur(xml: string, measureNumber: number, noteIndex: number): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;
  const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  const note = directNotes[noteIndex];
  if (!note) return xml;

  const ensureNotations = (el: Element): Element => {
    let n = Array.from(el.children).find((c) => c.tagName === 'notations');
    if (!n) {
      n = doc.createElement('notations');
      el.appendChild(n);
    }
    return n;
  };
  const notEl = ensureNotations(note);
  const existing = Array.from(notEl.getElementsByTagName('slur')).find(
    (s) => s.getAttribute('type') === 'start'
  );
  const staff = note.getElementsByTagName('staff')[0]?.textContent || '1';
  const nextNote =
    directNotes
      .slice(noteIndex + 1)
      .find((n) => (n.getElementsByTagName('staff')[0]?.textContent || '1') === staff) || null;

  if (existing) {
    notEl.removeChild(existing);
    if (nextNote) {
      const nn = ensureNotations(nextNote);
      for (const s of Array.from(nn.getElementsByTagName('slur'))) {
        if (s.getAttribute('type') === 'stop') nn.removeChild(s);
      }
    }
  } else {
    const startSlur = doc.createElement('slur');
    startSlur.setAttribute('type', 'start');
    startSlur.setAttribute('number', staff);
    notEl.appendChild(startSlur);
    if (nextNote) {
      const nn = ensureNotations(nextNote);
      const stopSlur = doc.createElement('slur');
      stopSlur.setAttribute('type', 'stop');
      stopSlur.setAttribute('number', staff);
      nn.appendChild(stopSlur);
    }
  }
  return serializeXmlDoc(doc);
}

/** Toggles an articulation (`staccato` | `accent` | `tenuto` | `fermata`) on the selected note. */
export function toggleNoteArticulation(
  xml: string,
  measureNumber: number,
  noteIndex: number,
  art: 'staccato' | 'accent' | 'tenuto' | 'fermata'
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;
  const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  const note = directNotes[noteIndex];
  if (!note) return xml;

  let notEl = Array.from(note.children).find((c) => c.tagName === 'notations');
  if (!notEl) {
    notEl = doc.createElement('notations');
    note.appendChild(notEl);
  }
  if (art === 'fermata') {
    const existing = Array.from(notEl.children).find((c) => c.tagName === 'fermata');
    if (existing) notEl.removeChild(existing);
    else notEl.appendChild(doc.createElement('fermata'));
    return serializeXmlDoc(doc);
  }

  let artGroup = Array.from(notEl.children).find((c) => c.tagName === 'articulations');
  if (!artGroup) {
    artGroup = doc.createElement('articulations');
    notEl.appendChild(artGroup);
  }
  const existing = Array.from(artGroup.children).find((c) => c.tagName === art);
  if (existing) artGroup.removeChild(existing);
  else artGroup.appendChild(doc.createElement(art));
  return serializeXmlDoc(doc);
}

/** Inserts dynamics (`pp..ff`, `sfz`), hairpins, tempo marks, Segno/Coda, or navigation words (`D.C.`, `Fine`). */
export function insertMeasureDirection(
  xml: string,
  measureNumber: number,
  spec:
    | { kind: 'dynamic'; value: string }
    | { kind: 'wedge'; value: 'crescendo' | 'diminuendo' | 'stop' }
    | { kind: 'words'; value: string; placement?: 'above' | 'below' }
    | { kind: 'metronome'; bpm: number }
    | { kind: 'marker'; value: 'segno' | 'coda' }
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;

  const dir = doc.createElement('direction');
  const placement =
    spec.kind === 'dynamic' || spec.kind === 'wedge'
      ? 'below'
      : spec.kind === 'words'
        ? spec.placement || 'above'
        : 'above';
  dir.setAttribute('placement', placement);
  const dt = doc.createElement('direction-type');

  if (spec.kind === 'dynamic') {
    const dyn = doc.createElement('dynamics');
    dyn.appendChild(doc.createElement(spec.value));
    dt.appendChild(dyn);
  } else if (spec.kind === 'wedge') {
    const w = doc.createElement('wedge');
    w.setAttribute('type', spec.value);
    dt.appendChild(w);
  } else if (spec.kind === 'metronome') {
    const m = doc.createElement('metronome');
    m.appendChild(createTextEl(doc, 'beat-unit', 'quarter'));
    m.appendChild(createTextEl(doc, 'per-minute', String(Math.round(spec.bpm))));
    dt.appendChild(m);
  } else if (spec.kind === 'marker') {
    dt.appendChild(doc.createElement(spec.value));
  } else {
    dt.appendChild(createTextEl(doc, 'words', spec.value));
  }

  dir.appendChild(dt);
  const firstNote = Array.from(measureEl.children).find((c) => c.tagName === 'note');
  if (firstNote) measureEl.insertBefore(dir, firstNote);
  else measureEl.appendChild(dir);
  return serializeXmlDoc(doc);
}

/** Updates or inserts `<time>` (Taktart) on a target measure. */
export function setMeasureTimeSignature(
  xml: string,
  measureNumber: number,
  beats: number,
  beatType: number
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;

  const attrs = ensureAttributesEl(doc, measureEl);
  let timeEl = Array.from(attrs.children).find((c) => c.tagName === 'time');
  if (!timeEl) {
    timeEl = doc.createElement('time');
    attrs.appendChild(timeEl);
  }
  while (timeEl.firstChild) timeEl.removeChild(timeEl.firstChild);
  timeEl.appendChild(createTextEl(doc, 'beats', String(beats)));
  timeEl.appendChild(createTextEl(doc, 'beat-type', String(beatType)));
  return serializeXmlDoc(doc);
}

/** Updates or inserts `<key><fifths>` (Tonart) on a target measure. */
export function setMeasureKeySignature(
  xml: string,
  measureNumber: number,
  fifths: number
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;

  const attrs = ensureAttributesEl(doc, measureEl);
  let keyEl = Array.from(attrs.children).find((c) => c.tagName === 'key');
  if (!keyEl) {
    keyEl = doc.createElement('key');
    attrs.appendChild(keyEl);
  }
  while (keyEl.firstChild) keyEl.removeChild(keyEl.firstChild);
  keyEl.appendChild(createTextEl(doc, 'fifths', String(Math.max(-7, Math.min(7, fifths)))));
  return serializeXmlDoc(doc);
}

/** Sets or inserts `<clef number="...">` (Schlüssel) on a target measure & staff. */
export function setMeasureClef(
  xml: string,
  measureNumber: number,
  staff: number,
  sign: 'G' | 'F' | 'C',
  line: number
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;

  const attrs = ensureAttributesEl(doc, measureEl);
  let clefEl = Array.from(attrs.children).find(
    (c) => c.tagName === 'clef' && (c.getAttribute('number') || '1') === String(staff)
  );
  if (!clefEl) {
    clefEl = doc.createElement('clef');
    clefEl.setAttribute('number', String(staff));
    attrs.appendChild(clefEl);
  }
  while (clefEl.firstChild) clefEl.removeChild(clefEl.firstChild);
  clefEl.appendChild(createTextEl(doc, 'sign', sign));
  clefEl.appendChild(createTextEl(doc, 'line', String(line)));
  return serializeXmlDoc(doc);
}

/** Sets repeat barlines, double/final barlines, or 1./2. Volta brackets on a target measure. */
export function setMeasureBarlineRepeat(
  xml: string,
  measureNumber: number,
  kind: 'forward' | 'backward' | 'double' | 'final' | 'volta1' | 'volta2' | 'clear'
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;

  const loc = kind === 'forward' ? 'left' : 'right';
  const existing = Array.from(measureEl.children).filter(
    (c) => c.tagName === 'barline' && (c.getAttribute('location') || 'right') === loc
  );
  if (kind === 'clear') {
    for (const b of Array.from(measureEl.children).filter((c) => c.tagName === 'barline')) {
      measureEl.removeChild(b);
    }
    return serializeXmlDoc(doc);
  }
  for (const b of existing) measureEl.removeChild(b);

  const bar = doc.createElement('barline');
  bar.setAttribute('location', loc);
  if (kind === 'double') {
    bar.appendChild(createTextEl(doc, 'bar-style', 'light-light'));
  } else if (kind === 'final') {
    bar.appendChild(createTextEl(doc, 'bar-style', 'light-heavy'));
  } else if (kind === 'forward' || kind === 'backward') {
    bar.appendChild(
      createTextEl(doc, 'bar-style', kind === 'forward' ? 'heavy-light' : 'light-heavy')
    );
    const rep = doc.createElement('repeat');
    rep.setAttribute('direction', kind);
    bar.appendChild(rep);
  } else if (kind === 'volta1' || kind === 'volta2') {
    const end = doc.createElement('ending');
    end.setAttribute('number', kind === 'volta1' ? '1' : '2');
    end.setAttribute('type', 'start');
    bar.appendChild(end);
  }

  if (loc === 'left') {
    measureEl.insertBefore(bar, measureEl.firstChild);
  } else {
    measureEl.appendChild(bar);
  }
  return serializeXmlDoc(doc);
}

/** Inserts a blank full-rest measure after `measureNumber` and renumbers subsequent measures. */
export function insertBlankMeasureAfter(xml: string, measureNumber: number): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const parts = Array.from(doc.getElementsByTagName('part'));
  if (!parts.length) return xml;

  for (const part of parts) {
    const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');
    const ref =
      measures.find((m, idx) => getMeasureNumberAttr(m, idx) === measureNumber) ||
      measures[measureNumber - 1] ||
      measures[measures.length - 1] ||
      null;
    const refNum = ref ? getMeasureNumberAttr(ref, measures.indexOf(ref)) : measureNumber;
    const info = getMeasureTimeInfoDoc(doc, Math.max(1, refNum), part);

    const newM = doc.createElement('measure');
    newM.setAttribute('number', String(refNum + 1));

    for (let s = 1; s <= info.stavesCount; s++) {
      if (s > 1) {
        const backup = doc.createElement('backup');
        backup.appendChild(createTextEl(doc, 'duration', String(info.barTicks)));
        newM.appendChild(backup);
      }
      const voice = detectPrimaryVoiceForStaffDoc(doc, s, part);
      const restNote = doc.createElement('note');
      const r = doc.createElement('rest');
      r.setAttribute('measure', 'yes');
      restNote.appendChild(r);
      restNote.appendChild(createTextEl(doc, 'duration', String(info.barTicks)));
      restNote.appendChild(createTextEl(doc, 'voice', voice));
      restNote.appendChild(createTextEl(doc, 'staff', String(s)));
      newM.appendChild(restNote);
    }

    if (ref && ref.nextSibling) part.insertBefore(newM, ref.nextSibling);
    else part.appendChild(newM);

    const all = Array.from(part.children).filter((c) => c.tagName === 'measure');
    all.forEach((m, i) => m.setAttribute('number', String(i + 1)));
  }

  return serializeXmlDoc(doc);
}

/** Deletes a measure (when > 1 measure exists) and renumbers subsequent measures cleanly. */
export function deleteMeasureFromScore(xml: string, measureNumber: number): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const part = doc.getElementsByTagName('part')[0];
  if (!part) return xml;
  const allBefore = Array.from(part.children).filter((c) => c.tagName === 'measure');
  if (allBefore.length <= 1) return xml;
  const target = findMeasureEl(doc, measureNumber);
  if (!target) return xml;
  part.removeChild(target);
  const allAfter = Array.from(part.children).filter((c) => c.tagName === 'measure');
  allAfter.forEach((m, i) => m.setAttribute('number', String(i + 1)));
  return serializeXmlDoc(doc);
}

export function deleteNoteFromMeasure(
  xml: string,
  measureNumber: number,
  noteIndex: number
): string {
  return batchDeleteNotes(xml, [{ measureNumber, noteIndex }]);
}

function applyModifyPatchToNoteEl(
  doc: Document,
  note: Element,
  divisions: number,
  patch: EditorModifyPatch,
  applyPitch: boolean,
  applyDuration: boolean,
  measureNumber?: number,
  noteIndex?: number
): void {
  const pitchEl = note.getElementsByTagName('pitch')[0];

  if (applyPitch && pitchEl && (patch.stepDelta || patch.step || patch.octave || patch.alter !== undefined)) {
    const stepEl = pitchEl.getElementsByTagName('step')[0];
    const octEl = pitchEl.getElementsByTagName('octave')[0];
    let step = patch.step || stepEl?.textContent || 'C';
    let octave = patch.octave ?? parseInt(octEl?.textContent || '4', 10);
    if (patch.stepDelta) {
      const next = stepDiatonicPitch(step, octave, patch.stepDelta);
      step = next.step;
      octave = next.octave;
    }
    const upperStep = step.toUpperCase();
    if (stepEl) stepEl.textContent = upperStep;
    if (octEl) octEl.textContent = String(octave);

    if (patch.alter !== undefined) {
      const staff = getNoteStaff(note);
      const smartPitch =
        typeof measureNumber === 'number'
          ? resolveSmartNotePitchAlter(
              doc,
              measureNumber,
              upperStep,
              octave,
              staff,
              patch.alter,
              noteIndex
            )
          : {
              soundingAlter: patch.alter ?? 0,
              accidentalTag: alterToAccidentalTag(patch.alter),
            };

      const existingAlter = pitchEl.getElementsByTagName('alter')[0];
      if (smartPitch.soundingAlter === 0) {
        if (existingAlter) pitchEl.removeChild(existingAlter);
      } else if (existingAlter) {
        existingAlter.textContent = String(smartPitch.soundingAlter);
      } else {
        pitchEl.insertBefore(
          createTextEl(doc, 'alter', String(smartPitch.soundingAlter)),
          octEl || null
        );
      }

      const existingAcc = note.getElementsByTagName('accidental')[0];
      if (smartPitch.accidentalTag) {
        if (existingAcc) existingAcc.textContent = smartPitch.accidentalTag;
        else {
          note.insertBefore(
            createTextEl(doc, 'accidental', smartPitch.accidentalTag),
            note.getElementsByTagName('time-modification')[0] ||
              note.getElementsByTagName('staff')[0] ||
              null
          );
        }
      } else if (existingAcc) {
        note.removeChild(existingAcc);
      }
    }
  }

  if (
    applyDuration &&
    (patch.durationType !== undefined || patch.dotted !== undefined || patch.dots !== undefined)
  ) {
    const curType =
      patch.durationType ||
      ((note.getElementsByTagName('type')[0]?.textContent || 'quarter') as EditorDuration);
    const curDots = Math.min(2, note.getElementsByTagName('dot').length) as EditorDots;
    const nextDots: EditorDots =
      patch.dots !== undefined
        ? patch.dots
        : patch.dotted !== undefined
          ? patch.dotted
            ? 1
            : 0
          : curDots;
    const hasTuplet = note.getElementsByTagName('time-modification').length > 0;
    const newTicks = computeTicks(divisions, curType, nextDots, hasTuplet);

    const durEl = note.getElementsByTagName('duration')[0];
    if (durEl) durEl.textContent = String(newTicks);
    const typeEl = note.getElementsByTagName('type')[0];
    if (typeEl) typeEl.textContent = curType;
    else {
      note.insertBefore(
        createTextEl(doc, 'type', curType),
        note.getElementsByTagName('staff')[0] || null
      );
    }

    for (const d of Array.from(note.getElementsByTagName('dot'))) {
      note.removeChild(d);
    }
    const dotAnchor =
      note.getElementsByTagName('type')[0]?.nextSibling ||
      note.getElementsByTagName('staff')[0] ||
      null;
    for (let i = 0; i < nextDots; i++) {
      note.insertBefore(doc.createElement('dot'), dotAnchor);
    }
  }
}

/**
 * Modifies multiple notes (pitch shift, smart accidental, duration/dots) across any measures in one
 * atomic undoable step. When changing duration on any member of a chord, updates all notes in
 * that chord group consistently so the MusicXML stays valid.
 */
export function batchModifyNotes(
  xml: string,
  targets: NoteTarget[],
  patch: EditorModifyPatch
): string {
  if (!targets.length) return xml;
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;

  const byMeasure = new Map<number, Set<number>>();
  for (const tgt of targets) {
    let set = byMeasure.get(tgt.measureNumber);
    if (!set) {
      set = new Set<number>();
      byMeasure.set(tgt.measureNumber, set);
    }
    set.add(tgt.noteIndex);
  }

  const wantsDuration =
    patch.durationType !== undefined || patch.dotted !== undefined || patch.dots !== undefined;

  for (const [measureNumber, indexSet] of byMeasure.entries()) {
    const measureEl = findMeasureEl(doc, measureNumber);
    if (!measureEl) continue;
    const divisions = getDivisionsForMeasure(doc, measureNumber);
    const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
    const sortedIndices = Array.from(indexSet).sort((a, b) => a - b);

    const durationSyncedElements = new Set<Element>();
    for (const idx of sortedIndices) {
      const note = directNotes[idx];
      if (!note) continue;
      applyModifyPatchToNoteEl(doc, note, divisions, patch, true, false, measureNumber, idx);
      if (wantsDuration) {
        const group = getChordGroupElements(directNotes, idx);
        for (const member of group.elements) {
          durationSyncedElements.add(member);
        }
      }
    }
    if (wantsDuration) {
      const affectedVoices = new Set<string>();
      for (const el of durationSyncedElements) {
        applyModifyPatchToNoteEl(doc, el, divisions, patch, false, true, measureNumber);
        const st = getNoteStaff(el);
        affectedVoices.add(`${st}:${getNoteVoice(el, st)}`);
      }
      for (const sv of affectedVoices) {
        const [stStr, v] = sv.split(':');
        normalizeVoiceRhythmInMeasureDoc(doc, measureEl, measureNumber, parseInt(stStr, 10) || 1, v);
      }
    }
  }

  return serializeXmlDoc(doc);
}

/**
 * Groups target notes chronologically per `(measureNumber, staff, voice)` into beamed
 * eighth (`1` beam), 16th (`2` beams), or 32nd (`3` beams) subdivisions, optionally with
 * triplet `<time-modification>` (3:2) and `<notations><tuplet type="start|stop"/></notations>`.
 */
export function groupNotesIntoSubdivision(
  xml: string,
  targets: NoteTarget[],
  targetDur: 'eighth' | '16th' | '32nd',
  asTriplet = false
): string {
  if (!targets.length) return xml;
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;

  const beamLevels = targetDur === '32nd' ? 3 : targetDur === '16th' ? 2 : 1;

  const byMeasure = new Map<number, Set<number>>();
  for (const tgt of targets) {
    let set = byMeasure.get(tgt.measureNumber);
    if (!set) {
      set = new Set<number>();
      byMeasure.set(tgt.measureNumber, set);
    }
    set.add(tgt.noteIndex);
  }

  const ensureNotations = (el: Element): Element => {
    let n = Array.from(el.children).find((c) => c.tagName === 'notations');
    if (!n) {
      n = doc.createElement('notations');
      el.appendChild(n);
    }
    return n;
  };

  for (const [measureNumber, indexSet] of byMeasure.entries()) {
    const measureEl = findMeasureEl(doc, measureNumber);
    if (!measureEl) continue;
    const { divisions, barTicks } = getMeasureTimeInfoDoc(doc, measureNumber);
    const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
    const newTicks = computeTicks(divisions, targetDur, 0, !!asTriplet);

    // Resolve unique pitched chord columns grouped by (staff, voice)
    const columnsBySv = new Map<
      string,
      Array<{ rootIndex: number; staff: number; voice: string; elements: Element[] }>
    >();
    const seenRoots = new Set<number>();

    for (const idx of Array.from(indexSet).sort((a, b) => a - b)) {
      if (idx < 0 || idx >= directNotes.length) continue;
      const group = getChordGroupElements(directNotes, idx);
      if (group.rootIndex < 0 || seenRoots.has(group.rootIndex)) continue;
      const rootEl = group.elements[0];
      if (!rootEl || isRestNoteEl(rootEl)) continue;
      seenRoots.add(group.rootIndex);

      const staff = getNoteStaff(rootEl);
      const voice = getNoteVoice(rootEl, staff);
      const svKey = `${staff}:${voice}`;
      const arr = columnsBySv.get(svKey) ?? [];
      arr.push({ rootIndex: group.rootIndex, staff, voice, elements: group.elements });
      columnsBySv.set(svKey, arr);
    }

    for (const columns of columnsBySv.values()) {
      columns.sort((a, b) => a.rootIndex - b.rootIndex);
      if (!columns.length) continue;

      const { staff, voice } = columns[0];

      // Update duration, type, dots, time-modification, and strip old beams/tuplets
      for (const col of columns) {
        for (const el of col.elements) {
          const durEl = el.getElementsByTagName('duration')[0];
          if (durEl) durEl.textContent = String(newTicks);
          else el.insertBefore(createTextEl(doc, 'duration', String(newTicks)), el.getElementsByTagName('voice')[0] || null);

          const typeEl = el.getElementsByTagName('type')[0];
          if (typeEl) typeEl.textContent = targetDur;
          else el.insertBefore(createTextEl(doc, 'type', targetDur), el.getElementsByTagName('staff')[0] || null);

          for (const d of Array.from(el.getElementsByTagName('dot'))) {
            el.removeChild(d);
          }
          for (const b of Array.from(el.children).filter((c) => c.tagName === 'beam')) {
            el.removeChild(b);
          }
          for (const tm of Array.from(el.children).filter((c) => c.tagName === 'time-modification')) {
            el.removeChild(tm);
          }
          const notEl = Array.from(el.children).find((c) => c.tagName === 'notations');
          if (notEl) {
            for (const tup of Array.from(notEl.children).filter((c) => c.tagName === 'tuplet')) {
              notEl.removeChild(tup);
            }
          }

          if (asTriplet) {
            const tm = doc.createElement('time-modification');
            tm.appendChild(createTextEl(doc, 'actual-notes', '3'));
            tm.appendChild(createTextEl(doc, 'normal-notes', '2'));
            const anchor =
              el.getElementsByTagName('staff')[0] ||
              el.getElementsByTagName('notations')[0] ||
              null;
            el.insertBefore(tm, anchor);
          }
        }
      }

      // Write clean <beam number="1..N">begin|continue|end</beam> across consecutive root notes
      if (columns.length >= 2) {
        for (let i = 0; i < columns.length; i++) {
          const rootEl = columns[i].elements[0];
          const beamVal = i === 0 ? 'begin' : i === columns.length - 1 ? 'end' : 'continue';
          const notAnchor = Array.from(rootEl.children).find((c) => c.tagName === 'notations') || null;
          for (let level = 1; level <= beamLevels; level++) {
            const beamEl = doc.createElement('beam');
            beamEl.setAttribute('number', String(level));
            beamEl.textContent = beamVal;
            rootEl.insertBefore(beamEl, notAnchor);
          }
        }
      }

      // Write <notations><tuplet type="start|stop"/></notations> on triplet groups
      if (asTriplet && columns.length >= 2) {
        for (let startIdx = 0; startIdx < columns.length; startIdx += 3) {
          const endIdx = Math.min(columns.length - 1, startIdx + 2);
          if (endIdx <= startIdx) break;
          const startNot = ensureNotations(columns[startIdx].elements[0]);
          const startTup = doc.createElement('tuplet');
          startTup.setAttribute('type', 'start');
          startTup.setAttribute('bracket', 'yes');
          startNot.appendChild(startTup);

          const stopNot = ensureNotations(columns[endIdx].elements[0]);
          const stopTup = doc.createElement('tuplet');
          stopTup.setAttribute('type', 'stop');
          stopNot.appendChild(stopTup);
        }
      }

      // Keep measure rhythm aligned to measure capacity and merge rests cleanly
      normalizeVoiceRhythmInMeasureDoc(doc, measureEl, measureNumber, staff, voice);
    }
  }

  return serializeXmlDoc(doc);
}

/**
 * Applies MusicXML `<beam>` (`begin` | `continue` | `end` | `forward hook` | `backward hook`)
 * across consecutive target notes while preserving each note's individual duration (`eighth`,
 * `16th`, `32nd`, `64th`). Supports mixed subdivisions such as `16th + 8th + 8th`,
 * `8th + 8th + 16th`, or `8th + 16th + 8th`, plus optional triplet `<tuplet>` brackets.
 */
export function applyMixedBeamsToTargets(
  xml: string,
  targets: NoteTarget[],
  isTriplet = false
): string {
  if (!targets.length) return xml;
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;

  const beamLevelsForType = (t: string): number => {
    if (t === '64th') return 4;
    if (t === '32nd') return 3;
    if (t === '16th') return 2;
    if (t === 'eighth') return 1;
    return 0;
  };

  const ensureNotations = (el: Element): Element => {
    let n = Array.from(el.children).find((c) => c.tagName === 'notations');
    if (!n) {
      n = doc.createElement('notations');
      el.appendChild(n);
    }
    return n;
  };

  const byMeasure = new Map<number, Set<number>>();
  for (const tgt of targets) {
    let set = byMeasure.get(tgt.measureNumber);
    if (!set) {
      set = new Set<number>();
      byMeasure.set(tgt.measureNumber, set);
    }
    set.add(tgt.noteIndex);
  }

  for (const [measureNumber, indexSet] of byMeasure.entries()) {
    const measureEl = findMeasureEl(doc, measureNumber);
    if (!measureEl) continue;
    const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');

    const columnsBySv = new Map<
      string,
      Array<{ rootIndex: number; staff: number; voice: string; elements: Element[]; level: number }>
    >();
    const seenRoots = new Set<number>();

    for (const idx of Array.from(indexSet).sort((a, b) => a - b)) {
      if (idx < 0 || idx >= directNotes.length) continue;
      const group = getChordGroupElements(directNotes, idx);
      if (group.rootIndex < 0 || seenRoots.has(group.rootIndex)) continue;
      const rootEl = group.elements[0];
      if (!rootEl || isRestNoteEl(rootEl)) continue;
      seenRoots.add(group.rootIndex);

      const staff = getNoteStaff(rootEl);
      const voice = getNoteVoice(rootEl, staff);
      const noteType = rootEl.getElementsByTagName('type')[0]?.textContent?.trim() || 'quarter';
      const level = beamLevelsForType(noteType);
      const svKey = `${staff}:${voice}`;
      const arr = columnsBySv.get(svKey) ?? [];
      arr.push({ rootIndex: group.rootIndex, staff, voice, elements: group.elements, level });
      columnsBySv.set(svKey, arr);
    }

    for (const cols of columnsBySv.values()) {
      cols.sort((a, b) => a.rootIndex - b.rootIndex);
      if (cols.length < 2) continue;

      const { staff, voice } = cols[0];
      const levels = cols.map((c) => c.level);
      const maxLevel = Math.max(...levels);

      // Strip stale <beam> tags (and stale <tuplet> tags when writing triplet brackets)
      for (const col of cols) {
        const rootEl = col.elements[0];
        for (const b of Array.from(rootEl.children).filter((c) => c.tagName === 'beam')) {
          rootEl.removeChild(b);
        }
        if (isTriplet) {
          const notEl = Array.from(rootEl.children).find((c) => c.tagName === 'notations');
          if (notEl) {
            for (const tup of Array.from(notEl.children).filter((c) => c.tagName === 'tuplet')) {
              notEl.removeChild(tup);
            }
          }
        }
      }

      if (maxLevel >= 1) {
        for (let level = 1; level <= maxLevel; level++) {
          for (let i = 0; i < cols.length; i++) {
            if (levels[i] < level) continue;
            const prevHas = i > 0 && levels[i - 1] >= level;
            const nextHas = i < cols.length - 1 && levels[i + 1] >= level;
            let beamVal: 'begin' | 'continue' | 'end' | 'forward hook' | 'backward hook';
            if (prevHas && nextHas) {
              beamVal = 'continue';
            } else if (!prevHas && nextHas) {
              beamVal = 'begin';
            } else if (prevHas && !nextHas) {
              beamVal = 'end';
            } else if (i === 0) {
              beamVal = 'forward hook';
            } else if (i === cols.length - 1) {
              beamVal = 'backward hook';
            } else {
              beamVal = i > 0 && levels[i - 1] > 0 ? 'backward hook' : 'forward hook';
            }

            const rootEl = cols[i].elements[0];
            const notAnchor =
              Array.from(rootEl.children).find((c) => c.tagName === 'notations') || null;
            const beamEl = doc.createElement('beam');
            beamEl.setAttribute('number', String(level));
            beamEl.textContent = beamVal;
            rootEl.insertBefore(beamEl, notAnchor);
          }
        }
      }

      if (isTriplet) {
        for (let startIdx = 0; startIdx < cols.length; startIdx += 3) {
          const endIdx = Math.min(cols.length - 1, startIdx + 2);
          if (endIdx <= startIdx) break;
          const startNot = ensureNotations(cols[startIdx].elements[0]);
          const startTup = doc.createElement('tuplet');
          startTup.setAttribute('type', 'start');
          startTup.setAttribute('bracket', 'yes');
          startNot.appendChild(startTup);

          const stopNot = ensureNotations(cols[endIdx].elements[0]);
          const stopTup = doc.createElement('tuplet');
          stopTup.setAttribute('type', 'stop');
          stopNot.appendChild(stopTup);
        }
      }

      normalizeVoiceRhythmInMeasureDoc(doc, measureEl, measureNumber, staff, voice);
    }
  }

  return serializeXmlDoc(doc);
}

/**
 * Deletes multiple notes cleanly in one atomic step.
 * Critical chord safety: if the root (first) note of a chord is deleted while other `<chord/>`
 * notes in that chord survive, the first surviving `<chord/>` note is promoted to become the new
 * chord root by removing its `<chord/>` child element.
 */
export function batchDeleteNotes(xml: string, targets: NoteTarget[]): string {
  if (!targets.length) return xml;
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;

  const byMeasure = new Map<number, Set<number>>();
  for (const tgt of targets) {
    let set = byMeasure.get(tgt.measureNumber);
    if (!set) {
      set = new Set<number>();
      byMeasure.set(tgt.measureNumber, set);
    }
    set.add(tgt.noteIndex);
  }

  for (const [measureNumber, indexSet] of byMeasure.entries()) {
    const measureEl = findMeasureEl(doc, measureNumber);
    if (!measureEl) continue;
    const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
    const deleteEls = new Set<Element>();
    for (const idx of indexSet) {
      if (directNotes[idx]) deleteEls.add(directNotes[idx]);
    }
    if (deleteEls.size === 0) continue;

    // Walk measure notes grouped by chord groups
    let i = 0;
    while (i < directNotes.length) {
      const group = getChordGroupElements(directNotes, i);
      const elems = group.elements;
      i = Math.max(i + 1, group.lastIndex + 1);
      if (elems.length === 0) continue;

      const anyTargeted = elems.some((el) => deleteEls.has(el));
      if (!anyTargeted) continue;

      const rootEl = elems[0];
      const surviving = elems.filter((el) => !deleteEls.has(el));

      if (isRestNoteEl(rootEl)) {
        // Deleting a rest: remove it (unless it's the sole note remaining on that staff)
        const staff = getNoteStaff(rootEl);
        const remainingOnStaff = Array.from(measureEl.children).filter(
          (c) => c.tagName === 'note' && getNoteStaff(c) === staff && c !== rootEl
        );
        if (remainingOnStaff.length > 0) {
          measureEl.removeChild(rootEl);
        }
        continue;
      }

      if (surviving.length > 0) {
        // At least one chord tone survives!
        // If the chord root is being deleted, promote the first surviving note by removing <chord/>
        if (deleteEls.has(rootEl)) {
          const promoted = surviving[0];
          const chordChild = Array.from(promoted.children).find((c) => c.tagName === 'chord');
          if (chordChild) promoted.removeChild(chordChild);
        }
        for (const el of elems) {
          if (deleteEls.has(el) && el.parentNode === measureEl) {
            measureEl.removeChild(el);
          }
        }
      } else {
        // All tones of this beat (standalone note or entire chord) are deleted:
        // Remove any <chord/> notes and convert the root into a matching <rest/> to preserve beat grid
        for (let k = 1; k < elems.length; k++) {
          if (elems[k].parentNode === measureEl) {
            measureEl.removeChild(elems[k]);
          }
        }
        for (const tag of ['pitch', 'accidental', 'stem', 'beam', 'tie', 'chord']) {
          for (const ch of Array.from(rootEl.children).filter((c) => c.tagName === tag)) {
            rootEl.removeChild(ch);
          }
        }
        const notEl = Array.from(rootEl.children).find((c) => c.tagName === 'notations');
        if (notEl) {
          while (notEl.firstChild) notEl.removeChild(notEl.firstChild);
        }
        rootEl.insertBefore(doc.createElement('rest'), rootEl.firstChild);
      }
    }

    // Merge consecutive rests, collapse all-rest measures to full-measure rest, and sync <backup>
    const affectedVoices = new Set<string>();
    for (const ch of Array.from(measureEl.children)) {
      if (ch.tagName === 'note') {
        const st = getNoteStaff(ch);
        affectedVoices.add(`${st}:${getNoteVoice(ch, st)}`);
      }
    }
    for (const sv of affectedVoices) {
      const [stStr, v] = sv.split(':');
      normalizeVoiceRhythmInMeasureDoc(doc, measureEl, measureNumber, parseInt(stStr, 10) || 1, v);
    }
  }

  return serializeXmlDoc(doc);
}

/**
 * Applies/toggles an articulation (`staccato` | `accent` | `tenuto` | `fermata`) across multiple
 * notes in one undoable step. If every targeted pitched note already has the articulation, removes
 * it from all; otherwise adds it to all targeted pitched notes missing it.
 */
export function batchApplyArticulation(
  xml: string,
  targets: NoteTarget[],
  art: EditorArticulation
): string {
  if (!targets.length) return xml;
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;

  const targetEls: Element[] = [];
  const seen = new Set<string>();
  for (const tgt of targets) {
    const key = `${tgt.measureNumber}:${tgt.noteIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const measureEl = findMeasureEl(doc, tgt.measureNumber);
    if (!measureEl) continue;
    const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
    const note = directNotes[tgt.noteIndex];
    if (note && !isRestNoteEl(note)) targetEls.push(note);
  }
  if (!targetEls.length) return xml;

  const hasArt = (note: Element): boolean => {
    const notEl = Array.from(note.children).find((c) => c.tagName === 'notations');
    if (!notEl) return false;
    if (art === 'fermata') {
      return Array.from(notEl.children).some((c) => c.tagName === 'fermata');
    }
    const artGroup = Array.from(notEl.children).find((c) => c.tagName === 'articulations');
    if (!artGroup) return false;
    return Array.from(artGroup.children).some((c) => c.tagName === art);
  };

  const shouldRemove = targetEls.every(hasArt);

  for (const note of targetEls) {
    let notEl = Array.from(note.children).find((c) => c.tagName === 'notations');
    if (!notEl) {
      if (shouldRemove) continue;
      notEl = doc.createElement('notations');
      note.appendChild(notEl);
    }
    if (art === 'fermata') {
      const existing = Array.from(notEl.children).find((c) => c.tagName === 'fermata');
      if (shouldRemove) {
        if (existing) notEl.removeChild(existing);
      } else if (!existing) {
        notEl.appendChild(doc.createElement('fermata'));
      }
      continue;
    }

    let artGroup = Array.from(notEl.children).find((c) => c.tagName === 'articulations');
    if (!artGroup) {
      if (shouldRemove) continue;
      artGroup = doc.createElement('articulations');
      notEl.appendChild(artGroup);
    }
    const existing = Array.from(artGroup.children).find((c) => c.tagName === art);
    if (shouldRemove) {
      if (existing) artGroup.removeChild(existing);
    } else if (!existing) {
      artGroup.appendChild(doc.createElement(art));
    }
  }

  return serializeXmlDoc(doc);
}

/**
 * Duplicates selected notes (preserving chord grouping within the selection) right after the last
 * targeted note in each measure, consuming trailing placeholder rests when available.
 */
export function duplicateNotes(xml: string, targets: NoteTarget[]): string {
  if (!targets.length) return xml;
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;

  const byMeasure = new Map<number, number[]>();
  for (const tgt of targets) {
    const arr = byMeasure.get(tgt.measureNumber) ?? [];
    if (!arr.includes(tgt.noteIndex)) arr.push(tgt.noteIndex);
    byMeasure.set(tgt.measureNumber, arr);
  }

  for (const [measureNumber, rawIndices] of byMeasure.entries()) {
    const measureEl = findMeasureEl(doc, measureNumber);
    if (!measureEl) continue;
    const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
    const indices = rawIndices
      .filter((i) => i >= 0 && i < directNotes.length)
      .sort((a, b) => a - b);
    if (!indices.length) continue;

    // Collect clones in chronological order; promote orphaned <chord/> if its root wasn't selected
    const selectedSet = new Set(indices);
    const clones: Element[] = [];
    for (const idx of indices) {
      const orig = directNotes[idx];
      const clone = orig.cloneNode(true) as Element;
      // Strip ties/slurs from clones to keep XML consistent
      for (const tie of Array.from(clone.getElementsByTagName('tie'))) {
        tie.parentNode?.removeChild(tie);
      }
      for (const tied of Array.from(clone.getElementsByTagName('tied'))) {
        tied.parentNode?.removeChild(tied);
      }
      for (const slur of Array.from(clone.getElementsByTagName('slur'))) {
        slur.parentNode?.removeChild(slur);
      }
      // If this was a chord member whose root was NOT also selected, promote clone to standalone
      if (isChordNoteEl(clone)) {
        const group = getChordGroupElements(directNotes, idx);
        const anyEarlierSelected = indices.some(
          (other) => other >= group.rootIndex && other < idx && selectedSet.has(other)
        );
        if (!anyEarlierSelected) {
          const chordTag = Array.from(clone.children).find((c) => c.tagName === 'chord');
          if (chordTag) clone.removeChild(chordTag);
        }
      }
      clones.push(clone);
    }

    // Insert clones right after the chord group of the last selected note
    const lastIdx = indices[indices.length - 1];
    const lastGroup = getChordGroupElements(directNotes, lastIdx);
    const anchorNote = lastGroup.elements[lastGroup.elements.length - 1] || directNotes[lastIdx];
    const insertPoint = anchorNote.nextSibling;
    for (const clone of clones) {
      measureEl.insertBefore(clone, insertPoint);
    }
  }

  return serializeXmlDoc(doc);
}

/**
 * Adds a slur (`<slur type="start"/>` ... `<slur type="stop"/>`) between any two notes
 * (in the same measure or across measures).
 */
export function addSlurBetweenNotes(
  xml: string,
  from: NoteTarget,
  to: NoteTarget
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;

  // Normalize chronological order
  const ordered =
    from.measureNumber < to.measureNumber ||
    (from.measureNumber === to.measureNumber && from.noteIndex <= to.noteIndex)
      ? [from, to]
      : [to, from];
  const [startTgt, endTgt] = ordered;
  if (
    startTgt.measureNumber === endTgt.measureNumber &&
    startTgt.noteIndex === endTgt.noteIndex
  ) {
    return xml;
  }

  const startMeasure = findMeasureEl(doc, startTgt.measureNumber);
  const endMeasure = findMeasureEl(doc, endTgt.measureNumber);
  if (!startMeasure || !endMeasure) return xml;

  const startNotes = Array.from(startMeasure.children).filter((c) => c.tagName === 'note');
  const endNotes = Array.from(endMeasure.children).filter((c) => c.tagName === 'note');
  const startNote = startNotes[startTgt.noteIndex];
  const endNote = endNotes[endTgt.noteIndex];
  if (!startNote || !endNote) return xml;

  const ensureNotations = (el: Element): Element => {
    let n = Array.from(el.children).find((c) => c.tagName === 'notations');
    if (!n) {
      n = doc.createElement('notations');
      el.appendChild(n);
    }
    return n;
  };

  const staffStr = String(getNoteStaff(startNote));
  const startNot = ensureNotations(startNote);
  const endNot = ensureNotations(endNote);

  const startSlur = doc.createElement('slur');
  startSlur.setAttribute('type', 'start');
  startSlur.setAttribute('number', staffStr);
  startNot.appendChild(startSlur);

  const stopSlur = doc.createElement('slur');
  stopSlur.setAttribute('type', 'stop');
  stopSlur.setAttribute('number', staffStr);
  endNot.appendChild(stopSlur);

  return serializeXmlDoc(doc);
}

export interface StrokeRecognitionResult {
  durationType: EditorDuration;
  isRest: boolean;
  dotted: boolean;
  yCenterFrac: number;
}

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
      if (i > 0) pathLen += Math.hypot(p.x - st[i - 1].x, p.y - st[i - 1].y);
    }
  }

  const w = Math.max(4, maxX - minX);
  const h = Math.max(4, maxY - minY);
  const aspect = w / h;
  const yCenter = (minY + maxY) / 2 / padHeight;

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

  if (aspect > 2.2 && h < padHeight * 0.2) {
    return { durationType: 'whole', isRest: true, dotted, yCenterFrac: yCenter };
  }

  const mainStroke = strokes[0];
  const endDist = Math.hypot(
    mainStroke[mainStroke.length - 1].x - mainStroke[0].x,
    mainStroke[mainStroke.length - 1].y - mainStroke[0].y
  );
  if (
    aspect >= 0.7 &&
    aspect <= 1.55 &&
    h < padHeight * 0.28 &&
    endDist < w * 0.75 &&
    strokes.length === 1
  ) {
    return { durationType: 'whole', isRest: false, dotted, yCenterFrac: yCenter };
  }

  if (strokes.length === 1 && aspect < 0.65 && pathLen > h * 1.45 && mainStroke.length > 10) {
    return { durationType: 'quarter', isRest: true, dotted, yCenterFrac: yCenter };
  }

  if (strokes.length >= 4) {
    return { durationType: '32nd', isRest: false, dotted, yCenterFrac: yCenter };
  }
  if (strokes.length === 3) {
    return { durationType: '16th', isRest: false, dotted, yCenterFrac: yCenter };
  }
  if (hasFlagStroke) {
    return { durationType: 'eighth', isRest: false, dotted, yCenterFrac: yCenter };
  }
  if (pathLen < (w + h) * 1.45 && endDist > h * 0.25 && h > w * 1.35) {
    return { durationType: 'half', isRest: false, dotted, yCenterFrac: yCenter };
  }
  return { durationType: 'quarter', isRest: false, dotted, yCenterFrac: yCenter };
}

export interface ScoreHairpinInfo {
  id: number;
  type: 'crescendo' | 'diminuendo';
  startMeasure: number;
  endMeasure: number;
  staff: number;
  placement?: 'above' | 'below';
}

interface InternalHairpinMatch {
  info: ScoreHairpinInfo;
  wedgeNumber: string | null;
  hasExplicitStaff: boolean;
  startDir: Element;
  startWedge: Element;
  stopDir: Element | null;
  stopWedge: Element | null;
}

function scanScoreHairpinsDoc(doc: Document): InternalHairpinMatch[] {
  const part = doc.getElementsByTagName('part')[0];
  if (!part) return [];
  const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');

  const openStack: Array<{
    type: 'crescendo' | 'diminuendo';
    startMeasure: number;
    staff: number;
    wedgeNumber: string | null;
    hasExplicitStaff: boolean;
    startDir: Element;
    startWedge: Element;
  }> = [];
  const matches: InternalHairpinMatch[] = [];

  for (let i = 0; i < measures.length; i++) {
    const m = measures[i];
    const mNum = getMeasureNumberAttr(m, i);
    const dirs = Array.from(m.children).filter((c) => c.tagName === 'direction');
    for (const dir of dirs) {
      const staffEl = dir.getElementsByTagName('staff')[0];
      const hasExplicitStaff = !!staffEl?.textContent;
      const staff = staffEl?.textContent ? Math.max(1, parseInt(staffEl.textContent, 10) || 1) : 1;
      const wedges = Array.from(dir.getElementsByTagName('wedge'));
      for (const w of wedges) {
        const wType = (w.getAttribute('type') || '').trim().toLowerCase();
        const wNumAttr = w.getAttribute('number');
        const wNumNorm = wNumAttr || '1';
        if (wType === 'crescendo' || wType === 'diminuendo') {
          openStack.push({
            type: wType,
            startMeasure: mNum,
            staff,
            wedgeNumber: wNumAttr,
            hasExplicitStaff,
            startDir: dir,
            startWedge: w,
          });
        } else if (wType === 'stop') {
          let matchIdx = -1;
          for (let k = 0; k < openStack.length; k++) {
            const cand = openStack[k];
            if ((cand.wedgeNumber || '1') === wNumNorm && cand.staff === staff) {
              matchIdx = k;
              break;
            }
          }
          if (matchIdx < 0) {
            for (let k = 0; k < openStack.length; k++) {
              if ((openStack[k].wedgeNumber || '1') === wNumNorm) {
                matchIdx = k;
                break;
              }
            }
          }
          if (matchIdx < 0 && openStack.length > 0) {
            matchIdx = 0;
          }
          if (matchIdx >= 0) {
            const open = openStack.splice(matchIdx, 1)[0];
            matches.push({
              info: {
                id: matches.length + 1,
                type: open.type,
                startMeasure: open.startMeasure,
                endMeasure: Math.max(open.startMeasure, mNum),
                staff: open.staff,
                placement: open.startDir.getAttribute('placement') === 'above' ? 'above' : 'below',
              },
              wedgeNumber: open.wedgeNumber,
              hasExplicitStaff: open.hasExplicitStaff,
              startDir: open.startDir,
              startWedge: open.startWedge,
              stopDir: dir,
              stopWedge: w,
            });
          }
        }
      }
    }
  }

  // Include any unclosed hairpins so they remain visible and editable/deletable
  for (const open of openStack) {
    matches.push({
      info: {
        id: matches.length + 1,
        type: open.type,
        startMeasure: open.startMeasure,
        endMeasure: open.startMeasure,
        staff: open.staff,
        placement: open.startDir.getAttribute('placement') === 'above' ? 'above' : 'below',
      },
      wedgeNumber: open.wedgeNumber,
      hasExplicitStaff: open.hasExplicitStaff,
      startDir: open.startDir,
      startWedge: open.startWedge,
      stopDir: null,
      stopWedge: null,
    });
  }

  matches.sort(
    (a, b) =>
      a.info.startMeasure - b.info.startMeasure ||
      a.info.endMeasure - b.info.endMeasure ||
      a.info.id - b.info.id
  );
  matches.forEach((m, idx) => {
    m.info.id = idx + 1;
  });

  return matches;
}

function removeWedgeElementFromDirection(dir: Element, wedge: Element): void {
  const dt = wedge.parentNode as Element | null;
  if (dt) {
    dt.removeChild(wedge);
    if (dt.tagName === 'direction-type' && dt.children.length === 0 && dt.parentNode === dir) {
      dir.removeChild(dt);
    }
  }
  const remainingTypes = dir.getElementsByTagName('direction-type').length;
  const remainingSound = dir.getElementsByTagName('sound').length;
  if (remainingTypes === 0 && remainingSound === 0 && dir.parentNode) {
    dir.parentNode.removeChild(dir);
  }
}

/** Lists all crescendo and diminuendo hairpins (`<wedge>`) in the score. */
export function listScoreHairpins(xml: string): ScoreHairpinInfo[] {
  const doc = parseXmlDoc(xml);
  if (!doc) return [];
  return scanScoreHairpinsDoc(doc).map((m) => m.info);
}

/**
 * Adjusts the end measure of an existing crescendo or diminuendo hairpin by `deltaMeasures` (`-1` or `+1`),
 * clamping `endMeasure >= startMeasure` and auto-appending a blank measure when extending past the end.
 */
export function resizeScoreHairpin(
  xml: string,
  startMeasure: number,
  type: 'crescendo' | 'diminuendo',
  deltaMeasures: -1 | 1
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const matches = scanScoreHairpinsDoc(doc);
  const target = matches.find(
    (m) => m.info.startMeasure === startMeasure && m.info.type === type
  );
  if (!target) return xml;

  const newEndMeasure = Math.max(target.info.startMeasure, target.info.endMeasure + deltaMeasures);
  let lastNum = getLastMeasureNumberDoc(doc);
  let guard = 0;
  while (newEndMeasure > lastNum && guard < 8) {
    guard++;
    if (!appendBlankMeasureDoc(doc)) break;
    lastNum = getLastMeasureNumberDoc(doc);
  }

  const endMeasureEl = findMeasureEl(doc, newEndMeasure);
  if (!endMeasureEl) return xml;

  if (target.stopDir && target.stopWedge) {
    removeWedgeElementFromDirection(target.stopDir, target.stopWedge);
  }

  // If the resized span overlaps another hairpin on the same staff with the same wedge number,
  // assign a unique MusicXML `number` attribute to both start & stop wedges so OSMD parses cleanly.
  let effectiveWedgeNum = target.wedgeNumber;
  const usedNumsOnOverlap = new Set<string>();
  for (const other of matches) {
    if (other === target || other.info.staff !== target.info.staff) continue;
    const overlaps =
      other.info.startMeasure <= newEndMeasure && other.info.endMeasure >= target.info.startMeasure;
    if (overlaps) {
      usedNumsOnOverlap.add(other.wedgeNumber || '1');
    }
  }
  if (usedNumsOnOverlap.has(effectiveWedgeNum || '1')) {
    let candidate = 2;
    while (usedNumsOnOverlap.has(String(candidate)) && candidate < 16) candidate++;
    effectiveWedgeNum = String(candidate);
    target.startWedge.setAttribute('number', effectiveWedgeNum);
  }

  const stopDir = doc.createElement('direction');
  stopDir.setAttribute('placement', target.startDir.getAttribute('placement') || 'below');
  const dt = doc.createElement('direction-type');
  const w = doc.createElement('wedge');
  w.setAttribute('type', 'stop');
  if (effectiveWedgeNum) w.setAttribute('number', effectiveWedgeNum);
  dt.appendChild(w);
  stopDir.appendChild(dt);
  if (target.hasExplicitStaff || target.info.staff > 1) {
    stopDir.appendChild(createTextEl(doc, 'staff', String(target.info.staff)));
  }

  const endBarline = Array.from(endMeasureEl.children).find((c) => c.tagName === 'barline');
  if (endBarline) endMeasureEl.insertBefore(stopDir, endBarline);
  else endMeasureEl.appendChild(stopDir);

  return serializeXmlDoc(doc);
}

export interface ScoreDynamicInfo {
  id: string;
  measureNumber: number;
  staff: number;
  placement: 'above' | 'below';
  value: string;
  directionIndex: number;
}

const KNOWN_DYNAMIC_TAGS = ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'sfz', 'sf', 'fp', 'rfz'];

/** Lists all dynamic markings (`pp..ff`, `sfz`, `fp`, etc.) across the score. */
export function listScoreDynamics(xml: string): ScoreDynamicInfo[] {
  const doc = parseXmlDoc(xml);
  if (!doc) return [];
  const part = doc.getElementsByTagName('part')[0];
  if (!part) return [];
  const out: ScoreDynamicInfo[] = [];
  const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');
  measures.forEach((m, mIdx) => {
    const mNum = getMeasureNumberAttr(m, mIdx);
    const dirs = Array.from(m.children).filter((c) => c.tagName === 'direction');
    dirs.forEach((dir, dIdx) => {
      const dynEl = dir.getElementsByTagName('dynamics')[0];
      if (!dynEl) return;
      const valChild = Array.from(dynEl.children).find((c) => KNOWN_DYNAMIC_TAGS.includes(c.tagName));
      if (!valChild) return;
      const staff = Math.max(1, parseInt(dir.getElementsByTagName('staff')[0]?.textContent || '1', 10) || 1);
      const placement: 'above' | 'below' = dir.getAttribute('placement') === 'above' ? 'above' : 'below';
      out.push({
        id: `dyn-${mNum}-${dIdx}-${valChild.tagName}`,
        measureNumber: mNum,
        staff,
        placement,
        value: valChild.tagName,
        directionIndex: dIdx,
      });
    });
  });
  return out;
}

/** Deletes a dynamic marking direction from `measureNumber`. */
export function deleteScoreDynamic(
  xml: string,
  measureNumber: number,
  value: string,
  directionIndex?: number
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const m = findMeasureEl(doc, measureNumber);
  if (!m) return xml;
  const dirs = Array.from(m.children).filter((c) => c.tagName === 'direction');
  const target =
    directionIndex !== undefined && dirs[directionIndex]?.getElementsByTagName(value).length
      ? dirs[directionIndex]
      : dirs.find((d) => {
          const dyn = d.getElementsByTagName('dynamics')[0];
          return Boolean(dyn && dyn.getElementsByTagName(value).length > 0);
        });
  if (!target) return xml;
  const dyn = target.getElementsByTagName('dynamics')[0];
  if (dyn) {
    const dt = dyn.parentNode as Element | null;
    if (dt && dt.tagName === 'direction-type') {
      dt.removeChild(dyn);
      if (dt.children.length === 0 && dt.parentNode) dt.parentNode.removeChild(dt);
    }
  }
  if (target.getElementsByTagName('direction-type').length === 0 && target.parentNode) {
    target.parentNode.removeChild(target);
  }
  return serializeXmlDoc(doc);
}

/** Moves a dynamic marking from `fromMeasure` to `toMeasure` (optionally updating staff & above/below placement). */
export function moveScoreDynamic(
  xml: string,
  fromMeasure: number,
  value: string,
  toMeasure: number,
  staff?: number,
  directionIndex?: number,
  placement?: 'above' | 'below'
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const srcM = findMeasureEl(doc, fromMeasure);
  const dstM = findMeasureEl(doc, toMeasure);
  if (!srcM || !dstM) return xml;
  const dirs = Array.from(srcM.children).filter((c) => c.tagName === 'direction');
  const target =
    directionIndex !== undefined && dirs[directionIndex]?.getElementsByTagName(value).length
      ? dirs[directionIndex]
      : dirs.find((d) => {
          const dyn = d.getElementsByTagName('dynamics')[0];
          return Boolean(dyn && dyn.getElementsByTagName(value).length > 0);
        });
  if (!target) return xml;
  const effStaff =
    staff ?? (Math.max(1, parseInt(target.getElementsByTagName('staff')[0]?.textContent || '1', 10) || 1));
  const effPlacement: 'above' | 'below' =
    placement ?? (target.getAttribute('placement') === 'above' ? 'above' : 'below');

  // Remove old dynamic cleanly
  const cleaned = deleteScoreDynamic(xml, fromMeasure, value, directionIndex);
  const doc2 = parseXmlDoc(cleaned);
  if (!doc2) return cleaned;
  const dstM2 = findMeasureEl(doc2, toMeasure);
  if (!dstM2) return cleaned;
  const dir = doc2.createElement('direction');
  dir.setAttribute('placement', effPlacement);
  const dt = doc2.createElement('direction-type');
  const dyn = doc2.createElement('dynamics');
  dyn.appendChild(doc2.createElement(value));
  dt.appendChild(dyn);
  dir.appendChild(dt);
  if (effStaff > 1) dir.appendChild(createTextEl(doc2, 'staff', String(effStaff)));
  const firstNote = Array.from(dstM2.children).find((c) => c.tagName === 'note') || null;
  dstM2.insertBefore(dir, firstNote);
  return serializeXmlDoc(doc2);
}

/**
 * Updates a hairpin's start measure, end measure, staff, placement (`above`/`below`),
 * and/or direction (`crescendo` <-> `diminuendo`).
 * Automatically appends blank measures if dragged past the end of the score.
 */
export function updateScoreHairpin(
  xml: string,
  startMeasure: number,
  type: 'crescendo' | 'diminuendo',
  patch: {
    newStartMeasure?: number;
    newEndMeasure?: number;
    newType?: 'crescendo' | 'diminuendo';
    newStaff?: number;
    newPlacement?: 'above' | 'below';
  }
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const matches = scanScoreHairpinsDoc(doc);
  const target = matches.find(
    (m) => m.info.startMeasure === startMeasure && m.info.type === type
  );
  if (!target) return xml;

  const rawStart = Math.max(1, Math.round(patch.newStartMeasure ?? target.info.startMeasure));
  const rawEnd = Math.max(1, Math.round(patch.newEndMeasure ?? target.info.endMeasure));
  const flipped = rawStart > rawEnd;
  const nextStart = flipped ? rawEnd : rawStart;
  const nextEnd = flipped ? rawStart : rawEnd;
  const nextType: 'crescendo' | 'diminuendo' =
    patch.newType ?? (flipped ? (type === 'crescendo' ? 'diminuendo' : 'crescendo') : type);
  const staff = patch.newStaff ?? target.info.staff;
  const placement: 'above' | 'below' =
    patch.newPlacement ?? (target.startDir.getAttribute('placement') === 'above' ? 'above' : 'below');

  const withoutOld = deleteScoreHairpin(xml, startMeasure, type);
  const doc2 = parseXmlDoc(withoutOld);
  if (!doc2) return withoutOld;

  let lastNum = getLastMeasureNumberDoc(doc2);
  let guard = 0;
  while (nextEnd > lastNum && guard < 8) {
    guard++;
    if (!appendBlankMeasureDoc(doc2)) break;
    lastNum = getLastMeasureNumberDoc(doc2);
  }

  const startEl = findMeasureEl(doc2, nextStart);
  const endEl = findMeasureEl(doc2, nextEnd);
  if (!startEl || !endEl) return withoutOld;

  const startDir = doc2.createElement('direction');
  startDir.setAttribute('placement', placement);
  const sdt = doc2.createElement('direction-type');
  const sw = doc2.createElement('wedge');
  sw.setAttribute('type', nextType);
  sdt.appendChild(sw);
  startDir.appendChild(sdt);
  if (staff > 1) startDir.appendChild(createTextEl(doc2, 'staff', String(staff)));
  const firstNote = Array.from(startEl.children).find((c) => c.tagName === 'note') || null;
  startEl.insertBefore(startDir, firstNote);

  const stopDir = doc2.createElement('direction');
  stopDir.setAttribute('placement', placement);
  const edt = doc2.createElement('direction-type');
  const ew = doc2.createElement('wedge');
  ew.setAttribute('type', 'stop');
  edt.appendChild(ew);
  stopDir.appendChild(edt);
  if (staff > 1) stopDir.appendChild(createTextEl(doc2, 'staff', String(staff)));
  const endBarline = Array.from(endEl.children).find((c) => c.tagName === 'barline') || null;
  endEl.insertBefore(stopDir, endBarline);

  return serializeXmlDoc(doc2);
}

/** Deletes an existing crescendo or diminuendo hairpin (both start and matching stop `<wedge>`). */
export function deleteScoreHairpin(
  xml: string,
  startMeasure: number,
  type: 'crescendo' | 'diminuendo'
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const matches = scanScoreHairpinsDoc(doc);
  const target = matches.find(
    (m) => m.info.startMeasure === startMeasure && m.info.type === type
  );
  if (!target) return xml;

  removeWedgeElementFromDirection(target.startDir, target.startWedge);
  if (target.stopDir && target.stopWedge) {
    removeWedgeElementFromDirection(target.stopDir, target.stopWedge);
  }

  return serializeXmlDoc(doc);
}

/** Inserts a crescendo or diminuendo hairpin (`<wedge>`) starting in `startMeasure` and stopping at the end of `startMeasure + spanMeasures - 1`. */
export function insertMultiMeasureHairpin(
  xml: string,
  startMeasure: number,
  spanMeasures: number,
  kind: 'crescendo' | 'diminuendo'
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const part = doc.getElementsByTagName('part')[0];
  if (!part) return xml;
  const total = part.getElementsByTagName('measure').length;
  const sM = Math.max(1, Math.min(total, startMeasure));
  const eM = Math.max(sM, Math.min(total, sM + Math.max(1, spanMeasures) - 1));

  const startEl = findMeasureEl(doc, sM);
  const endEl = findMeasureEl(doc, eM);
  if (!startEl || !endEl) return xml;

  const mkWedgeDir = (wType: 'crescendo' | 'diminuendo' | 'stop') => {
    const dir = doc.createElement('direction');
    dir.setAttribute('placement', 'below');
    const dt = doc.createElement('direction-type');
    const w = doc.createElement('wedge');
    w.setAttribute('type', wType);
    dt.appendChild(w);
    dir.appendChild(dt);
    return dir;
  };

  const firstNote = Array.from(startEl.children).find((c) => c.tagName === 'note');
  const startDir = mkWedgeDir(kind);
  if (firstNote) startEl.insertBefore(startDir, firstNote);
  else startEl.appendChild(startDir);

  const stopDir = mkWedgeDir('stop');
  const endBarline = Array.from(endEl.children).find((c) => c.tagName === 'barline');
  if (endBarline) endEl.insertBefore(stopDir, endBarline);
  else endEl.appendChild(stopDir);

  return serializeXmlDoc(doc);
}

export type EnsembleGroupSymbol = 'none' | 'brace' | 'bracket';

export interface BlankPartSpec {
  name: string;
  midiProgram: number;
  staves: StaffClefId[];
  octaveChanges?: Array<number | undefined>;
}

export interface BlankScoreSpec {
  title: string;
  composer?: string;
  instrumentName: string;
  midiProgram: number;
  isGrandStaff: boolean;
  clefSign: 'G' | 'F' | 'C';
  clefLine: number;
  beats: number;
  beatType: number;
  keyFifths: number;
  measuresCount: number;
  tempoBpm?: number;
  tempoText?: string;
  /** Optional multi-part / multi-staff ensemble specification (overrides single/grand flags when provided). */
  parts?: BlankPartSpec[];
  groupSymbol?: EnsembleGroupSymbol;
  /** Emits 4-bar system breaks (`<print new-system="yes"/>`) for crisp Lead-Sheet / Real-Book layout. */
  leadSheetLayout?: boolean;
  /** Fills measures with rhythmic slash noteheads (for chord/slash accompaniment charts). */
  slashNotation?: boolean;
}

export interface ScoreHeaderMetadata {
  title: string;
  subtitle?: string;
  composer?: string;
  tempoText?: string;
  tempoBpm?: number;
}

const GENERIC_TITLES = new Set([
  'musiscan browser-omr',
  'untitled',
  'neues stück',
  'new piece',
  'score',
  'musicxml',
]);

function isGenericTitle(val: string | undefined | null): boolean {
  if (!val) return true;
  const norm = val.trim().toLowerCase();
  return !norm || GENERIC_TITLES.has(norm);
}

/**
 * Extracts classical sheet header metadata from MusicXML with project-level fallbacks.
 * Title priority: non-generic XML `<work-title>`/`<movement-title>` -> `fallback.title`.
 * Composer is only populated when present in XML or fallback.
 */
export function extractScoreHeaderMetadata(
  xml: string,
  fallback?: { title?: string; subtitle?: string; composer?: string; bpm?: number }
): ScoreHeaderMetadata {
  const fbTitle = fallback?.title?.trim() || '';
  const fbSub = fallback?.subtitle?.trim() || undefined;
  const fbComp = fallback?.composer?.trim() || undefined;
  const fbBpm =
    typeof fallback?.bpm === 'number' && Number.isFinite(fallback.bpm) && fallback.bpm >= 20 && fallback.bpm <= 300
      ? Math.round(fallback.bpm)
      : undefined;

  if (!xml || !xml.trim()) {
    return {
      title: fbTitle,
      subtitle: fbSub,
      composer: fbComp,
      tempoBpm: fbBpm,
    };
  }

  const doc = parseXmlDoc(xml);
  if (!doc) {
    return {
      title: fbTitle,
      subtitle: fbSub,
      composer: fbComp,
      tempoBpm: fbBpm,
    };
  }

  const workTitle = doc.getElementsByTagName('work-title')[0]?.textContent?.trim() || '';
  const moveTitle = doc.getElementsByTagName('movement-title')[0]?.textContent?.trim() || '';

  let title = '';
  let subtitle: string | undefined;

  if (!isGenericTitle(workTitle)) {
    title = workTitle;
    if (!isGenericTitle(moveTitle) && moveTitle !== workTitle) {
      subtitle = moveTitle;
    } else {
      subtitle = fbSub;
    }
  } else if (!isGenericTitle(moveTitle)) {
    title = moveTitle;
    subtitle = fbSub;
  } else {
    title = fbTitle || workTitle || moveTitle;
    subtitle = fbSub;
  }

  let composer: string | undefined;
  const creators = doc.getElementsByTagName('creator');
  for (let i = 0; i < creators.length; i++) {
    const c = creators[i];
    if ((c.getAttribute('type') || '').toLowerCase() === 'composer') {
      const txt = c.textContent?.trim();
      if (txt) {
        composer = txt;
        break;
      }
    }
  }
  if (!composer) composer = fbComp;

  let tempoText: string | undefined;
  let tempoBpm: number | undefined;
  const part = doc.getElementsByTagName('part')[0];
  const m1 = part?.getElementsByTagName('measure')[0];
  if (m1) {
    const directions = m1.getElementsByTagName('direction');
    for (let i = 0; i < directions.length; i++) {
      const dir = directions[i];
      if (!tempoText) {
        const wordsEl = dir.getElementsByTagName('words')[0];
        const w = wordsEl?.textContent?.trim();
        if (w && !/^(pp+|p|mp|mf|f|ff+|sfz?|fp|cresc|dim|decresc|rit|accel|a tempo)\b\.?$/i.test(w)) {
          tempoText = w;
        }
      }
      if (tempoBpm === undefined) {
        const perMin = dir.getElementsByTagName('per-minute')[0]?.textContent?.trim();
        if (perMin) {
          const parsed = parseFloat(perMin);
          if (Number.isFinite(parsed) && parsed >= 20 && parsed <= 300) {
            tempoBpm = Math.round(parsed);
          }
        }
      }
      if (tempoBpm === undefined) {
        const soundTempo = dir.getElementsByTagName('sound')[0]?.getAttribute('tempo');
        if (soundTempo) {
          const parsed = parseFloat(soundTempo);
          if (Number.isFinite(parsed) && parsed >= 20 && parsed <= 300) {
            tempoBpm = Math.round(parsed);
          }
        }
      }
      if (tempoText && tempoBpm !== undefined) break;
    }
    if (tempoBpm === undefined) {
      const anySound = m1.getElementsByTagName('sound')[0]?.getAttribute('tempo');
      if (anySound) {
        const parsed = parseFloat(anySound);
        if (Number.isFinite(parsed) && parsed >= 20 && parsed <= 300) {
          tempoBpm = Math.round(parsed);
        }
      }
    }
  }

  return {
    title,
    subtitle,
    composer,
    tempoText,
    tempoBpm: tempoBpm ?? fbBpm,
  };
}

/**
 * Removes redundant opening Measure-1 `<metronome>` / tempo `<words>` direction-types
 * from a display-only XML copy so the engraved HTML sheet header owns the opening tempo line.
 * `<sound tempo="..."/>` and all Measure 2+ tempo markings remain completely intact.
 */
export function stripOpeningMetronomeForDisplay(xml: string): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const part = doc.getElementsByTagName('part')[0];
  const m1 = part?.getElementsByTagName('measure')[0];
  if (!m1) return xml;

  let changed = false;
  const directions = Array.from(m1.getElementsByTagName('direction'));
  for (const dir of directions) {
    const dirTypes = Array.from(dir.getElementsByTagName('direction-type'));
    let hadTempoVisual = false;
    for (const dt of dirTypes) {
      const met = dt.getElementsByTagName('metronome')[0];
      if (met) {
        dt.parentNode?.removeChild(dt);
        hadTempoVisual = true;
        changed = true;
        continue;
      }
      const words = dt.getElementsByTagName('words')[0];
      const w = words?.textContent?.trim() || '';
      if (
        w &&
        !dt.getElementsByTagName('dynamics').length &&
        !dt.getElementsByTagName('wedge').length &&
        (hadTempoVisual ||
          /^(larghissimo|largo|larghetto|adagio|andante|andantino|moderato|allegretto|allegro|vivace|presto|prestissimo|lento|grave|maestoso|langsam|m[äa]ssig|m[äa]ßig|gem[äa]ßigt|lebhaft|schnell|sehr)/i.test(
            w
          ))
      ) {
        dt.parentNode?.removeChild(dt);
        changed = true;
      }
    }
    const remainingTypes = dir.getElementsByTagName('direction-type').length;
    const hasSound = dir.getElementsByTagName('sound').length > 0;
    if (remainingTypes === 0 && !hasSound) {
      dir.parentNode?.removeChild(dir);
      changed = true;
    } else if (remainingTypes === 0 && hasSound) {
      // Keep `<sound tempo="..."/>` directly in the measure so playback/OSMD BPM detection keeps working
      const sound = dir.getElementsByTagName('sound')[0];
      if (sound && dir.parentNode) {
        dir.parentNode.insertBefore(sound, dir);
        dir.parentNode.removeChild(dir);
        changed = true;
      }
    }
  }
  return changed ? serializeXmlDoc(doc) : xml;
}

/**
 * Applies classical MusicXML 4.0 header metadata:
 * centered `<work-title>`/`<movement-title>`, right-aligned `<creator type="composer">`
 * in `<credit page="1">` elements, and an opening Measure-1 tempo `<direction>`.
 */
export function applyClassicalHeaderToXml(xml: string, meta: ScoreHeaderMetadata): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const root = doc.documentElement;
  if (!root || root.tagName !== 'score-partwise') return xml;

  const partList = root.getElementsByTagName('part-list')[0];
  const insertBeforeRef = partList || root.firstChild;

  // <work><work-title>
  const cleanTitle = meta.title?.trim() || 'Neues Stück';
  let workEl = root.getElementsByTagName('work')[0];
  if (!workEl) {
    workEl = doc.createElement('work');
    root.insertBefore(workEl, insertBeforeRef);
  }
  let workTitleEl = workEl.getElementsByTagName('work-title')[0];
  if (!workTitleEl) {
    workTitleEl = doc.createElement('work-title');
    workEl.appendChild(workTitleEl);
  }
  workTitleEl.textContent = cleanTitle;

  // Optional <movement-title> when distinct from title
  const cleanSub = meta.subtitle?.trim() || '';
  let moveEl = root.getElementsByTagName('movement-title')[0];
  if (cleanSub && cleanSub !== cleanTitle) {
    if (!moveEl) {
      moveEl = doc.createElement('movement-title');
      root.insertBefore(moveEl, workEl.nextSibling || insertBeforeRef);
    }
    moveEl.textContent = cleanSub;
  } else if (moveEl) {
    moveEl.parentNode?.removeChild(moveEl);
  }

  // <identification><creator type="composer">
  const cleanComposer = meta.composer?.trim() || '';
  let idEl = root.getElementsByTagName('identification')[0];
  if (cleanComposer) {
    if (!idEl) {
      idEl = doc.createElement('identification');
      root.insertBefore(idEl, insertBeforeRef);
    }
    let compEl = Array.from(idEl.getElementsByTagName('creator')).find(
      (c) => (c.getAttribute('type') || '').toLowerCase() === 'composer'
    );
    if (!compEl) {
      compEl = doc.createElement('creator');
      compEl.setAttribute('type', 'composer');
      idEl.insertBefore(compEl, idEl.firstChild);
    }
    compEl.textContent = cleanComposer;
  } else if (idEl) {
    const compEl = Array.from(idEl.getElementsByTagName('creator')).find(
      (c) => (c.getAttribute('type') || '').toLowerCase() === 'composer'
    );
    if (compEl) compEl.parentNode?.removeChild(compEl);
  }

  // Replace page 1 <credit> elements with clean classical layout
  for (const cr of Array.from(root.getElementsByTagName('credit'))) {
    if ((cr.getAttribute('page') || '1') === '1') {
      cr.parentNode?.removeChild(cr);
    }
  }
  const makeCredit = (
    text: string,
    attrs: { justify: 'center' | 'right' | 'left'; halign: 'center' | 'right' | 'left'; fontSize: string; defaultX: string; defaultY: string; italic?: boolean; weight?: 'normal' | 'bold' }
  ) => {
    const cr = doc.createElement('credit');
    cr.setAttribute('page', '1');
    const cw = doc.createElement('credit-words');
    cw.setAttribute('default-x', attrs.defaultX);
    cw.setAttribute('default-y', attrs.defaultY);
    cw.setAttribute('justify', attrs.justify);
    cw.setAttribute('valign', 'top');
    cw.setAttribute('halign', attrs.halign);
    cw.setAttribute('font-family', 'Georgia, serif');
    cw.setAttribute('font-size', attrs.fontSize);
    if (attrs.weight) cw.setAttribute('font-weight', attrs.weight);
    if (attrs.italic) cw.setAttribute('font-style', 'italic');
    cw.textContent = text;
    cr.appendChild(cw);
    root.insertBefore(cr, insertBeforeRef);
  };

  makeCredit(cleanTitle, {
    justify: 'center',
    halign: 'center',
    fontSize: '24',
    defaultX: '595',
    defaultY: '1580',
    weight: 'bold',
  });
  if (cleanSub && cleanSub !== cleanTitle) {
    makeCredit(cleanSub, {
      justify: 'center',
      halign: 'center',
      fontSize: '13',
      defaultX: '595',
      defaultY: '1542',
      italic: true,
    });
  }
  if (cleanComposer) {
    makeCredit(cleanComposer, {
      justify: 'right',
      halign: 'right',
      fontSize: '12',
      defaultX: '1120',
      defaultY: '1512',
      italic: true,
    });
  }

  // Opening Measure-1 tempo direction (avoid duplicating existing metronome)
  const tempoBpm =
    typeof meta.tempoBpm === 'number' && Number.isFinite(meta.tempoBpm) && meta.tempoBpm >= 20 && meta.tempoBpm <= 300
      ? Math.round(meta.tempoBpm)
      : undefined;
  const tempoText = meta.tempoText?.trim() || undefined;
  const part = root.getElementsByTagName('part')[0];
  const m1 = part?.getElementsByTagName('measure')[0];
  if (m1 && (tempoBpm !== undefined || tempoText)) {
    const existingDirs = Array.from(m1.getElementsByTagName('direction'));
    const hasMet = existingDirs.some((d) => d.getElementsByTagName('metronome').length > 0);
    if (!hasMet) {
      const dir = doc.createElement('direction');
      dir.setAttribute('placement', 'above');
      if (tempoText) {
        const dtW = doc.createElement('direction-type');
        const w = doc.createElement('words');
        w.setAttribute('font-family', 'Georgia, serif');
        w.setAttribute('font-weight', 'bold');
        w.setAttribute('font-size', '11');
        w.textContent = tempoText;
        dtW.appendChild(w);
        dir.appendChild(dtW);
      }
      if (tempoBpm !== undefined) {
        const dtM = doc.createElement('direction-type');
        const met = doc.createElement('metronome');
        met.setAttribute('parentheses', 'yes');
        const bu = doc.createElement('beat-unit');
        bu.textContent = 'quarter';
        const pm = doc.createElement('per-minute');
        pm.textContent = String(tempoBpm);
        met.appendChild(bu);
        met.appendChild(pm);
        dtM.appendChild(met);
        dir.appendChild(dtM);
        const sound = doc.createElement('sound');
        sound.setAttribute('tempo', String(tempoBpm));
        dir.appendChild(sound);
      }
      const attrs = m1.getElementsByTagName('attributes')[0];
      if (attrs && attrs.nextSibling) {
        m1.insertBefore(dir, attrs.nextSibling);
      } else {
        m1.appendChild(dir);
      }
    }
  }

  return serializeXmlDoc(doc);
}

/** Generates a clean MusicXML 4.0 blank score (single-staff, grand-staff, or multi-part ensemble) ready for immediate notation editing. */
export function createBlankMusicXml(spec: BlankScoreSpec): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const divisions = 12;
  const barTicks = Math.max(
    1,
    Math.round((spec.beats * divisions * 4) / Math.max(1, spec.beatType))
  );
  const count = Math.max(4, Math.min(64, Math.round(spec.measuresCount)));
  const cleanTitle = spec.title?.trim() || 'Neues Stück';
  const cleanComposer = spec.composer?.trim() || '';
  const tempoBpm =
    typeof spec.tempoBpm === 'number' && Number.isFinite(spec.tempoBpm) && spec.tempoBpm >= 20 && spec.tempoBpm <= 300
      ? Math.round(spec.tempoBpm)
      : 100;
  const tempoText = spec.tempoText?.trim() || 'Moderato';

  const resolvedParts: BlankPartSpec[] =
    spec.parts && spec.parts.length > 0
      ? spec.parts
      : [
          {
            name: spec.instrumentName || 'Klavier',
            midiProgram: spec.midiProgram || 1,
            staves: spec.isGrandStaff
              ? ['G2', 'F4']
              : ([`${spec.clefSign}${spec.clefLine}`] as StaffClefId[]),
          },
        ];

  const lines: string[] = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<score-partwise version="4.0">',
    `  <work><work-title>${esc(cleanTitle)}</work-title></work>`,
  ];
  if (cleanComposer) {
    lines.push(
      `  <identification><creator type="composer">${esc(cleanComposer)}</creator></identification>`
    );
  }
  lines.push(
    '  <credit page="1">',
    `    <credit-words default-x="595" default-y="1580" justify="center" valign="top" halign="center" font-family="Georgia, serif" font-size="24" font-weight="bold">${esc(cleanTitle)}</credit-words>`,
    '  </credit>'
  );
  if (cleanComposer) {
    lines.push(
      '  <credit page="1">',
      `    <credit-words default-x="1120" default-y="1512" justify="right" valign="top" halign="right" font-family="Georgia, serif" font-size="12" font-style="italic">${esc(cleanComposer)}</credit-words>`,
      '  </credit>'
    );
  }

  lines.push('  <part-list>');
  const useGroup =
    resolvedParts.length > 1 && spec.groupSymbol && spec.groupSymbol !== 'none';
  if (useGroup) {
    lines.push(
      '    <part-group type="start" number="1">',
      `      <group-symbol>${spec.groupSymbol}</group-symbol>`,
      '      <group-barline>yes</group-barline>',
      '    </part-group>'
    );
  }
  resolvedParts.forEach((p, idx) => {
    const pid = `P${idx + 1}`;
    const ch = (idx % 16) + 1;
    lines.push(
      `    <score-part id="${pid}">`,
      `      <part-name>${esc(p.name)}</part-name>`,
      `      <midi-instrument id="${pid}-I1"><midi-channel>${ch}</midi-channel><midi-program>${p.midiProgram || 1}</midi-program><volume>90</volume><pan>0</pan></midi-instrument>`,
      '    </score-part>'
    );
  });
  if (useGroup) {
    lines.push('    <part-group type="stop" number="1"/>');
  }
  lines.push('  </part-list>');

  resolvedParts.forEach((p, pIdx) => {
    const pid = `P${pIdx + 1}`;
    const staves = p.staves.length > 0 ? p.staves : (['G2'] as StaffClefId[]);
    lines.push(`  <part id="${pid}">`);

    for (let m = 1; m <= count; m++) {
      lines.push(`    <measure number="${m}">`);
      if (spec.leadSheetLayout && m > 1 && (m - 1) % 4 === 0) {
        lines.push('      <print new-system="yes"/>');
      }
      if (m === 1) {
        lines.push('      <attributes>');
        lines.push(`        <divisions>${divisions}</divisions>`);
        lines.push(`        <key><fifths>${spec.keyFifths}</fifths></key>`);
        lines.push(`        <time><beats>${spec.beats}</beats><beat-type>${spec.beatType}</beat-type></time>`);
        if (staves.length > 1) {
          lines.push(`        <staves>${staves.length}</staves>`);
        }
        staves.forEach((clefId, sIdx) => {
          const sign = clefId[0] || 'G';
          const line = parseInt(clefId.slice(1), 10) || (sign === 'F' ? 4 : sign === 'C' ? 3 : 2);
          if (staves.length > 1) {
            lines.push(`        <clef number="${sIdx + 1}"><sign>${sign}</sign><line>${line}</line></clef>`);
          } else {
            lines.push(`        <clef><sign>${sign}</sign><line>${line}</line></clef>`);
          }
        });
        const firstOctChange = p.octaveChanges?.[0];
        if (typeof firstOctChange === 'number' && firstOctChange !== 0) {
          lines.push(
            `        <transpose><diatonic>0</diatonic><chromatic>0</chromatic><octave-change>${firstOctChange}</octave-change></transpose>`
          );
        }
        lines.push('      </attributes>');

        if (pIdx === 0) {
          lines.push('      <direction placement="above">');
          lines.push(
            `        <direction-type><words font-family="Georgia, serif" font-weight="bold" font-size="11">${esc(tempoText)}</words></direction-type>`
          );
          lines.push(
            `        <direction-type><metronome parentheses="yes"><beat-unit>quarter</beat-unit><per-minute>${tempoBpm}</per-minute></metronome></direction-type>`
          );
          lines.push(`        <sound tempo="${tempoBpm}"/>`);
          lines.push('      </direction>');
        }
      }

      staves.forEach((_clefId, sIdx) => {
        const staffNum = sIdx + 1;
        const voice = staffNum === 2 ? '5' : staffNum === 3 ? '9' : '1';
        if (sIdx > 0) {
          lines.push(`      <backup><duration>${barTicks}</duration></backup>`);
        }
        if (spec.slashNotation && pIdx === 0 && sIdx === 0) {
          const beatTicks = Math.max(
            1,
            Math.round((divisions * 4) / Math.max(1, spec.beatType))
          );
          const beatTypeName =
            spec.beatType === 8 ? 'eighth' : spec.beatType === 2 ? 'half' : 'quarter';
          const numBeats = Math.max(1, spec.beats);
          for (let b = 0; b < numBeats; b++) {
            lines.push(
              `      <note><pitch><step>B</step><octave>4</octave></pitch><duration>${beatTicks}</duration><voice>${voice}</voice><type>${beatTypeName}</type><stem>none</stem><notehead>slash</notehead><staff>${staffNum}</staff></note>`
            );
          }
        } else {
          lines.push(
            `      <note><rest measure="yes"/><duration>${barTicks}</duration><voice>${voice}</voice><staff>${staffNum}</staff></note>`
          );
        }
      });

      if (m === count) {
        lines.push('      <barline location="right"><bar-style>light-heavy</bar-style></barline>');
      }
      lines.push('    </measure>');
    }

    lines.push('  </part>');
  });

  lines.push('</score-partwise>');
  return lines.join('\n');
}

/**
 * In-place DOM repair for common structural MusicXML defects (orphaned `<chord/>` tags,
 * invalid/zero durations, missing `<type>`, empty expected staves, mismatched `<backup>` durations).
 * Returns `true` if the DOM was modified.
 */
export function repairBrokenMusicXmlDoc(doc: Document): boolean {
  const validTypes = new Set<string>(['whole', 'half', 'quarter', 'eighth', '16th', '32nd', '64th', '128th', 'breve', 'long']);
  let modified = false;

  const parts = Array.from(doc.getElementsByTagName('part'));
  for (const part of parts) {
    const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');
    for (let mIdx = 0; mIdx < measures.length; mIdx++) {
      const measureEl = measures[mIdx];
      const measureNumber = getMeasureNumberAttr(measureEl, mIdx);
      const { divisions, barTicks, stavesCount } = getMeasureTimeInfoDoc(doc, measureNumber, part);

      const children = Array.from(measureEl.children);

      // Pre-pass: self-heal polyphonic voice segments where spurious `<forward>` gaps push
      // a segment whose actual note/rest durations already fill `barTicks` past the barline.
      {
        const segs: Array<{ notesDur: number; forwards: Array<{ el: Element; dur: number }>; trailingBackup: Element | null }> = [];
        let curSeg = { notesDur: 0, forwards: [] as Array<{ el: Element; dur: number }>, trailingBackup: null as Element | null };
        for (const ch of children) {
          if (ch.tagName === 'note') {
            const isCh = Array.from(ch.children).some((c) => c.tagName === 'chord');
            const isGr = ch.getElementsByTagName('grace').length > 0;
            if (!isCh && !isGr) {
              curSeg.notesDur += Math.max(0, parseInt(ch.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0);
            }
          } else if (ch.tagName === 'forward') {
            const d = Math.max(0, parseInt(ch.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0);
            curSeg.forwards.push({ el: ch, dur: d });
          } else if (ch.tagName === 'backup') {
            curSeg.trailingBackup = ch;
            segs.push(curSeg);
            curSeg = { notesDur: 0, forwards: [], trailingBackup: null };
          }
        }
        segs.push(curSeg);
        for (const seg of segs) {
          const fwdSum = seg.forwards.reduce((a, f) => a + f.dur, 0);
          if (fwdSum > 0 && seg.notesDur >= barTicks && seg.notesDur + fwdSum > barTicks) {
            for (const f of seg.forwards) {
              if (f.el.parentNode === measureEl) measureEl.removeChild(f.el);
            }
            if (seg.trailingBackup) {
              const dEl = seg.trailingBackup.getElementsByTagName('duration')[0];
              if (dEl) dEl.textContent = String(barTicks);
              else seg.trailingBackup.appendChild(createTextEl(doc, 'duration', String(barTicks)));
            }
            modified = true;
          }
        }
      }

      const activeChildren = Array.from(measureEl.children);
      const seenBySv = new Map<string, boolean>();
      const prevWasRestBySv = new Map<string, boolean>();
      const staffHasAnyNote = new Set<number>();
      let curStreamTicks = 0;
      let prevNoteStaff: number | null = null;
      let prevNoteVoice: string | null = null;

      for (const ch of activeChildren) {
        if (ch.tagName === 'forward') {
          const dEl = ch.getElementsByTagName('duration')[0];
          let val = dEl ? parseInt(dEl.textContent || '', 10) : NaN;
          if (!Number.isFinite(val) || val < 0) {
            val = 0;
            if (dEl) dEl.textContent = '0';
            else ch.appendChild(createTextEl(doc, 'duration', '0'));
            modified = true;
          }
          curStreamTicks += val;
          continue;
        }
        if (ch.tagName === 'backup') {
          const dEl = ch.getElementsByTagName('duration')[0];
          const val = dEl ? parseInt(dEl.textContent || '', 10) : NaN;
          let effVal = val;
          const invalidBackup =
            !Number.isFinite(val) ||
            val <= 0 ||
            (curStreamTicks === 0 ? val > barTicks : val > Math.max(curStreamTicks, barTicks));
          if (invalidBackup) {
            effVal = Math.max(1, curStreamTicks > 0 ? curStreamTicks : barTicks);
            if (dEl) dEl.textContent = String(effVal);
            else ch.appendChild(createTextEl(doc, 'duration', String(effVal)));
            modified = true;
          }
          curStreamTicks = Math.max(0, curStreamTicks - effVal);
          // Always reset prevNoteStaff/Voice after ANY <backup> (including valid partial backups!)
          prevNoteStaff = null;
          prevNoteVoice = null;
          continue;
        }
        if (ch.tagName !== 'note') continue;

        const hasPitch = ch.getElementsByTagName('pitch').length > 0;
        const hasRest = ch.getElementsByTagName('rest').length > 0;
        const hasUnpitched = ch.getElementsByTagName('unpitched').length > 0;
        if (!hasPitch && !hasRest && !hasUnpitched) {
          const rawDur = parseInt(ch.getElementsByTagName('duration')[0]?.textContent || '0', 10);
          if (Number.isFinite(rawDur) && rawDur > 0) {
            ch.insertBefore(doc.createElement('rest'), ch.firstChild);
          } else {
            measureEl.removeChild(ch);
          }
          modified = true;
          continue;
        }

        const staff = Math.min(Math.max(1, getNoteStaff(ch)), Math.max(1, stavesCount));
        const staffEl = ch.getElementsByTagName('staff')[0];
        if (staffEl && parseInt(staffEl.textContent || '1', 10) !== staff) {
          staffEl.textContent = String(staff);
          modified = true;
        }
        const voice = getNoteVoice(ch, staff);
        const svKey = `${staff}:${voice}`;
        staffHasAnyNote.add(staff);

        // Strip orphaned <chord/> on the first note of a (staff, voice), after a rest, or on a rest
        const chordEl = Array.from(ch.children).find((c) => c.tagName === 'chord');
        let isChord = Boolean(chordEl);
        if (chordEl && (!seenBySv.get(svKey) || hasRest || prevWasRestBySv.get(svKey))) {
          ch.removeChild(chordEl);
          isChord = false;
          modified = true;
        }
        seenBySv.set(svKey, true);
        prevWasRestBySv.set(svKey, hasRest);

        // Ensure positive integer <duration> on non-grace notes
        const isGrace = ch.getElementsByTagName('grace').length > 0;
        const isFullRest =
          hasRest && ch.getElementsByTagName('rest')[0]?.getAttribute('measure') === 'yes';
        if (!isGrace) {
          const dEl = ch.getElementsByTagName('duration')[0];
          const durVal = dEl ? parseInt(dEl.textContent || '', 10) : NaN;
          if (!Number.isFinite(durVal) || durVal <= 0) {
            const typeTxt = ch.getElementsByTagName('type')[0]?.textContent?.trim() || 'quarter';
            const dots = Math.min(2, ch.getElementsByTagName('dot').length) as EditorDots;
            const safeDur = validTypes.has(typeTxt) && typeTxt !== '128th' && typeTxt !== 'breve' && typeTxt !== 'long'
              ? computeTicks(divisions, typeTxt as EditorDuration, dots)
              : Math.max(1, divisions);
            if (dEl) dEl.textContent = String(safeDur);
            else {
              ch.insertBefore(
                createTextEl(doc, 'duration', String(safeDur)),
                ch.getElementsByTagName('voice')[0] || null
              );
            }
            modified = true;
          }

          // Ensure valid <type> unless full-measure rest
          if (!isFullRest) {
            const typeEl = ch.getElementsByTagName('type')[0];
            const typeTxt = typeEl?.textContent?.trim() || '';
            if (!validTypes.has(typeTxt)) {
              const effDur = parseInt(ch.getElementsByTagName('duration')[0]?.textContent || String(divisions), 10) || divisions;
              const guessed = durationNameForTicks(effDur / Math.max(1, divisions));
              if (typeEl) typeEl.textContent = guessed;
              else {
                ch.insertBefore(
                  createTextEl(doc, 'type', guessed),
                  ch.getElementsByTagName('staff')[0] ||
                    ch.getElementsByTagName('notations')[0] ||
                    null
                );
              }
              modified = true;
            }
          }
        }

        const effDur = isGrace
          ? 0
          : parseInt(ch.getElementsByTagName('duration')[0]?.textContent || String(divisions), 10) || divisions;
        // Self-heal already-saved broken grand-staff measures where notes jump between staves without <backup>
        if (
          stavesCount > 1 &&
          !isChord &&
          !isGrace &&
          prevNoteStaff !== null &&
          staff !== prevNoteStaff &&
          curStreamTicks > 0 &&
          (voice !== prevNoteVoice || isFullRest || curStreamTicks + effDur > barTicks)
        ) {
          const backupEl = doc.createElement('backup');
          backupEl.appendChild(createTextEl(doc, 'duration', String(curStreamTicks)));
          measureEl.insertBefore(backupEl, ch);
          curStreamTicks = 0;
          modified = true;
        }
        if (!isChord && !isGrace) {
          curStreamTicks += effDur;
          prevNoteStaff = staff;
          prevNoteVoice = voice;
        }
      }

      // Fill any missing expected staff with a valid full-measure rest
      for (let st = 1; st <= stavesCount; st++) {
        if (staffHasAnyNote.has(st)) continue;
        const barlineAnchor =
          Array.from(measureEl.children).find((c) => c.tagName === 'barline' && c.getAttribute('location') === 'right') ||
          null;
        const voice = st === 2 ? '5' : st === 3 ? '9' : String(st);
        const restNote = doc.createElement('note');
        const r = doc.createElement('rest');
        r.setAttribute('measure', 'yes');
        restNote.appendChild(r);
        restNote.appendChild(createTextEl(doc, 'duration', String(barTicks)));
        restNote.appendChild(createTextEl(doc, 'voice', voice));
        restNote.appendChild(createTextEl(doc, 'staff', String(st)));

        if (st === 1 && staffHasAnyNote.size > 0) {
          const firstNoteAnchor =
            Array.from(measureEl.children).find((c) => c.tagName === 'note') || barlineAnchor;
          measureEl.insertBefore(restNote, firstNoteAnchor);
          const backupEl = doc.createElement('backup');
          backupEl.appendChild(createTextEl(doc, 'duration', String(barTicks)));
          measureEl.insertBefore(backupEl, firstNoteAnchor);
        } else if (st === 1) {
          measureEl.insertBefore(restNote, barlineAnchor);
          curStreamTicks = barTicks;
        } else {
          const backupEl = doc.createElement('backup');
          backupEl.appendChild(
            createTextEl(doc, 'duration', String(Math.max(1, curStreamTicks > 0 ? curStreamTicks : barTicks)))
          );
          measureEl.insertBefore(backupEl, barlineAnchor);
          measureEl.insertBefore(restNote, barlineAnchor);
          curStreamTicks = barTicks;
        }
        modified = true;
      }
    }
  }

  return modified;
}

/**
 * Repairs common structural MusicXML defects (orphaned `<chord/>` tags, invalid/zero durations,
 * missing `<type>`, empty expected staves, mismatched `<backup>` durations) so the score can
 * always be loaded and edited without becoming unrecoverable.
 */
export function repairBrokenMusicXml(xml: string): string {
  if (!xml || !xml.trim()) return xml;
  const cleaned = xml.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  const doc = parseXmlDoc(cleaned);
  if (!doc) return xml;
  const modified = repairBrokenMusicXmlDoc(doc) || cleaned !== xml;
  return modified ? serializeXmlDoc(doc) : xml;
}

export interface NoteClipItem {
  isRest: boolean;
  durationType: EditorDuration;
  dots: EditorDots;
  isTriplet: boolean;
  notes: Array<{
    step: string;
    octave: number;
    alter: EditorAccidental;
  }>;
}

/**
 * Extracts a chronological clip of notes, chords, and rests from `targets`
 * for rapid Clone-Stamp pasting across measures and staves.
 */
export function extractNoteClip(xml: string, targets: NoteTarget[]): NoteClipItem[] {
  if (!targets.length) return [];
  const doc = parseXmlDoc(xml);
  if (!doc) return [];

  const byMeasure = new Map<number, Set<number>>();
  for (const tgt of targets) {
    let set = byMeasure.get(tgt.measureNumber);
    if (!set) {
      set = new Set<number>();
      byMeasure.set(tgt.measureNumber, set);
    }
    set.add(tgt.noteIndex);
  }

  const clip: NoteClipItem[] = [];
  const sortedMeasures = Array.from(byMeasure.keys()).sort((a, b) => a - b);

  for (const mNum of sortedMeasures) {
    const idxSet = byMeasure.get(mNum)!;
    const slots = getMeasureNoteSlots(xml, mNum);
    const seenRoots = new Set<number>();

    const targetedSlots = slots
      .filter((s) => idxSet.has(s.noteIndex))
      .sort((a, b) => a.noteIndex - b.noteIndex);

    for (const s of targetedSlots) {
      if (seenRoots.has(s.chordRootNoteIndex)) continue;
      seenRoots.add(s.chordRootNoteIndex);

      if (s.isRest) {
        clip.push({
          isRest: true,
          durationType: s.durationType ?? 'quarter',
          dots: (s.dots ?? 0) as EditorDots,
          isTriplet: Boolean(s.hasTuplet),
          notes: [],
        });
        continue;
      }

      const groupMembers = slots
        .filter((m) => m.chordRootNoteIndex === s.chordRootNoteIndex && !m.isRest && m.step && m.octave !== undefined)
        .filter((m) => idxSet.has(m.noteIndex) || idxSet.has(s.chordRootNoteIndex))
        .map((m) => ({
          step: m.step as string,
          octave: m.octave as number,
          alter: (m.alter ?? null) as EditorAccidental,
        }));

      if (groupMembers.length > 0) {
        clip.push({
          isRest: false,
          durationType: s.durationType ?? 'quarter',
          dots: (s.dots ?? 0) as EditorDots,
          isTriplet: Boolean(s.hasTuplet),
          notes: groupMembers,
        });
      }
    }
  }

  return clip;
}

/**
 * Stamps a previously extracted `NoteClipItem[]` sequentially into `(measureNumber, staff)`,
 * preserving chords, rests, durations, dots, and triplets while respecting measure normalization.
 */
export function pasteNoteClipIntoMeasure(
  xml: string,
  measureNumber: number,
  staff: number,
  clip: NoteClipItem[]
): string {
  if (!clip.length) return xml;
  let nextXml = xml;

  for (const item of clip) {
    if (item.isRest) {
      nextXml = insertNoteSmart(nextXml, measureNumber, {
        staff,
        step: 'B',
        octave: staff === 2 ? 3 : 4,
        alter: null,
        durationType: item.durationType,
        dots: item.dots,
        isRest: true,
        isTriplet: item.isTriplet,
        placementKind: 'single',
      });
      continue;
    }

    const beforeSlots = getMeasureNoteSlots(nextXml, measureNumber);
    let chordAnchorIdx: number | undefined;
    item.notes.forEach((n, idx) => {
      const useChord = idx > 0 && chordAnchorIdx !== undefined;
      nextXml = insertNoteSmart(nextXml, measureNumber, {
        staff,
        step: n.step,
        octave: n.octave,
        alter: n.alter,
        durationType: item.durationType,
        dots: item.dots,
        isRest: false,
        isTriplet: item.isTriplet,
        placementKind: useChord ? 'chord' : 'single',
        chordTargetNoteIndex: useChord ? chordAnchorIdx : undefined,
      });
      if (idx === 0) {
        const afterSlots = getMeasureNoteSlots(nextXml, measureNumber);
        const inserted = afterSlots.find(
          (s) =>
            !s.isRest &&
            s.staff === staff &&
            s.step === n.step &&
            s.octave === n.octave &&
            (s.noteIndex >= beforeSlots.length ||
              beforeSlots[s.noteIndex]?.isRest ||
              beforeSlots[s.noteIndex]?.step !== n.step ||
              beforeSlots[s.noteIndex]?.octave !== n.octave)
        );
        if (inserted) chordAnchorIdx = inserted.noteIndex;
      }
    });
  }

  return nextXml;
}

/**
 * Pastes a `NoteClipItem[]` into `(measureNumber, staff)` and returns BOTH the updated XML
 * and the exact `NoteTarget[]` of all newly inserted notes so the UI can keep them selected
 * immediately for transposition, duration changes, or shifting.
 */
export function pasteNoteClipWithTargets(
  xml: string,
  measureNumber: number,
  staff: number,
  clip: NoteClipItem[]
): { xml: string; targets: NoteTarget[] } {
  if (!clip.length) return { xml, targets: [] };
  let nextXml = xml;
  const targets: NoteTarget[] = [];

  for (const item of clip) {
    if (item.isRest) {
      const before = getMeasureNoteSlots(nextXml, measureNumber);
      nextXml = insertNoteSmart(nextXml, measureNumber, {
        staff,
        step: 'B',
        octave: staff === 2 ? 3 : 4,
        alter: null,
        durationType: item.durationType,
        dots: item.dots,
        isRest: true,
        isTriplet: item.isTriplet,
        placementKind: 'single',
      });
      const after = getMeasureNoteSlots(nextXml, measureNumber);
      const added = after.find(
        (s) => s.staff === staff && s.isRest && s.noteIndex >= before.length
      );
      if (added) targets.push({ measureNumber, noteIndex: added.noteIndex });
      continue;
    }

    const beforeSlots = getMeasureNoteSlots(nextXml, measureNumber);
    let chordAnchorIdx: number | undefined;
    item.notes.forEach((n, idx) => {
      const useChord = idx > 0 && chordAnchorIdx !== undefined;
      nextXml = insertNoteSmart(nextXml, measureNumber, {
        staff,
        step: n.step,
        octave: n.octave,
        alter: n.alter,
        durationType: item.durationType,
        dots: item.dots,
        isRest: false,
        isTriplet: item.isTriplet,
        placementKind: useChord ? 'chord' : 'single',
        chordTargetNoteIndex: useChord ? chordAnchorIdx : undefined,
      });
      const afterSlots = getMeasureNoteSlots(nextXml, measureNumber);
      const inserted = afterSlots.find(
        (s) =>
          !s.isRest &&
          s.staff === staff &&
          s.step === n.step &&
          s.octave === n.octave &&
          (s.noteIndex >= beforeSlots.length ||
            beforeSlots[s.noteIndex]?.isRest ||
            beforeSlots[s.noteIndex]?.step !== n.step ||
            beforeSlots[s.noteIndex]?.octave !== n.octave) &&
          !targets.some((t) => t.measureNumber === measureNumber && t.noteIndex === s.noteIndex)
      );
      if (inserted) {
        targets.push({ measureNumber, noteIndex: inserted.noteIndex });
        if (idx === 0) chordAnchorIdx = inserted.noteIndex;
      }
    });
  }

  return { xml: nextXml, targets };
}

/**
 * Granularly removes only a note's augmentation dot(s) or explicit accidental (reverting alter
 * to the active key signature / measure context) without deleting the note itself.
 */
export function eraseNoteModifier(
  xml: string,
  target: NoteTarget,
  modifier: 'dot' | 'accidental'
): string {
  if (modifier === 'dot') {
    return batchModifyNotes(xml, [target], { dots: 0 });
  }
  return batchModifyNotes(xml, [target], { alter: null });
}

// ============================================================================
// Lead Sheets: Chord Symbols (<harmony>), Form Marks (<rehearsal>), Lyrics
// ============================================================================

export interface ParsedChordSymbol {
  rootStep: string;
  rootAlter: number;
  kind: string;
  kindText: string;
  bassStep?: string;
  bassAlter?: number;
  degrees: Array<{ value: number; alter: number; type: 'add' | 'alter' | 'subtract' }>;
  displayText: string;
}

export interface MeasureHarmonyInfo {
  measureNumber: number;
  beatOffset: number;
  displayText: string;
  parsed: ParsedChordSymbol;
}

export interface ChordBuilderParts {
  root: string;
  acc: '' | '#' | 'b';
  triad: '' | 'm' | 'dim' | 'aug' | 'sus2' | 'sus4' | '5';
  ext: '' | '6' | '6/9' | '7' | 'maj7' | '9' | 'maj9' | '11' | 'maj11' | '13' | 'maj13' | 'add9' | 'add11';
  alts: string[];
  bassRoot: string;
  bassAcc: '' | '#' | 'b';
}

/** Composes a classic music-book chord symbol string from modular builder parts. */
export function composeChordSymbol(parts: ChordBuilderParts): string {
  const rootAcc = parts.acc === '#' ? '♯' : parts.acc === 'b' ? '♭' : '';
  let body = `${parts.root}${rootAcc}`;

  const triad = parts.triad;
  const ext = parts.ext;

  if (triad === 'dim' && ext === '7') {
    body += '°7';
  } else if (triad === 'dim' && !ext) {
    body += '°';
  } else if (triad === 'm' && ext === 'maj7') {
    body += 'mΔ7';
  } else if (triad === 'm' && ext === 'maj9') {
    body += 'mΔ9';
  } else if (triad === 'm' && ext === 'maj11') {
    body += 'mΔ11';
  } else if (triad === 'm' && ext === 'maj13') {
    body += 'mΔ13';
  } else if (triad === 'm' && ext === '7' && parts.alts.length === 1 && parts.alts[0] === 'b5') {
    body += 'ø7';
  } else if (triad === 'sus4' && (ext === '7' || ext === '9' || ext === '13')) {
    body += `${ext}sus4`;
  } else if (triad === 'sus2' && ext === '7') {
    body += '7sus2';
  } else {
    const triadDisp =
      triad === 'dim' ? '°' : triad === 'aug' ? '+' : triad;
    const extDisp =
      ext === 'maj7'
        ? 'Δ7'
        : ext === 'maj9'
          ? 'Δ9'
          : ext === 'maj11'
            ? 'Δ11'
            : ext === 'maj13'
              ? 'Δ13'
              : ext;
    body += `${triadDisp}${extDisp}`;
  }

  const suppressB5 = triad === 'm' && ext === '7' && parts.alts.length === 1 && parts.alts[0] === 'b5';
  const filteredAlts = suppressB5 ? [] : parts.alts;
  if (filteredAlts.length > 0) {
    const prettyAlts = filteredAlts.map((a) => a.replace(/#/g, '♯').replace(/b/g, '♭'));
    body += `(${prettyAlts.join(',')})`;
  }

  if (parts.bassRoot) {
    const bAcc = parts.bassAcc === '#' ? '♯' : parts.bassAcc === 'b' ? '♭' : '';
    body += `/${parts.bassRoot}${bAcc}`;
  }
  return body;
}

export function parseChordSymbolText(raw: string): ParsedChordSymbol | null {
  const cleaned = raw
    .trim()
    .replace(/♯/g, '#')
    .replace(/♭/g, 'b')
    .replace(/Δ|△/g, 'maj')
    .replace(/ø7?/g, 'm7b5')
    .replace(/°/g, 'dim')
    .replace(/\s+/g, '');
  if (!cleaned || cleaned.length > 32) return null;

  // Split optional slash bass (ignore `6/9`!)
  let mainPart = cleaned;
  let bassPart: string | undefined;
  const slashMatch = cleaned.match(/^(.+)\/([A-Ga-g][#b]?)$/);
  if (slashMatch) {
    mainPart = slashMatch[1];
    bassPart = slashMatch[2];
  }
  if (!mainPart) return null;
  const rm = mainPart.match(/^([A-Ga-g])([#b]?)(.*)$/);
  if (!rm) return null;

  const rootStep = rm[1].toUpperCase();
  const rootAlter = rm[2] === '#' ? 1 : rm[2] === 'b' ? -1 : 0;
  let qRaw = rm[3];

  // Extract combinable alterations from parentheses or trailing alteration tokens
  const extractedAlts: string[] = [];
  qRaw = qRaw.replace(/\(([^)]+)\)/g, (_, inner: string) => {
    inner.split(/[,/]+/).forEach((tok) => {
      const t = tok.trim();
      if (t) extractedAlts.push(t);
    });
    return '';
  });

  // Extract trailing chained alterations like b5, #5, b9, #9, #11, b13, alt
  const altTailRe = /(b5|#5|b9|#9|#11|b13|alt|add9|add11)$/i;
  let guard = 0;
  while (guard < 6 && qRaw.length > 0) {
    const low = qRaw.toLowerCase();
    // Preserve standalone add9 / add11 / m7b5 when they are the entire quality
    if (low === 'add9' || low === 'add11' || low === 'm7b5' || low === 'min7b5' || low === '-7b5') break;
    const am = qRaw.match(altTailRe);
    if (!am) break;
    const prefix = qRaw.slice(0, qRaw.length - am[1].length);
    if (prefix === '' || /^(m|min|-|dim|aug|\+)$/i.test(prefix)) {
      if (am[1].toLowerCase() === 'add9' || am[1].toLowerCase() === 'add11') break;
    }
    extractedAlts.unshift(am[1]);
    qRaw = prefix;
    guard++;
  }

  const qLow = qRaw.toLowerCase();

  let kind = 'major';
  let kindText = qRaw;

  const kindMap: Record<string, [string, string]> = {
    '': ['major', ''],
    maj: ['major', ''],
    major: ['major', ''],
    m: ['minor', 'm'],
    min: ['minor', 'm'],
    '-': ['minor', 'm'],
    '7': ['dominant', '7'],
    maj7: ['major-seventh', 'Δ7'],
    ma7: ['major-seventh', 'Δ7'],
    m7: ['minor-seventh', 'm7'],
    min7: ['minor-seventh', 'm7'],
    '-7': ['minor-seventh', 'm7'],
    mmaj7: ['major-minor', 'mΔ7'],
    mmaj9: ['major-minor', 'mΔ9'],
    mmaj11: ['major-minor', 'mΔ11'],
    mmaj13: ['major-minor', 'mΔ13'],
    dim: ['diminished', '°'],
    dim7: ['diminished-seventh', '°7'],
    m7b5: ['half-diminished', 'ø7'],
    min7b5: ['half-diminished', 'ø7'],
    '-7b5': ['half-diminished', 'ø7'],
    aug: ['augmented', '+'],
    '+': ['augmented', '+'],
    aug7: ['augmented-seventh', '+7'],
    '+7': ['augmented-seventh', '+7'],
    sus4: ['suspended-fourth', 'sus4'],
    sus: ['suspended-fourth', 'sus4'],
    sus2: ['suspended-second', 'sus2'],
    '7sus4': ['dominant', '7sus4'],
    '9sus4': ['dominant-ninth', '9sus4'],
    '13sus4': ['dominant-13th', '13sus4'],
    '7sus2': ['dominant', '7sus2'],
    '6': ['major-sixth', '6'],
    m6: ['minor-sixth', 'm6'],
    '6/9': ['major-sixth', '6/9'],
    '69': ['major-sixth', '6/9'],
    'm6/9': ['minor-sixth', 'm6/9'],
    '9': ['dominant-ninth', '9'],
    maj9: ['major-ninth', 'Δ9'],
    m9: ['minor-ninth', 'm9'],
    min9: ['minor-ninth', 'm9'],
    '-9': ['minor-ninth', 'm9'],
    add9: ['major', 'add9'],
    madd9: ['minor', 'm(add9)'],
    add11: ['major', 'add11'],
    madd11: ['minor', 'm(add11)'],
    '11': ['dominant-11th', '11'],
    maj11: ['major-11th', 'Δ11'],
    m11: ['minor-11th', 'm11'],
    min11: ['minor-11th', 'm11'],
    '-11': ['minor-11th', 'm11'],
    '13': ['dominant-13th', '13'],
    maj13: ['major-13th', 'Δ13'],
    m13: ['minor-13th', 'm13'],
    min13: ['minor-13th', 'm13'],
    '-13': ['minor-13th', 'm13'],
    '5': ['power', '5'],
  };

  if (kindMap[qLow]) {
    [kind, kindText] = kindMap[qLow];
  } else {
    return null;
  }

  let bassStep: string | undefined;
  let bassAlter: number | undefined;
  if (bassPart !== undefined) {
    const bm = bassPart.match(/^([A-Ga-g])([#b]?)$/);
    if (!bm) return null;
    bassStep = bm[1].toUpperCase();
    bassAlter = bm[2] === '#' ? 1 : bm[2] === 'b' ? -1 : 0;
  }

  const degrees: ParsedChordSymbol['degrees'] = [];
  if (qLow === 'add9' || qLow === 'madd9') degrees.push({ value: 9, alter: 0, type: 'add' });
  if (qLow === 'add11' || qLow === 'madd11') degrees.push({ value: 11, alter: 0, type: 'add' });
  if (qLow === '6/9' || qLow === '69' || qLow === 'm6/9') {
    degrees.push({ value: 9, alter: 0, type: 'add' });
  }
  const prettyAlts: string[] = [];
  for (const a of extractedAlts) {
    const al = a.toLowerCase();
    if (al === 'b5') degrees.push({ value: 5, alter: -1, type: 'alter' });
    else if (al === '#5') degrees.push({ value: 5, alter: 1, type: 'alter' });
    else if (al === 'b9') degrees.push({ value: 9, alter: -1, type: 'alter' });
    else if (al === '#9') degrees.push({ value: 9, alter: 1, type: 'alter' });
    else if (al === '#11') degrees.push({ value: 11, alter: 1, type: 'alter' });
    else if (al === 'b13') degrees.push({ value: 13, alter: -1, type: 'alter' });
    else if (al === 'add9') degrees.push({ value: 9, alter: 0, type: 'add' });
    else if (al === 'add11') degrees.push({ value: 11, alter: 0, type: 'add' });
    else if (al === 'alt') {
      degrees.push({ value: 5, alter: -1, type: 'alter' });
      degrees.push({ value: 9, alter: -1, type: 'alter' });
    }
    prettyAlts.push(a.replace(/#/g, '♯').replace(/b/g, '♭'));
  }

  if (prettyAlts.length > 0) {
    kindText = `${kindText}(${prettyAlts.join(',')})`;
  }

  const rootAcc = rootAlter === 1 ? '♯' : rootAlter === -1 ? '♭' : '';
  const bassTxt = bassStep
    ? `/${bassStep}${bassAlter === 1 ? '♯' : bassAlter === -1 ? '♭' : ''}`
    : '';
  const displayText = `${rootStep}${rootAcc}${kindText}${bassTxt}`;

  return {
    rootStep,
    rootAlter,
    kind,
    kindText,
    bassStep,
    bassAlter,
    degrees,
    displayText,
  };
}

export function formatParsedChordSymbol(parsed: ParsedChordSymbol): string {
  return parsed.displayText;
}

function parseHarmonyEl(el: Element): ParsedChordSymbol | null {
  const rootStep = el.getElementsByTagName('root-step')[0]?.textContent?.trim().toUpperCase();
  if (!rootStep) return null;
  const rootAlter = parseInt(el.getElementsByTagName('root-alter')[0]?.textContent || '0', 10) || 0;
  const kindEl = el.getElementsByTagName('kind')[0];
  const kind = kindEl?.textContent?.trim() || 'major';
  const kindAttr = kindEl?.getAttribute('text');
  const fallbackKindText: Record<string, string> = {
    major: '',
    minor: 'm',
    dominant: '7',
    'major-seventh': 'maj7',
    'minor-seventh': 'm7',
    diminished: 'dim',
    'diminished-seventh': 'dim7',
    'half-diminished': 'm7b5',
    augmented: 'aug',
    'augmented-seventh': 'aug7',
    'suspended-fourth': 'sus4',
    'suspended-second': 'sus2',
    'major-sixth': '6',
    'minor-sixth': 'm6',
    'dominant-ninth': '9',
    'major-ninth': 'maj9',
    'minor-ninth': 'm9',
    'dominant-11th': '11',
    'minor-11th': 'm11',
    'dominant-13th': '13',
    power: '5',
  };
  const kindText = kindAttr !== null && kindAttr !== undefined ? kindAttr : (fallbackKindText[kind] ?? '');
  const bassStep = el.getElementsByTagName('bass-step')[0]?.textContent?.trim().toUpperCase() || undefined;
  const bassAlter = bassStep
    ? parseInt(el.getElementsByTagName('bass-alter')[0]?.textContent || '0', 10) || 0
    : undefined;
  const rootAcc = rootAlter === 1 ? '#' : rootAlter === -1 ? 'b' : '';
  const bassTxt = bassStep
    ? `/${bassStep}${bassAlter === 1 ? '#' : bassAlter === -1 ? 'b' : ''}`
    : '';
  return {
    rootStep,
    rootAlter,
    kind,
    kindText,
    bassStep,
    bassAlter,
    degrees: [],
    displayText: `${rootStep}${rootAcc}${kindText}${bassTxt}`,
  };
}

function createHarmonyElement(doc: Document, parsed: ParsedChordSymbol, staff = 1): Element {
  const h = doc.createElement('harmony');
  h.setAttribute('placement', 'above');
  const root = doc.createElement('root');
  root.appendChild(createTextEl(doc, 'root-step', parsed.rootStep));
  if (parsed.rootAlter !== 0) {
    root.appendChild(createTextEl(doc, 'root-alter', String(parsed.rootAlter)));
  }
  h.appendChild(root);
  const kindEl = createTextEl(doc, 'kind', parsed.kind);
  if (parsed.kindText) kindEl.setAttribute('text', parsed.kindText);
  h.appendChild(kindEl);
  if (parsed.bassStep) {
    const bass = doc.createElement('bass');
    bass.appendChild(createTextEl(doc, 'bass-step', parsed.bassStep));
    if (parsed.bassAlter) {
      bass.appendChild(createTextEl(doc, 'bass-alter', String(parsed.bassAlter)));
    }
    h.appendChild(bass);
  }
  for (const d of parsed.degrees) {
    const deg = doc.createElement('degree');
    deg.appendChild(createTextEl(doc, 'degree-value', String(d.value)));
    deg.appendChild(createTextEl(doc, 'degree-alter', String(d.alter)));
    deg.appendChild(createTextEl(doc, 'degree-type', d.type));
    h.appendChild(deg);
  }
  if (staff > 1) {
    h.appendChild(createTextEl(doc, 'staff', String(staff)));
  }
  return h;
}

export function getMeasureHarmonies(xml: string, measureNumber: number): MeasureHarmonyInfo[] {
  const doc = parseXmlDoc(xml);
  if (!doc) return [];
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return [];
  const { divisions } = getMeasureTimeInfoDoc(doc, measureNumber);
  const result: MeasureHarmonyInfo[] = [];
  let cursorTicks = 0;
  for (const ch of Array.from(measureEl.children)) {
    if (ch.tagName === 'harmony') {
      const parsed = parseHarmonyEl(ch);
      if (parsed) {
        const offEl = ch.getElementsByTagName('offset')[0];
        const offTicks = offEl ? parseInt(offEl.textContent || '0', 10) || 0 : 0;
        result.push({
          measureNumber,
          beatOffset: (cursorTicks + offTicks) / Math.max(1, divisions),
          displayText: parsed.displayText,
          parsed,
        });
      }
    } else if (ch.tagName === 'note') {
      const isChord = Array.from(ch.children).some((c) => c.tagName === 'chord');
      const isGrace = ch.getElementsByTagName('grace').length > 0;
      if (!isChord && !isGrace) {
        cursorTicks += parseInt(ch.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
      }
    } else if (ch.tagName === 'backup') {
      cursorTicks = Math.max(
        0,
        cursorTicks - (parseInt(ch.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0)
      );
    } else if (ch.tagName === 'forward') {
      cursorTicks += parseInt(ch.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
    }
  }
  return result;
}

/** Returns unique chord display labels across the entire score in first-appearance order. */
export function getAllScoreHarmonies(xml: string): string[] {
  const doc = parseXmlDoc(xml);
  if (!doc) return [];
  const seen = new Set<string>();
  const ordered: string[] = [];
  const harmonyEls = Array.from(doc.getElementsByTagName('harmony'));
  for (const h of harmonyEls) {
    const p = parseHarmonyEl(h);
    if (p && !seen.has(p.displayText)) {
      seen.add(p.displayText);
      ordered.push(p.displayText);
    }
  }
  return ordered;
}

export function upsertHarmonyInMeasure(
  xml: string,
  measureNumber: number,
  beatOffset: number,
  chordText: string,
  staff = 1
): string {
  const parsed = parseChordSymbolText(chordText);
  if (!parsed) return xml;
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;
  const { divisions } = getMeasureTimeInfoDoc(doc, measureNumber);
  const targetTicks = Math.max(0, Math.round(beatOffset * divisions));

  // Remove any existing <harmony> within 0.1 beats of target
  let scanTicks = 0;
  for (const ch of Array.from(measureEl.children)) {
    if (ch.tagName === 'harmony') {
      const offTicks = parseInt(ch.getElementsByTagName('offset')[0]?.textContent || '0', 10) || 0;
      const hBeat = (scanTicks + offTicks) / Math.max(1, divisions);
      if (Math.abs(hBeat - beatOffset) < 0.15) {
        measureEl.removeChild(ch);
      }
    } else if (ch.tagName === 'note') {
      const isChord = Array.from(ch.children).some((c) => c.tagName === 'chord');
      const isGrace = ch.getElementsByTagName('grace').length > 0;
      if (!isChord && !isGrace) {
        scanTicks += parseInt(ch.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
      }
    } else if (ch.tagName === 'backup') {
      scanTicks = Math.max(
        0,
        scanTicks - (parseInt(ch.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0)
      );
    } else if (ch.tagName === 'forward') {
      scanTicks += parseInt(ch.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
    }
  }

  const hEl = createHarmonyElement(doc, parsed, staff);
  let curTicks = 0;
  let anchor: ChildNode | null = null;
  for (const ch of Array.from(measureEl.children)) {
    if (ch.tagName === 'backup' || ch.tagName === 'barline') {
      anchor = ch;
      break;
    }
    if (ch.tagName === 'note') {
      const isChord = Array.from(ch.children).some((c) => c.tagName === 'chord');
      const isGrace = ch.getElementsByTagName('grace').length > 0;
      if (!isChord && !isGrace && curTicks >= targetTicks) {
        anchor = ch;
        break;
      }
      if (!isChord && !isGrace) {
        curTicks += parseInt(ch.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
      }
    }
  }
  if (curTicks < targetTicks) {
    hEl.appendChild(createTextEl(doc, 'offset', String(targetTicks - curTicks)));
  }
  if (anchor) measureEl.insertBefore(hEl, anchor);
  else measureEl.appendChild(hEl);
  return serializeXmlDoc(doc);
}

export function deleteHarmonyInMeasure(
  xml: string,
  measureNumber: number,
  beatOffset: number
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;
  const { divisions } = getMeasureTimeInfoDoc(doc, measureNumber);
  let scanTicks = 0;
  let changed = false;
  for (const ch of Array.from(measureEl.children)) {
    if (ch.tagName === 'harmony') {
      const offTicks = parseInt(ch.getElementsByTagName('offset')[0]?.textContent || '0', 10) || 0;
      const hBeat = (scanTicks + offTicks) / Math.max(1, divisions);
      if (Math.abs(hBeat - beatOffset) < 0.25) {
        measureEl.removeChild(ch);
        changed = true;
      }
    } else if (ch.tagName === 'note') {
      const isChord = Array.from(ch.children).some((c) => c.tagName === 'chord');
      const isGrace = ch.getElementsByTagName('grace').length > 0;
      if (!isChord && !isGrace) {
        scanTicks += parseInt(ch.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
      }
    } else if (ch.tagName === 'backup') {
      scanTicks = Math.max(
        0,
        scanTicks - (parseInt(ch.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0)
      );
    } else if (ch.tagName === 'forward') {
      scanTicks += parseInt(ch.getElementsByTagName('duration')[0]?.textContent || '0', 10) || 0;
    }
  }
  return changed ? serializeXmlDoc(doc) : xml;
}

// ---- Form / Rehearsal Marks (<rehearsal>) ----

export function getMeasureRehearsalMark(xml: string, measureNumber: number): string | null {
  const doc = parseXmlDoc(xml);
  if (!doc) return null;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return null;
  const el = measureEl.getElementsByTagName('rehearsal')[0];
  return el?.textContent?.trim() || null;
}

export function setMeasureRehearsalMark(
  xml: string,
  measureNumber: number,
  label: string | null
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;

  // Remove existing rehearsal directions
  for (const dir of Array.from(measureEl.children).filter((c) => c.tagName === 'direction')) {
    if (dir.getElementsByTagName('rehearsal').length > 0) {
      measureEl.removeChild(dir);
    }
  }

  const clean = label?.trim() || '';
  if (clean) {
    const dir = doc.createElement('direction');
    dir.setAttribute('placement', 'above');
    const dt = doc.createElement('direction-type');
    const reh = createTextEl(doc, 'rehearsal', clean);
    reh.setAttribute('enclosure', 'rectangle');
    dt.appendChild(reh);
    dir.appendChild(dt);
    const firstNote = Array.from(measureEl.children).find((c) => c.tagName === 'note') || null;
    measureEl.insertBefore(dir, firstNote);
  }
  return serializeXmlDoc(doc);
}

// ---- Lyrics (<lyric number="1..4">) ----

export interface NoteLyricInfo {
  verse: number;
  text: string;
  syllabic: 'single' | 'begin' | 'middle' | 'end';
  extend: boolean;
}

export function getNoteLyric(
  xml: string,
  measureNumber: number,
  noteIndex: number,
  verse = 1
): NoteLyricInfo | null {
  const doc = parseXmlDoc(xml);
  if (!doc) return null;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return null;
  const notes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  const noteEl = notes[noteIndex];
  if (!noteEl) return null;
  const lyr = Array.from(noteEl.children).find(
    (c) => c.tagName === 'lyric' && (parseInt(c.getAttribute('number') || '1', 10) || 1) === verse
  );
  if (!lyr) return null;
  const txt = lyr.getElementsByTagName('text')[0]?.textContent || '';
  const syl = (lyr.getElementsByTagName('syllabic')[0]?.textContent?.trim() || 'single') as
    | 'single'
    | 'begin'
    | 'middle'
    | 'end';
  const extend = lyr.getElementsByTagName('extend').length > 0;
  return { verse, text: txt, syllabic: syl, extend };
}

export function setNoteLyric(
  xml: string,
  measureNumber: number,
  noteIndex: number,
  verse: number,
  text: string,
  syllabic: 'single' | 'begin' | 'middle' | 'end' = 'single',
  extend = false
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return xml;
  const notes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  const noteEl = notes[noteIndex];
  if (!noteEl || isRestNoteEl(noteEl)) return xml;

  const existing = Array.from(noteEl.children).find(
    (c) => c.tagName === 'lyric' && (parseInt(c.getAttribute('number') || '1', 10) || 1) === verse
  );
  if (existing) noteEl.removeChild(existing);

  const clean = text.trim();
  if (clean || extend) {
    const lyr = doc.createElement('lyric');
    lyr.setAttribute('number', String(Math.max(1, Math.min(4, verse))));
    if (clean) {
      lyr.appendChild(createTextEl(doc, 'syllabic', syllabic));
      lyr.appendChild(createTextEl(doc, 'text', clean));
    }
    if (extend) {
      lyr.appendChild(doc.createElement('extend'));
    }
    noteEl.appendChild(lyr);
  }
  return serializeXmlDoc(doc);
}

/** Finds the previous (`-1`) or next (`+1`) singable pitched note root (skips rests, chord notes, tied stops). */
export function findAdjacentSingableNote(
  xml: string,
  target: NoteTarget,
  direction: 1 | -1
): NoteTarget | null {
  const doc = parseXmlDoc(xml);
  if (!doc) return null;
  const part = doc.getElementsByTagName('part')[0];
  if (!part) return null;
  const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');
  const list: NoteTarget[] = [];
  measures.forEach((m, mIdx) => {
    const mNum = getMeasureNumberAttr(m, mIdx);
    const notes = Array.from(m.children).filter((c) => c.tagName === 'note');
    notes.forEach((n, nIdx) => {
      if (isRestNoteEl(n)) return;
      if (Array.from(n.children).some((c) => c.tagName === 'chord')) return;
      if (getNoteStaff(n) !== 1) return;
      const ties = Array.from(n.getElementsByTagName('tie'));
      const isTieStopOnly =
        ties.some((t) => t.getAttribute('type') === 'stop') &&
        !ties.some((t) => t.getAttribute('type') === 'start');
      if (isTieStopOnly) return;
      list.push({ measureNumber: mNum, noteIndex: nIdx });
    });
  });
  const curIdx = list.findIndex(
    (t) => t.measureNumber === target.measureNumber && t.noteIndex === target.noteIndex
  );
  if (curIdx < 0) {
    return list[0] ?? null;
  }
  const nextIdx = curIdx + direction;
  return nextIdx >= 0 && nextIdx < list.length ? list[nextIdx] : null;
}

// ============================================================================
// Measure Copy / Paste / Duplicate
// ============================================================================

export function copyMeasureXml(xml: string, measureNumber: number): string | null {
  const doc = parseXmlDoc(xml);
  if (!doc) return null;
  const measureEl = findMeasureEl(doc, measureNumber);
  if (!measureEl) return null;
  return new XMLSerializer().serializeToString(measureEl);
}

function stripOpeningMeasureHeaders(measureEl: Element): void {
  for (const ch of Array.from(measureEl.children)) {
    if (ch.tagName === 'print') {
      measureEl.removeChild(ch);
    } else if (ch.tagName === 'attributes') {
      for (const sub of Array.from(ch.children)) {
        if (['divisions', 'key', 'time', 'staves', 'clef'].includes(sub.tagName)) {
          ch.removeChild(sub);
        }
      }
      if (ch.children.length === 0) measureEl.removeChild(ch);
    }
  }
}

export function pasteMeasureAt(
  xml: string,
  targetMeasureNumber: number,
  copiedMeasureXml: string
): string {
  const doc = parseXmlDoc(xml);
  const clipDoc = parseXmlDoc(copiedMeasureXml);
  if (!doc || !clipDoc) return xml;
  const target = findMeasureEl(doc, targetMeasureNumber);
  const srcMeasure = clipDoc.documentElement;
  if (!target || !srcMeasure) return xml;

  const imported = doc.importNode(srcMeasure, true) as Element;
  if (targetMeasureNumber > 1) {
    stripOpeningMeasureHeaders(imported);
  }
  // Keep target's opening attributes if target is measure 1
  const keepAttrs =
    targetMeasureNumber === 1
      ? Array.from(target.children).filter((c) => c.tagName === 'attributes')
      : [];
  while (target.firstChild) target.removeChild(target.firstChild);
  keepAttrs.forEach((a) => target.appendChild(a));
  Array.from(imported.children).forEach((ch) => {
    if (targetMeasureNumber === 1 && ch.tagName === 'attributes') return;
    target.appendChild(ch);
  });
  return serializeXmlDoc(doc);
}

export function duplicateMeasureAfter(xml: string, measureNumber: number): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const part = doc.getElementsByTagName('part')[0];
  const src = findMeasureEl(doc, measureNumber);
  if (!part || !src) return xml;
  const clone = src.cloneNode(true) as Element;
  stripOpeningMeasureHeaders(clone);
  if (src.nextSibling) part.insertBefore(clone, src.nextSibling);
  else part.appendChild(clone);
  Array.from(part.children)
    .filter((c) => c.tagName === 'measure')
    .forEach((m, i) => m.setAttribute('number', String(i + 1)));
  return serializeXmlDoc(doc);
}

// ============================================================================
// Stem Flip, Beam Split/Join, Grace Notes, Ornaments, 8va/8vb & Sustain Pedal
// ============================================================================

export function flipStemForTargets(xml: string, targets: NoteTarget[]): string {
  if (!targets.length) return xml;
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  let changed = false;
  for (const tgt of targets) {
    const m = findMeasureEl(doc, tgt.measureNumber);
    if (!m) continue;
    const notes = Array.from(m.children).filter((c) => c.tagName === 'note');
    const n = notes[tgt.noteIndex];
    if (!n || isRestNoteEl(n)) continue;
    const stemEl = Array.from(n.children).find((c) => c.tagName === 'stem');
    const nextDir = stemEl?.textContent?.trim() === 'up' ? 'down' : 'up';
    if (stemEl) stemEl.textContent = nextDir;
    else {
      const staffEl = Array.from(n.children).find((c) => c.tagName === 'staff') || null;
      n.insertBefore(createTextEl(doc, 'stem', nextDir), staffEl);
    }
    changed = true;
  }
  return changed ? serializeXmlDoc(doc) : xml;
}

export function toggleBeamBreakForTarget(xml: string, target: NoteTarget): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const m = findMeasureEl(doc, target.measureNumber);
  if (!m) return xml;
  const notes = Array.from(m.children).filter((c) => c.tagName === 'note');
  const cur = notes[target.noteIndex];
  if (!cur || isRestNoteEl(cur)) return xml;
  const beamEl = Array.from(cur.children).find(
    (c) => c.tagName === 'beam' && (c.getAttribute('number') || '1') === '1'
  );
  if (beamEl && (beamEl.textContent === 'continue' || beamEl.textContent === 'end')) {
    beamEl.textContent = 'begin';
    // Close previous beamed note cleanly
    for (let i = target.noteIndex - 1; i >= 0; i--) {
      const prev = notes[i];
      if (isRestNoteEl(prev) || getNoteStaff(prev) !== getNoteStaff(cur)) continue;
      const pb = Array.from(prev.children).find(
        (c) => c.tagName === 'beam' && (c.getAttribute('number') || '1') === '1'
      );
      if (pb) pb.textContent = pb.textContent === 'begin' ? 'end' : 'end';
      break;
    }
  } else if (beamEl) {
    beamEl.textContent = 'continue';
  } else {
    const newBeam = createTextEl(doc, 'beam', 'begin');
    newBeam.setAttribute('number', '1');
    cur.appendChild(newBeam);
  }
  return serializeXmlDoc(doc);
}

export function toggleGraceNoteForTargets(xml: string, targets: NoteTarget[]): string {
  if (!targets.length) return xml;
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  let changed = false;
  for (const tgt of targets) {
    const m = findMeasureEl(doc, tgt.measureNumber);
    if (!m) continue;
    const notes = Array.from(m.children).filter((c) => c.tagName === 'note');
    const n = notes[tgt.noteIndex];
    if (!n || isRestNoteEl(n)) continue;
    const graceEl = Array.from(n.children).find((c) => c.tagName === 'grace');
    if (graceEl) {
      n.removeChild(graceEl);
      if (!n.getElementsByTagName('duration')[0]) {
        const div = getDivisionsForMeasure(doc, tgt.measureNumber);
        n.appendChild(createTextEl(doc, 'duration', String(Math.max(1, Math.round(div / 2)))));
      }
    } else {
      const g = doc.createElement('grace');
      g.setAttribute('slash', 'yes');
      n.insertBefore(g, n.firstChild);
      const dEl = Array.from(n.children).find((c) => c.tagName === 'duration');
      if (dEl) n.removeChild(dEl);
      const typeEl = Array.from(n.children).find((c) => c.tagName === 'type');
      if (typeEl) typeEl.textContent = 'eighth';
    }
    changed = true;
  }
  return changed ? serializeXmlDoc(doc) : xml;
}

export function toggleOrnamentForTargets(
  xml: string,
  targets: NoteTarget[],
  ornament: 'trill-mark' | 'mordent' | 'turn' | 'arpeggiate'
): string {
  if (!targets.length) return xml;
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  let changed = false;
  for (const tgt of targets) {
    const m = findMeasureEl(doc, tgt.measureNumber);
    if (!m) continue;
    const notes = Array.from(m.children).filter((c) => c.tagName === 'note');
    const n = notes[tgt.noteIndex];
    if (!n || isRestNoteEl(n)) continue;
    let notations = Array.from(n.children).find((c) => c.tagName === 'notations');
    if (!notations) {
      notations = doc.createElement('notations');
      n.appendChild(notations);
    }
    if (ornament === 'arpeggiate') {
      const ex = Array.from(notations.children).find((c) => c.tagName === 'arpeggiate');
      if (ex) notations.removeChild(ex);
      else notations.appendChild(doc.createElement('arpeggiate'));
    } else {
      let orn = Array.from(notations.children).find((c) => c.tagName === 'ornaments');
      if (!orn) {
        orn = doc.createElement('ornaments');
        notations.appendChild(orn);
      }
      const ex = Array.from(orn.children).find((c) => c.tagName === ornament);
      if (ex) orn.removeChild(ex);
      else orn.appendChild(doc.createElement(ornament));
    }
    changed = true;
  }
  return changed ? serializeXmlDoc(doc) : xml;
}

export function insertOctaveShiftInMeasure(
  xml: string,
  measureNumber: number,
  mode: '8va' | '8vb' | 'stop',
  staff = 1
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const m = findMeasureEl(doc, measureNumber);
  if (!m) return xml;
  const dir = doc.createElement('direction');
  dir.setAttribute('placement', mode === '8vb' ? 'below' : 'above');
  const dt = doc.createElement('direction-type');
  const os = doc.createElement('octave-shift');
  os.setAttribute('type', mode === 'stop' ? 'stop' : mode === '8va' ? 'down' : 'up');
  os.setAttribute('size', '8');
  dt.appendChild(os);
  dir.appendChild(dt);
  if (staff > 1) dir.appendChild(createTextEl(doc, 'staff', String(staff)));
  const anchor = Array.from(m.children).find((c) => c.tagName === 'note') || null;
  m.insertBefore(dir, anchor);
  return serializeXmlDoc(doc);
}

export function insertPedalMarkInMeasure(
  xml: string,
  measureNumber: number,
  type: 'start' | 'change' | 'stop',
  staff = 2
): string {
  const doc = parseXmlDoc(xml);
  if (!doc) return xml;
  const m = findMeasureEl(doc, measureNumber);
  if (!m) return xml;
  const dir = doc.createElement('direction');
  dir.setAttribute('placement', 'below');
  const dt = doc.createElement('direction-type');
  const ped = doc.createElement('pedal');
  ped.setAttribute('type', type);
  ped.setAttribute('line', 'yes');
  dt.appendChild(ped);
  dir.appendChild(dt);
  dir.appendChild(createTextEl(doc, 'staff', String(staff)));
  const anchor = Array.from(m.children).find((c) => c.tagName === 'barline') || null;
  m.insertBefore(dir, anchor);
  return serializeXmlDoc(doc);
}
