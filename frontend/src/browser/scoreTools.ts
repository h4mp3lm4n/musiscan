import type {
  AnnotationLayer,
  AnnotationStamp,
  AnnotationStroke,
  ProjectInfo,
  ScoreBookmark,
  ScoreJumpLink,
} from '../types';

const STEP_SEMITONES: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const SHARP_SPELLINGS: Array<{ step: string; alter: number }> = [
  { step: 'C', alter: 0 },
  { step: 'C', alter: 1 },
  { step: 'D', alter: 0 },
  { step: 'D', alter: 1 },
  { step: 'E', alter: 0 },
  { step: 'F', alter: 0 },
  { step: 'F', alter: 1 },
  { step: 'G', alter: 0 },
  { step: 'G', alter: 1 },
  { step: 'A', alter: 0 },
  { step: 'A', alter: 1 },
  { step: 'B', alter: 0 },
];

const FLAT_SPELLINGS: Array<{ step: string; alter: number }> = [
  { step: 'C', alter: 0 },
  { step: 'D', alter: -1 },
  { step: 'D', alter: 0 },
  { step: 'E', alter: -1 },
  { step: 'E', alter: 0 },
  { step: 'F', alter: 0 },
  { step: 'G', alter: -1 },
  { step: 'G', alter: 0 },
  { step: 'A', alter: -1 },
  { step: 'A', alter: 0 },
  { step: 'B', alter: -1 },
  { step: 'B', alter: 0 },
];

function midiToPitch(midi: number, preferFlats: boolean): { step: string; alter: number; octave: number } {
  const clamped = Math.max(21, Math.min(108, Math.round(midi)));
  const pc = ((clamped % 12) + 12) % 12;
  const octave = Math.floor(clamped / 12) - 1;
  const table = preferFlats ? FLAT_SPELLINGS : SHARP_SPELLINGS;
  const { step, alter } = table[pc];
  return { step, alter, octave };
}

function pitchToMidi(step: string, alter: number, octave: number): number {
  const base = STEP_SEMITONES[step.toUpperCase()] ?? 0;
  return (octave + 1) * 12 + base + alter;
}

function setChildText(doc: Document, parent: Element, tag: string, value: string) {
  let el = Array.from(parent.children).find((c) => c.tagName === tag);
  if (!el) {
    el = doc.createElement(tag);
    parent.appendChild(el);
  }
  el.textContent = value;
}

function removeChildByTag(parent: Element, tag: string) {
  for (const c of Array.from(parent.children)) {
    if (c.tagName === tag) {
      parent.removeChild(c);
    }
  }
}

function shiftFifths(fifths: number, semitoneShift: number): number {
  const circleDelta = (((semitoneShift * 7) % 12) + 12) % 12;
  let next = (fifths + circleDelta) % 12;
  if (next > 6) next -= 12;
  if (next < -6) next += 12;
  return next;
}

/**
 * Extracts a single instrument or individual staff (e.g. RH/LH, Sopran, 1. Klarinette) from a
 * MusicXML score and optionally transposes pitches & key signature by `semitoneShift`.
 */
export function extractPartFromMusicXml(
  xmlText: string,
  instrumentIdx: number,
  staffIdx: number,
  semitoneShift = 0
): string {
  try {
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    const parts = Array.from(doc.getElementsByTagName('part'));
    if (parts.length === 0) return xmlText;

    const clampedIdx = Math.max(0, Math.min(parts.length - 1, instrumentIdx));
    const keepPart = parts[clampedIdx];
    const keepId = keepPart.getAttribute('id');

    for (const p of parts) {
      if (p !== keepPart) {
        p.parentNode?.removeChild(p);
      }
    }

    const scoreParts = Array.from(doc.getElementsByTagName('score-part'));
    for (const sp of scoreParts) {
      if (keepId && sp.getAttribute('id') !== keepId) {
        sp.parentNode?.removeChild(sp);
      }
    }

    const stavesEls = Array.from(keepPart.getElementsByTagName('staves'));
    const hasTwoStaves = stavesEls.some((el) => parseInt(el.textContent || '1', 10) >= 2);
    const targetStaffNum = String(Math.max(1, staffIdx + 1));

    if (hasTwoStaves) {
      for (const stEl of stavesEls) {
        stEl.textContent = '1';
      }
      for (const m of Array.from(keepPart.getElementsByTagName('measure'))) {
        for (const attr of Array.from(m.children).filter((c) => c.tagName === 'attributes')) {
          const clefs = Array.from(attr.children).filter((c) => c.tagName === 'clef');
          if (clefs.length > 0) {
            let keptClef = false;
            for (const c of clefs) {
              const num = c.getAttribute('number') || '1';
              if (num === targetStaffNum) {
                c.setAttribute('number', '1');
                keptClef = true;
              } else {
                attr.removeChild(c);
              }
            }
            if (!keptClef && clefs[0]) {
              clefs[0].setAttribute('number', '1');
              attr.appendChild(clefs[0]);
            }
          }
        }
        for (const ch of Array.from(m.children)) {
          if (ch.tagName === 'backup' || ch.tagName === 'forward') {
            m.removeChild(ch);
            continue;
          }
          if (ch.tagName === 'note') {
            const stEl = Array.from(ch.children).find((c) => c.tagName === 'staff');
            const stVal = stEl?.textContent?.trim() || '1';
            if (stVal !== targetStaffNum) {
              m.removeChild(ch);
            } else if (stEl) {
              stEl.textContent = '1';
            }
          }
        }
      }
    }

    if (semitoneShift !== 0) {
      let activeFlats = semitoneShift < 0;
      for (const k of Array.from(keepPart.getElementsByTagName('key'))) {
        const fEl = Array.from(k.children).find((c) => c.tagName === 'fifths');
        if (fEl) {
          const curF = parseInt(fEl.textContent || '0', 10) || 0;
          const nextF = shiftFifths(curF, semitoneShift);
          fEl.textContent = String(nextF);
          activeFlats = nextF < 0;
        }
      }
      for (const note of Array.from(keepPart.getElementsByTagName('note'))) {
        const pitch = Array.from(note.children).find((c) => c.tagName === 'pitch');
        if (!pitch) continue;
        const step =
          Array.from(pitch.children).find((c) => c.tagName === 'step')?.textContent?.trim() || 'C';
        const alter = parseInt(
          Array.from(pitch.children).find((c) => c.tagName === 'alter')?.textContent || '0',
          10
        );
        const oct = parseInt(
          Array.from(pitch.children).find((c) => c.tagName === 'octave')?.textContent || '4',
          10
        );
        const next = midiToPitch(pitchToMidi(step, alter, oct) + semitoneShift, activeFlats);
        setChildText(doc, pitch, 'step', next.step);
        if (next.alter !== 0) {
          setChildText(doc, pitch, 'alter', String(next.alter));
        } else {
          removeChildByTag(pitch, 'alter');
        }
        setChildText(doc, pitch, 'octave', String(next.octave));
        removeChildByTag(note, 'accidental');
      }
    }

    return new XMLSerializer().serializeToString(doc);
  } catch {
    return xmlText;
  }
}

export interface PracticeRenderStep {
  beat: number;
  measureNumber: number;
  notes: Array<{
    midi: number;
    durationBeats: number;
    velocity: number;
    staffKey: number;
  }>;
}

/**
 * Renders the current rehearsal mix (with per-staff emphasis/mute and optional metronome) offline
 * into a 16-bit mono WAV Blob so choir/band members can practice their part at home.
 */
export async function renderPracticeWavBlob(
  steps: PracticeRenderStep[],
  bpm: number,
  staffGainByKey: Map<number, number>,
  opts?: { metronome?: boolean; beatsPerMeasure?: number }
): Promise<Blob> {
  const sampleRate = 22050;
  const secPerBeat = 60 / Math.max(30, bpm);
  let totalBeats = 1;
  for (const s of steps) {
    for (const n of s.notes) {
      totalBeats = Math.max(totalBeats, s.beat + n.durationBeats);
    }
    totalBeats = Math.max(totalBeats, s.beat + 0.5);
  }
  const totalSec = Math.min(600, Math.max(1.5, totalBeats * secPerBeat + 0.8));
  const frameCount = Math.ceil(totalSec * sampleRate);
  const offline = new OfflineAudioContext(1, frameCount, sampleRate);

  const master = offline.createGain();
  master.gain.value = 0.85;
  master.connect(offline.destination);

  for (const step of steps) {
    const t0 = step.beat * secPerBeat;
    if (t0 >= totalSec - 0.1) continue;
    for (const n of step.notes) {
      const gainWeight = staffGainByKey.get(n.staffKey) ?? 1;
      if (gainWeight <= 0) continue;

      const freq = 440 * Math.pow(2, (n.midi - 69) / 12);
      const dur = Math.max(0.08, Math.min(8, n.durationBeats * secPerBeat));
      const amp = 0.16 * gainWeight * (n.velocity / 100);

      const g = offline.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(amp, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(Math.max(0.001, amp * 0.35), t0 + dur * 0.65);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur + 0.05);
      g.connect(master);

      const osc1 = offline.createOscillator();
      osc1.type = 'triangle';
      osc1.frequency.setValueAtTime(freq, t0);
      osc1.connect(g);
      osc1.start(t0);
      osc1.stop(t0 + dur + 0.06);

      const osc2 = offline.createOscillator();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(freq * 2, t0);
      const g2 = offline.createGain();
      g2.gain.value = 0.22;
      osc2.connect(g2);
      g2.connect(g);
      osc2.start(t0);
      osc2.stop(t0 + dur + 0.06);
    }
  }

  if (opts?.metronome) {
    const bpb = Math.max(1, opts.beatsPerMeasure ?? 4);
    const maxBeat = Math.floor(totalBeats);
    for (let b = 0; b <= maxBeat; b++) {
      const t0 = b * secPerBeat;
      if (t0 >= totalSec - 0.08) break;
      const isAccent = b % bpb === 0;
      const clickOsc = offline.createOscillator();
      const clickGain = offline.createGain();
      clickOsc.type = 'sine';
      clickOsc.frequency.setValueAtTime(isAccent ? 1320 : 880, t0);
      clickGain.gain.setValueAtTime(0.0001, t0);
      clickGain.gain.linearRampToValueAtTime(isAccent ? 0.22 : 0.12, t0 + 0.003);
      clickGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.045);
      clickOsc.connect(clickGain);
      clickGain.connect(master);
      clickOsc.start(t0);
      clickOsc.stop(t0 + 0.05);
    }
  }

  const rendered = await offline.startRendering();
  const samples = rendered.getChannelData(0);
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let pos = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    pos += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export interface EditableXmlNote {
  index: number;
  partIdx: number;
  staff: number;
  step: string;
  alter: number;
  octave: number;
  type: string;
  label: string;
}

const TYPE_LABEL_SHORT: Record<string, string> = {
  whole: '1/1',
  half: '1/2',
  quarter: '1/4',
  eighth: '1/8',
  '16th': '1/16',
  '32nd': '1/32',
};

function formatPitchLabel(step: string, alter: number, octave: number): string {
  const acc = alter > 0 ? '#' : alter < 0 ? 'b' : '';
  return `${step}${acc}${octave}`;
}

export function listMeasureNotesFromXml(xmlText: string, measureNumber: number): EditableXmlNote[] {
  try {
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    const parts = Array.from(doc.getElementsByTagName('part'));
    const out: EditableXmlNote[] = [];
    const mIdx = Math.max(0, measureNumber - 1);

    parts.forEach((part, partIdx) => {
      const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');
      const m = measures[mIdx];
      if (!m) return;
      for (const note of Array.from(m.children).filter((c) => c.tagName === 'note')) {
        const pitch = Array.from(note.children).find((c) => c.tagName === 'pitch');
        if (!pitch) continue;
        const step =
          Array.from(pitch.children).find((c) => c.tagName === 'step')?.textContent?.trim() || 'C';
        const alter = parseInt(
          Array.from(pitch.children).find((c) => c.tagName === 'alter')?.textContent || '0',
          10
        );
        const octave = parseInt(
          Array.from(pitch.children).find((c) => c.tagName === 'octave')?.textContent || '4',
          10
        );
        const type =
          Array.from(note.children).find((c) => c.tagName === 'type')?.textContent?.trim() ||
          'quarter';
        const staff = parseInt(
          Array.from(note.children).find((c) => c.tagName === 'staff')?.textContent || '1',
          10
        );
        const shortT = TYPE_LABEL_SHORT[type] || type;
        out.push({
          index: out.length,
          partIdx,
          staff,
          step,
          alter,
          octave,
          type,
          label: `${formatPitchLabel(step, alter, octave)} (${shortT})`,
        });
      }
    });
    return out;
  } catch {
    return [];
  }
}

export type MeasureNoteEditAction =
  | { kind: 'shift'; delta: -1 | 1 }
  | { kind: 'alter'; alter: -1 | 0 | 1 }
  | { kind: 'type'; noteType: 'whole' | 'half' | 'quarter' | 'eighth' | '16th' }
  | { kind: 'toRest' }
  | { kind: 'toggleTie' }
  | { kind: 'delete' };

export function editMeasureNoteInXml(
  xmlText: string,
  measureNumber: number,
  noteIndex: number,
  action: MeasureNoteEditAction
): string {
  try {
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    const parts = Array.from(doc.getElementsByTagName('part'));
    const mIdx = Math.max(0, measureNumber - 1);

    let cursorIdx = 0;
    let targetNote: Element | null = null;
    let activeDivisions = 4;

    for (const part of parts) {
      const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');
      let partDiv = 4;
      for (let i = 0; i <= Math.min(mIdx, measures.length - 1); i++) {
        const divEl = measures[i].querySelector('attributes > divisions');
        if (divEl?.textContent) {
          partDiv = Math.max(1, parseInt(divEl.textContent, 10) || 4);
        }
      }
      const m = measures[mIdx];
      if (!m) continue;
      for (const note of Array.from(m.children).filter((c) => c.tagName === 'note')) {
        const pitch = Array.from(note.children).find((c) => c.tagName === 'pitch');
        if (!pitch) continue;
        if (cursorIdx === noteIndex) {
          targetNote = note;
          activeDivisions = partDiv;
          break;
        }
        cursorIdx++;
      }
      if (targetNote) break;
    }

    if (!targetNote) return xmlText;
    const pitch = Array.from(targetNote.children).find((c) => c.tagName === 'pitch');
    if (!pitch) return xmlText;

    if (action.kind === 'shift') {
      const step =
        Array.from(pitch.children).find((c) => c.tagName === 'step')?.textContent?.trim() || 'C';
      const alter = parseInt(
        Array.from(pitch.children).find((c) => c.tagName === 'alter')?.textContent || '0',
        10
      );
      const oct = parseInt(
        Array.from(pitch.children).find((c) => c.tagName === 'octave')?.textContent || '4',
        10
      );
      const next = midiToPitch(pitchToMidi(step, alter, oct) + action.delta, action.delta < 0);
      setChildText(doc, pitch, 'step', next.step);
      if (next.alter !== 0) {
        setChildText(doc, pitch, 'alter', String(next.alter));
      } else {
        removeChildByTag(pitch, 'alter');
      }
      setChildText(doc, pitch, 'octave', String(next.octave));
      removeChildByTag(targetNote, 'accidental');
    } else if (action.kind === 'alter') {
      if (action.alter === 0) {
        removeChildByTag(pitch, 'alter');
      } else {
        setChildText(doc, pitch, 'alter', String(action.alter));
      }
      removeChildByTag(targetNote, 'accidental');
    } else if (action.kind === 'type') {
      const mult: Record<typeof action.noteType, number> = {
        whole: 4,
        half: 2,
        quarter: 1,
        eighth: 0.5,
        '16th': 0.25,
      };
      const newDur = Math.max(1, Math.round(activeDivisions * mult[action.noteType]));
      setChildText(doc, targetNote, 'type', action.noteType);
      setChildText(doc, targetNote, 'duration', String(newDur));
      removeChildByTag(targetNote, 'dot');
    } else if (action.kind === 'toRest') {
      removeChildByTag(targetNote, 'pitch');
      removeChildByTag(targetNote, 'accidental');
      removeChildByTag(targetNote, 'chord');
      removeChildByTag(targetNote, 'beam');
      const rest = doc.createElement('rest');
      targetNote.insertBefore(rest, targetNote.firstChild);
    } else if (action.kind === 'delete') {
      const parent = targetNote.parentElement;
      const isChordTone = Array.from(targetNote.children).some((c) => c.tagName === 'chord');
      if (isChordTone && parent) {
        parent.removeChild(targetNote);
      } else {
        let nextNote = targetNote.nextElementSibling;
        while (nextNote && nextNote.tagName !== 'note') {
          nextNote = nextNote.nextElementSibling;
        }
        const nextIsChord =
          nextNote && Array.from(nextNote.children).some((c) => c.tagName === 'chord');
        if (nextNote && nextIsChord && parent) {
          removeChildByTag(nextNote, 'chord');
          parent.removeChild(targetNote);
        } else {
          removeChildByTag(targetNote, 'pitch');
          removeChildByTag(targetNote, 'accidental');
          removeChildByTag(targetNote, 'chord');
          removeChildByTag(targetNote, 'beam');
          removeChildByTag(targetNote, 'tie');
          const rest = doc.createElement('rest');
          targetNote.insertBefore(rest, targetNote.firstChild);
        }
      }
    } else if (action.kind === 'toggleTie') {
      const hasTieStart = Array.from(targetNote.children).some(
        (c) => c.tagName === 'tie' && c.getAttribute('type') === 'start'
      );
      if (hasTieStart) {
        for (const c of Array.from(targetNote.children)) {
          if (c.tagName === 'tie' && c.getAttribute('type') === 'start') {
            targetNote.removeChild(c);
          }
        }
        const nots = Array.from(targetNote.children).find((c) => c.tagName === 'notations');
        if (nots) {
          for (const t of Array.from(nots.children)) {
            if (t.tagName === 'tied' && t.getAttribute('type') === 'start') {
              nots.removeChild(t);
            }
          }
        }
      } else {
        const tieEl = doc.createElement('tie');
        tieEl.setAttribute('type', 'start');
        targetNote.appendChild(tieEl);
        let nots = Array.from(targetNote.children).find((c) => c.tagName === 'notations');
        if (!nots) {
          nots = doc.createElement('notations');
          targetNote.appendChild(nots);
        }
        const tiedEl = doc.createElement('tied');
        tiedEl.setAttribute('type', 'start');
        nots.appendChild(tiedEl);
      }

      // Also toggle matching `stop` on the next same-pitch note in the same part/staff
      const step =
        Array.from(pitch.children).find((c) => c.tagName === 'step')?.textContent?.trim() || 'C';
      const alter = parseInt(
        Array.from(pitch.children).find((c) => c.tagName === 'alter')?.textContent || '0',
        10
      );
      const oct = parseInt(
        Array.from(pitch.children).find((c) => c.tagName === 'octave')?.textContent || '4',
        10
      );
      const targetMidi = pitchToMidi(step, alter, oct);
      const targetStaff =
        Array.from(targetNote.children).find((c) => c.tagName === 'staff')?.textContent?.trim() ||
        '1';

      const allNotesInPart = Array.from(
        targetNote.parentElement?.parentElement?.getElementsByTagName('note') ?? []
      );
      const pos = allNotesInPart.indexOf(targetNote);
      if (pos >= 0) {
        for (let ni = pos + 1; ni < allNotesInPart.length; ni++) {
          const cand = allNotesInPart[ni];
          const cStaff =
            Array.from(cand.children).find((c) => c.tagName === 'staff')?.textContent?.trim() || '1';
          if (cStaff !== targetStaff) continue;
          const cp = Array.from(cand.children).find((c) => c.tagName === 'pitch');
          if (!cp) break;
          const cs = Array.from(cp.children).find((c) => c.tagName === 'step')?.textContent?.trim() || 'C';
          const ca = parseInt(Array.from(cp.children).find((c) => c.tagName === 'alter')?.textContent || '0', 10);
          const co = parseInt(Array.from(cp.children).find((c) => c.tagName === 'octave')?.textContent || '4', 10);
          if (pitchToMidi(cs, ca, co) === targetMidi) {
            if (hasTieStart) {
              for (const c of Array.from(cand.children)) {
                if (c.tagName === 'tie' && c.getAttribute('type') === 'stop') cand.removeChild(c);
              }
              const cn = Array.from(cand.children).find((c) => c.tagName === 'notations');
              if (cn) {
                for (const t of Array.from(cn.children)) {
                  if (t.tagName === 'tied' && t.getAttribute('type') === 'stop') cn.removeChild(t);
                }
              }
            } else {
              const t2 = doc.createElement('tie');
              t2.setAttribute('type', 'stop');
              cand.appendChild(t2);
              let cn = Array.from(cand.children).find((c) => c.tagName === 'notations');
              if (!cn) {
                cn = doc.createElement('notations');
                cand.appendChild(cn);
              }
              const td2 = doc.createElement('tied');
              td2.setAttribute('type', 'stop');
              cn.appendChild(td2);
            }
            break;
          }
          break;
        }
      }
    }

    return new XMLSerializer().serializeToString(doc);
  } catch {
    return xmlText;
  }
}

export interface MusiScanSetlistBundle {
  format: 'musiscan-bundle';
  version: 1;
  exported_at: string;
  setlist_name: string;
  items: Array<{
    name: string;
    artist: string;
    genre: string;
    tags: string[];
    musical_key?: string;
    difficulty?: number;
    notes?: string;
    voice_label?: string;
    annotations?: AnnotationStroke[];
    musicxml: string | null;
  }>;
}

export interface MusiScanProjectArchive {
  format: 'musiscan-project';
  version: 1;
  exported_at: string;
  project: {
    name: string;
    artist: string;
    genre: string;
    tags: string[];
    musical_key?: string;
    difficulty?: number;
    notes?: string;
    voice_label?: string;
    annotations?: AnnotationStroke[];
    stamps?: AnnotationStamp[];
    layers?: AnnotationLayer[];
    jumpLinks?: ScoreJumpLink[];
    bookmarks?: ScoreBookmark[];
    musicxml: string | null;
    pages: Array<{ filename: string; dataUrl: string }>;
  };
}

export function serializeProjectArchive(archive: MusiScanProjectArchive): string {
  return JSON.stringify(archive);
}

export function parseProjectArchive(text: string): MusiScanProjectArchive {
  const parsed = JSON.parse(text) as Partial<MusiScanProjectArchive>;
  if (parsed?.format !== 'musiscan-project' || !parsed.project?.name) {
    throw new Error('Ungültiges MusiScan-Projektarchiv (.musiscan.json).');
  }
  return {
    format: 'musiscan-project',
    version: 1,
    exported_at: String(parsed.exported_at || new Date().toISOString()),
    project: parsed.project,
  };
}

export function exportBookmarksCsv(projectName: string, bookmarks: ScoreBookmark[]): string {
  const esc = (s: string) => `"${String(s || '').replace(/"/g, '""')}"`;
  const lines = [`# Lesezeichen: ${projectName}`, 'Titel;Startseite;Endseite'];
  for (const bm of bookmarks) {
    lines.push([esc(bm.title), String(bm.startPage), bm.endPage ? String(bm.endPage) : ''].join(';'));
  }
  return '\uFEFF' + lines.join('\r\n');
}

function splitCsvRow(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuote && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuote = !inQuote;
      }
    } else if (ch === sep && !inQuote) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseBookmarksCsv(text: string): ScoreBookmark[] {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
  const result: ScoreBookmark[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const sep = line.includes(';') ? ';' : ',';
    const cols = splitCsvRow(line, sep);
    if (cols.length < 2) continue;
    const title = cols[0].trim();
    const startPage = parseInt(cols[1], 10);
    if (!title || !Number.isFinite(startPage) || startPage < 1) {
      // Skips header rows such as "Title,Start Page,End Page"
      continue;
    }
    const endRaw = cols[2] ? parseInt(cols[2], 10) : NaN;
    result.push({
      id: `bm-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 5)}`,
      title,
      startPage,
      ...(Number.isFinite(endRaw) && endRaw >= startPage ? { endPage: endRaw } : {}),
    });
  }
  return result.sort((a, b) => a.startPage - b.startPage);
}

export function exportSetlistCsv(setlistName: string, projects: ProjectInfo[]): string {
  const esc = (s: string) => `"${String(s || '').replace(/"/g, '""')}"`;
  const lines = [`# Setlist: ${setlistName}`, 'Nr;Titel;Komponist;Art;Tonart;Besetzung;Takte'];
  projects.forEach((p, idx) => {
    lines.push(
      [
        String(idx + 1),
        esc(p.name),
        esc(p.artist || ''),
        esc(p.genre || ''),
        esc(p.musical_key || ''),
        esc(p.voice_label || ''),
        String(p.total_measures || 0),
      ].join(';')
    );
  });
  return '\uFEFF' + lines.join('\r\n');
}

export function openAnnotatedPrintWindow(
  title: string,
  pageDataUrls: string[],
  strokes: AnnotationStroke[],
  stamps: AnnotationStamp[]
): void {
  const win = window.open('', '_blank', 'width=900,height=1100');
  if (!win) {
    throw new Error('Pop-up blockiert – bitte Pop-ups für den Druck/PDF-Export erlauben.');
  }
  const strokeSvg = strokes
    .map(
      (st) =>
        `<polyline fill="none" stroke="${st.color}" stroke-width="${st.width}" stroke-opacity="${st.opacity}" stroke-linecap="round" stroke-linejoin="round" points="${st.points.map(([x, y]) => `${x},${y}`).join(' ')}" />`
    )
    .join('');
  const stampSvg = stamps
    .map(
      (sm) =>
        `<text x="${sm.x}" y="${sm.y}" fill="${sm.color}" font-size="${sm.size ?? 26}" font-weight="700" font-family="sans-serif" dominant-baseline="middle" text-anchor="middle">${sm.text.replace(/</g, '&lt;')}</text>`
    )
    .join('');
  const pagesHtml = pageDataUrls
    .map(
      (url, i) => `
      <div class="sheet-page">
        <img src="${url}" alt="Seite ${i + 1}" />
        <svg viewBox="0 0 1000 1000" preserveAspectRatio="none">${strokeSvg}${stampSvg}</svg>
      </div>`
    )
    .join('');
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"/><title>${title.replace(/</g, '&lt;')}</title>
  <style>
    @page { size: A4; margin: 8mm; }
    body { margin: 0; background: #fff; font-family: sans-serif; }
    .sheet-page { position: relative; width: 100%; page-break-after: always; }
    .sheet-page:last-child { page-break-after: auto; }
    .sheet-page img { width: 100%; height: auto; display: block; }
    .sheet-page svg { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
  </style></head><body>${pagesHtml}<script>window.onload = function(){ setTimeout(function(){ window.print(); }, 250); };</script></body></html>`);
  win.document.close();
}

export function serializeSetlistBundle(bundle: MusiScanSetlistBundle): string {
  return JSON.stringify(bundle, null, 2);
}

export function parseSetlistBundle(text: string): MusiScanSetlistBundle {
  const parsed = JSON.parse(text) as Partial<MusiScanSetlistBundle>;
  if (parsed?.format !== 'musiscan-bundle' || !Array.isArray(parsed.items)) {
    throw new Error('Ungültige MusiScan-Konzertmappe (.musiscan.json).');
  }
  return {
    format: 'musiscan-bundle',
    version: 1,
    exported_at: String(parsed.exported_at || new Date().toISOString()),
    setlist_name: String(parsed.setlist_name || 'Importierte Mappe'),
    items: parsed.items,
  };
}
