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
    const validDurs: EditorDuration[] = [
      'whole',
      'half',
      'quarter',
      'eighth',
      '16th',
      '32nd',
      '64th',
    ];
    const durationType: EditorDuration = validDurs.includes(rawType) ? rawType : 'quarter';
    const dotCount = Math.min(2, n.getElementsByTagName('dot').length) as EditorDots;
    const pitchEl = n.getElementsByTagName('pitch')[0];
    const step = pitchEl?.getElementsByTagName('step')[0]?.textContent || undefined;
    const alterTxt = pitchEl?.getElementsByTagName('alter')[0]?.textContent;
    const alter = alterTxt ? parseInt(alterTxt, 10) : undefined;
    const octTxt = pitchEl?.getElementsByTagName('octave')[0]?.textContent;
    const octave = octTxt ? parseInt(octTxt, 10) : undefined;

    const hasTieStart = Array.from(n.getElementsByTagName('tie')).some(
      (t) => t.getAttribute('type') === 'start'
    );
    const hasSlurStart = Array.from(n.getElementsByTagName('slur')).some(
      (s) => s.getAttribute('type') === 'start'
    );
    const hasTuplet = n.getElementsByTagName('time-modification').length > 0;
    const arts: string[] = [];
    const artParent = n.getElementsByTagName('articulations')[0];
    if (artParent) {
      for (const ch of Array.from(artParent.children)) {
        arts.push(ch.tagName);
      }
    }
    if (n.getElementsByTagName('fermata').length > 0) arts.push('fermata');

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
      dots: dotCount,
      dotted: dotCount > 0,
      hasTieStart,
      hasSlurStart,
      hasTuplet,
      articulations: arts,
    };
  });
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
  const dots: EditorDots = opts.dots ?? (opts.dotted ? 1 : 0);
  const directNotes = Array.from(measureEl.children).filter((c) => c.tagName === 'note');
  const defaultVoice = opts.staff === 2 ? '5' : '1';
  const newTicks = computeTicks(divisions, opts.durationType, dots, !!opts.isTriplet);

  if (typeof opts.atNoteIndex === 'number' && directNotes[opts.atNoteIndex]) {
    const target = directNotes[opts.atNoteIndex];
    const isRestTarget = target.getElementsByTagName('rest').length > 0;
    const voice = target.getElementsByTagName('voice')[0]?.textContent || defaultVoice;
    const oldTicks = parseInt(target.getElementsByTagName('duration')[0]?.textContent || '0', 10);

    // Chord mode: stack onto an existing pitched note with <chord/>!
    if (opts.isChord && !isRestTarget && !opts.isRest) {
      const targetDurText = target.getElementsByTagName('duration')[0]?.textContent;
      const targetTypeText = (target.getElementsByTagName('type')[0]?.textContent ||
        opts.durationType) as EditorDuration;
      const targetDots = Math.min(2, target.getElementsByTagName('dot').length) as EditorDots;
      const chordEl = buildNoteElement(doc, divisions, {
        ...opts,
        durationType: targetTypeText,
        dots: targetDots,
        isChord: true,
        voice,
      });
      if (targetDurText) {
        const dEl = chordEl.getElementsByTagName('duration')[0];
        if (dEl) dEl.textContent = targetDurText;
      }
      measureEl.insertBefore(chordEl, target.nextSibling);
      return serializeXmlDoc(doc);
    }

    const newEl = buildNoteElement(doc, divisions, { ...opts, dots, voice, isChord: false });
    if (isRestTarget) {
      measureEl.insertBefore(newEl, target);
      if (oldTicks > newTicks) {
        const remTicks = oldTicks - newTicks;
        const durEl = target.getElementsByTagName('duration')[0];
        if (durEl) durEl.textContent = String(remTicks);
        const typeEl = target.getElementsByTagName('type')[0];
        if (typeEl) typeEl.textContent = durationNameForTicks(remTicks / divisions);
        target.getElementsByTagName('rest')[0]?.removeAttribute('measure');
      } else {
        measureEl.removeChild(target);
      }
      return serializeXmlDoc(doc);
    }

    measureEl.insertBefore(newEl, target.nextSibling);
    return serializeXmlDoc(doc);
  }

  const firstStaffRest = directNotes.find((n) => {
    const st = parseInt(n.getElementsByTagName('staff')[0]?.textContent || '1', 10);
    return st === opts.staff && n.getElementsByTagName('rest').length > 0;
  });
  if (firstStaffRest) {
    const voice = firstStaffRest.getElementsByTagName('voice')[0]?.textContent || defaultVoice;
    const newEl = buildNoteElement(doc, divisions, { ...opts, dots, voice, isChord: false });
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
      if (tEl) tEl.textContent = durationNameForTicks(rem / divisions);
      firstStaffRest.getElementsByTagName('rest')[0]?.removeAttribute('measure');
    } else {
      measureEl.removeChild(firstStaffRest);
    }
    return serializeXmlDoc(doc);
  }

  const newEl = buildNoteElement(doc, divisions, {
    ...opts,
    dots,
    voice: defaultVoice,
    isChord: false,
  });
  const barline = Array.from(measureEl.children).find((c) => c.tagName === 'barline');
  if (barline) measureEl.insertBefore(newEl, barline);
  else measureEl.appendChild(newEl);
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
        pitchEl.insertBefore(createTextEl(doc, 'alter', String(patch.alter)), octEl || null);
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

  if (patch.durationType !== undefined || patch.dotted !== undefined || patch.dots !== undefined) {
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
    else note.insertBefore(createTextEl(doc, 'type', curType), note.getElementsByTagName('staff')[0] || null);

    for (const d of Array.from(note.getElementsByTagName('dot'))) {
      note.removeChild(d);
    }
    const dotAnchor = note.getElementsByTagName('type')[0]?.nextSibling || note.getElementsByTagName('staff')[0] || null;
    for (let i = 0; i < nextDots; i++) {
      note.insertBefore(doc.createElement('dot'), dotAnchor);
    }
  }

  return serializeXmlDoc(doc);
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

  const lines: string[] = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<score-partwise version="4.0">',
    `  <work><work-title>${esc(spec.title || 'Neues Stück')}</work-title></work>`,
  ];
  if (spec.composer?.trim()) {
    lines.push(
      `  <identification><creator type="composer">${esc(spec.composer.trim())}</creator></identification>`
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
