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
  isTriplet?: boolean;
  /** Inserts as a <chord/> note stacked onto the chord group containing this XML noteIndex. */
  chordTargetNoteIndex?: number;
  /** Inserts a standalone note/rest before this XML noteIndex (or replaces placeholder rest). */
  atNoteIndex?: number;
  /** Explicit placement mode hint; defaults to 'chord' when chordTargetNoteIndex is defined. */
  placementKind?: 'chord' | 'single';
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
    isTriplet?: boolean;
  }
): Element {
  const note = doc.createElement('note');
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

  note.appendChild(
    createTextEl(
      doc,
      'duration',
      String(computeTicks(divisions, opts.durationType, opts.dots, !!opts.isTriplet))
    )
  );
  note.appendChild(createTextEl(doc, 'voice', opts.voice));
  note.appendChild(createTextEl(doc, 'type', opts.durationType));
  for (let d = 0; d < opts.dots; d++) {
    note.appendChild(doc.createElement('dot'));
  }
  if (opts.isTriplet) {
    const tm = doc.createElement('time-modification');
    tm.appendChild(createTextEl(doc, 'actual-notes', '3'));
    tm.appendChild(createTextEl(doc, 'normal-notes', '2'));
    note.appendChild(tm);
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

/**
 * Smart MusicXML note/rest/chord insertion:
 * - Chord insertion (`chordTargetNoteIndex` or `placementKind === 'chord'`): inserts a `<chord/>`
 *   note matching the chord root's duration/voice/staff/type/dots/tuplet right after the full chord
 *   group, skipping duplicate identical pitch+alter tones in the same chord.
 * - Single-note insertion (`atNoteIndex`): inserts at the exact chronological slot without splitting
 *   chord groups, cleanly replacing or subdividing placeholder/full-measure rests instead of
 *   overflowing the bar, and respecting `<backup>` boundaries on multi-staff measures.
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
  const dots: EditorDots = opts.dots ?? (opts.dotted ? 1 : 0);
  const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  const defaultVoice = opts.staff === 2 ? '5' : '1';
  const newTicks = computeTicks(divisions, opts.durationType, dots, !!opts.isTriplet);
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

      // Prevent duplicate identical step + alter + octave in the same chord
      const normAlter = opts.alter ?? 0;
      const newKey = `${opts.step.toUpperCase()}:${normAlter}:${opts.octave}`;
      for (const member of group.elements) {
        if (getNotePitchKey(member) === newKey) {
          return xml;
        }
      }

      const rootStaff = getNoteStaff(rootEl);
      const rootVoice = getNoteVoice(rootEl, rootStaff);
      const rootDurText = rootEl.getElementsByTagName('duration')[0]?.textContent;
      const rootTypeRaw = (rootEl.getElementsByTagName('type')[0]?.textContent ||
        opts.durationType) as EditorDuration;
      const rootDots = Math.min(2, rootEl.getElementsByTagName('dot').length) as EditorDots;
      const rootHasTuplet = rootEl.getElementsByTagName('time-modification').length > 0;

      const chordEl = buildNoteElement(doc, divisions, {
        staff: rootStaff,
        voice: rootVoice,
        step: opts.step.toUpperCase(),
        octave: opts.octave,
        alter: opts.alter,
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
          chordEl.getElementsByTagName('accidental')[0] ||
          chordEl.getElementsByTagName('staff')[0] ||
          null;
        chordEl.insertBefore(rootTm.cloneNode(true), anchor);
      }

      measureEl.insertBefore(chordEl, lastEl.nextSibling);
      return serializeXmlDoc(doc);
    }
  }

  // 2) Single-note / rest insertion at an explicit slot index
  if (typeof opts.atNoteIndex === 'number' && opts.atNoteIndex >= 0 && opts.atNoteIndex < directNotes.length) {
    const target = directNotes[opts.atNoteIndex];
    const targetStaff = getNoteStaff(target);
    const voice = targetStaff === opts.staff ? getNoteVoice(target, opts.staff) : defaultVoice;

    // If targeting a rest on the same staff (e.g. full-measure or remainder rest), replace/subdivide cleanly
    if (targetStaff === opts.staff && isRestNoteEl(target)) {
      const newEl = buildNoteElement(doc, divisions, {
        staff: opts.staff,
        voice,
        step: opts.step.toUpperCase(),
        octave: opts.octave,
        alter: opts.alter,
        durationType: opts.durationType,
        dots,
        isRest: opts.isRest,
        isChord: false,
        isTriplet: opts.isTriplet,
      });
      replaceOrConsumeRest(doc, measureEl, target, newEl, divisions, newTicks, voice, opts.staff);
      return serializeXmlDoc(doc);
    }

    // Never split a chord group: snap insertion point to the root of the chord group
    const group = getChordGroupElements(directNotes, opts.atNoteIndex);
    const insertBeforeEl = group.elements[0] || target;
    const newEl = buildNoteElement(doc, divisions, {
      staff: opts.staff,
      voice,
      step: opts.step.toUpperCase(),
      octave: opts.octave,
      alter: opts.alter,
      durationType: opts.durationType,
      dots,
      isRest: opts.isRest,
      isChord: false,
      isTriplet: opts.isTriplet,
    });
    measureEl.insertBefore(newEl, insertBeforeEl);
    return serializeXmlDoc(doc);
  }

  // 3) Appending to the measure on opts.staff: check if a full-measure or trailing placeholder rest can be consumed
  const staffNotes = directNotes.filter((n) => getNoteStaff(n) === opts.staff);
  const fullMeasureRest = staffNotes.find(
    (n) => isRestNoteEl(n) && n.getElementsByTagName('rest')[0]?.getAttribute('measure') === 'yes'
  );
  const trailingRest =
    staffNotes.length > 0 && isRestNoteEl(staffNotes[staffNotes.length - 1])
      ? staffNotes[staffNotes.length - 1]
      : null;
  const replaceableRest = fullMeasureRest || trailingRest;

  if (replaceableRest) {
    const voice = getNoteVoice(replaceableRest, opts.staff);
    const newEl = buildNoteElement(doc, divisions, {
      staff: opts.staff,
      voice,
      step: opts.step.toUpperCase(),
      octave: opts.octave,
      alter: opts.alter,
      durationType: opts.durationType,
      dots,
      isRest: opts.isRest,
      isChord: false,
      isTriplet: opts.isTriplet,
    });
    replaceOrConsumeRest(doc, measureEl, replaceableRest, newEl, divisions, newTicks, voice, opts.staff);
    return serializeXmlDoc(doc);
  }

  // 4) Pure append at end of opts.staff (respecting <backup> and <barline>)
  const existingVoice = staffNotes.length > 0 ? getNoteVoice(staffNotes[staffNotes.length - 1], opts.staff) : defaultVoice;
  const newEl = buildNoteElement(doc, divisions, {
    staff: opts.staff,
    voice: existingVoice,
    step: opts.step.toUpperCase(),
    octave: opts.octave,
    alter: opts.alter,
    durationType: opts.durationType,
    dots,
    isRest: opts.isRest,
    isChord: false,
    isTriplet: opts.isTriplet,
  });
  const anchor = findStaffAppendAnchor(measureEl, opts.staff);
  if (anchor) measureEl.insertBefore(newEl, anchor);
  else measureEl.appendChild(newEl);
  return serializeXmlDoc(doc);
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
  const part = doc.getElementsByTagName('part')[0];
  if (!part) return xml;
  const ref = findMeasureEl(doc, measureNumber);
  const div = getDivisionsForMeasure(doc, measureNumber);
  const newM = doc.createElement('measure');
  newM.setAttribute('number', String(measureNumber + 1));
  const restNote = doc.createElement('note');
  const r = doc.createElement('rest');
  r.setAttribute('measure', 'yes');
  restNote.appendChild(r);
  restNote.appendChild(createTextEl(doc, 'duration', String(div * 4)));
  restNote.appendChild(createTextEl(doc, 'voice', '1'));
  restNote.appendChild(createTextEl(doc, 'staff', '1'));
  newM.appendChild(restNote);

  if (ref && ref.nextSibling) part.insertBefore(newM, ref.nextSibling);
  else part.appendChild(newM);

  const all = Array.from(part.children).filter((c) => c.tagName === 'measure');
  all.forEach((m, i) => m.setAttribute('number', String(i + 1)));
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
  applyDuration: boolean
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
    if (stepEl) stepEl.textContent = step.toUpperCase();
    if (octEl) octEl.textContent = String(octave);

    if (patch.alter !== undefined) {
      const existingAlter = pitchEl.getElementsByTagName('alter')[0];
      if (patch.alter === null || patch.alter === 0) {
        if (existingAlter) pitchEl.removeChild(existingAlter);
      } else if (existingAlter) {
        existingAlter.textContent = String(patch.alter);
      } else {
        pitchEl.insertBefore(createTextEl(doc, 'alter', String(patch.alter)), octEl || null);
      }
      const existingAcc = note.getElementsByTagName('accidental')[0];
      const accTag = alterToAccidentalTag(patch.alter);
      if (accTag) {
        if (existingAcc) existingAcc.textContent = accTag;
        else {
          note.insertBefore(
            createTextEl(doc, 'accidental', accTag),
            note.getElementsByTagName('staff')[0] || null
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
 * Modifies multiple notes (pitch shift, accidental, duration/dots) across any measures in one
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

    const durationSyncedElements = new Set<Element>();
    for (const idx of indexSet) {
      const note = directNotes[idx];
      if (!note) continue;
      applyModifyPatchToNoteEl(doc, note, divisions, patch, true, false);
      if (wantsDuration) {
        const group = getChordGroupElements(directNotes, idx);
        for (const member of group.elements) {
          durationSyncedElements.add(member);
        }
      }
    }
    if (wantsDuration) {
      for (const el of durationSyncedElements) {
        applyModifyPatchToNoteEl(doc, el, divisions, patch, false, true);
      }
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

/** Generates a clean MusicXML 4.0 blank score ready for immediate notation editing. */
export function createBlankMusicXml(spec: BlankScoreSpec): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const divisions = 12;
  const barTicks = Math.max(
    1,
    Math.round((spec.beats * divisions * 4) / Math.max(1, spec.beatType))
  );
  const count = Math.max(1, Math.min(64, Math.round(spec.measuresCount)));
  const cleanTitle = spec.title?.trim() || 'Neues Stück';
  const cleanComposer = spec.composer?.trim() || '';
  const tempoBpm =
    typeof spec.tempoBpm === 'number' && Number.isFinite(spec.tempoBpm) && spec.tempoBpm >= 20 && spec.tempoBpm <= 300
      ? Math.round(spec.tempoBpm)
      : 100;
  const tempoText = spec.tempoText?.trim() || 'Moderato';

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
  lines.push(
    '  <part-list>',
    '    <score-part id="P1">',
    `      <part-name>${esc(spec.instrumentName || 'Klavier')}</part-name>`,
    `      <midi-instrument id="P1-I1"><midi-channel>1</midi-channel><midi-program>${spec.midiProgram}</midi-program><volume>90</volume><pan>0</pan></midi-instrument>`,
    '    </score-part>',
    '  </part-list>',
    '  <part id="P1">'
  );

  for (let m = 1; m <= count; m++) {
    lines.push(`    <measure number="${m}">`);
    if (m === 1) {
      lines.push('      <attributes>');
      lines.push(`        <divisions>${divisions}</divisions>`);
      lines.push(`        <key><fifths>${spec.keyFifths}</fifths></key>`);
      lines.push(`        <time><beats>${spec.beats}</beats><beat-type>${spec.beatType}</beat-type></time>`);
      if (spec.isGrandStaff) {
        lines.push('        <staves>2</staves>');
        lines.push('        <clef number="1"><sign>G</sign><line>2</line></clef>');
        lines.push('        <clef number="2"><sign>F</sign><line>4</line></clef>');
      } else {
        lines.push(
          `        <clef number="1"><sign>${spec.clefSign}</sign><line>${spec.clefLine}</line></clef>`
        );
      }
      lines.push('      </attributes>');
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
    lines.push(
      `      <note><rest measure="yes"/><duration>${barTicks}</duration><voice>1</voice><staff>1</staff></note>`
    );
    if (spec.isGrandStaff) {
      lines.push(`      <backup><duration>${barTicks}</duration></backup>`);
      lines.push(
        `      <note><rest measure="yes"/><duration>${barTicks}</duration><voice>5</voice><staff>2</staff></note>`
      );
    }
    if (m === count) {
      lines.push('      <barline location="right"><bar-style>light-heavy</bar-style></barline>');
    }
    lines.push('    </measure>');
  }

  lines.push('  </part>', '</score-partwise>');
  return lines.join('\n');
}
