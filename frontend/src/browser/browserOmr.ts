import { Midi } from '@tonejs/midi';

let omrWorker: Worker | null = null;
let reqCounter = 0;

function getOrCreateWorker(): Worker {
  if (!omrWorker) {
    omrWorker = new Worker('./wasm/omr-worker.js');
  }
  return omrWorker;
}

function resetWorker(): void {
  if (omrWorker) {
    try {
      omrWorker.terminate();
    } catch {
      // ignore
    }
    omrWorker = null;
  }
}

function runWorkerRecognize(
  imageBlob: Blob,
  onStatus?: (msg: string) => void
): Promise<{ text: string; confidence: number }> {
  return new Promise((resolve, reject) => {
    // Always start a fresh worker per page to guarantee zero WASM memory/assertion issues on re-scans
    resetWorker();
    const worker = getOrCreateWorker();
    const id = ++reqCounter;

    const cleanup = () => {
      worker.removeEventListener('message', onMsg);
      worker.removeEventListener('error', onErr);
      resetWorker();
    };

    const onMsg = (ev: MessageEvent) => {
      const data = ev.data || {};
      if (data.id !== id) return;
      if (data.type === 'status') {
        onStatus?.(data.message);
      } else if (data.type === 'result') {
        cleanup();
        resolve({ text: data.text || '', confidence: data.confidence ?? 0 });
      } else if (data.type === 'error') {
        cleanup();
        reject(new Error(data.error || 'Notenerkennung fehlgeschlagen.'));
      }
    };

    const onErr = (ev: ErrorEvent) => {
      cleanup();
      reject(
        new Error(
          ev.message || 'Notenerkennung wurde unerwartet abgebrochen. Bitte erneut versuchen.'
        )
      );
    };

    worker.addEventListener('message', onMsg);
    worker.addEventListener('error', onErr);
    worker.postMessage({ id, type: 'recognize', imageBlob });
  });
}

function normalizeBekernToKern(raw: string): string {
  let text = raw
    .replace(/<bos>|<eos>|<pad>/g, '')
    .replace(/<b>/g, '\n')
    .replace(/<t>/g, '\t')
    .replace(/<s>/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/[@·•]/g, '')
    .trim();

  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    throw new Error('WASM-OMR hat keine Notensymbole auf diesem Bild erkannt.');
  }

  const firstCols = Math.max(1, lines[0].split('\t').length);
  const hasHeader = lines[0].startsWith('**kern') || lines[0].startsWith('**ekern') || lines[0].startsWith('**bekern');
  const normalizedLines: string[] = [];

  if (!hasHeader) {
    normalizedLines.push(Array(firstCols).fill('**kern').join('\t'));
  } else {
    lines[0] = lines[0].replace(/\*\*(be|e)?kern/g, '**kern');
  }

  for (const line of lines) {
    normalizedLines.push(line);
  }

  const last = normalizedLines[normalizedLines.length - 1];
  if (!last.startsWith('*-')) {
    const colCount = normalizedLines[0].split('\t').length;
    normalizedLines.push(Array(colCount).fill('*-').join('\t'));
  }

  return normalizedLines.join('\n') + '\n';
}

function base64ToBlob(b64: string, mime: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export function analyzeMusicXmlString(xmlText: string): {
  partCount: number;
  measureCount: number;
  noteCount: number;
} {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const parts = Array.from(doc.getElementsByTagName('part'));
    const measureCount = parts.reduce(
      (max, p) => Math.max(max, p.getElementsByTagName('measure').length),
      0
    );
    const notes = Array.from(doc.getElementsByTagName('note')).filter(
      (n) => n.getElementsByTagName('rest').length === 0
    );
    return {
      partCount: Math.max(1, parts.length),
      measureCount,
      noteCount: notes.length,
    };
  } catch {
    return { partCount: 1, measureCount: 0, noteCount: 0 };
  }
}

export function mergeMusicXmlStrings(xmlList: string[], projectTitle: string): string {
  const valid = xmlList.filter((x) => x.trim().length > 0);
  if (valid.length === 0) throw new Error('Keine MusicXML-Seiten zum Zusammenführen.');

  const parser = new DOMParser();
  const baseDoc = parser.parseFromString(valid[0], 'application/xml');
  const baseRoot = baseDoc.documentElement;

  let work = baseRoot.querySelector('work');
  if (!work) {
    work = baseDoc.createElement('work');
    baseRoot.insertBefore(work, baseRoot.firstChild);
  }
  let workTitle = work.querySelector('work-title');
  if (!workTitle) {
    workTitle = baseDoc.createElement('work-title');
    work.appendChild(workTitle);
  }
  workTitle.textContent = projectTitle;

  if (valid.length === 1) {
    return new XMLSerializer().serializeToString(baseDoc);
  }

  const baseParts = Array.from(baseRoot.querySelectorAll(':scope > part'));
  const counters = baseParts.map((p) => p.querySelectorAll(':scope > measure').length);

  for (let s = 1; s < valid.length; s++) {
    const extraDoc = parser.parseFromString(valid[s], 'application/xml');
    const extraParts = Array.from(extraDoc.documentElement.querySelectorAll(':scope > part'));
    const maxMeasuresThisPage = extraParts.reduce(
      (mx, ep) => Math.max(mx, ep.querySelectorAll(':scope > measure').length),
      0
    );

    baseParts.forEach((basePart, idx) => {
      // If a continuation page has fewer parts (e.g. piano-only outro), map single grand-staff
      // page to the Piano part (last part) and pad upper vocal/melody parts with whole-measure rests.
      const srcPart =
        idx < extraParts.length
          ? extraParts[idx]
          : extraParts.length === 1 && idx === baseParts.length - 1
            ? extraParts[0]
            : null;
      if (srcPart) {
        const measures = Array.from(srcPart.querySelectorAll(':scope > measure'));
        measures.forEach((m, mIdx) => {
          const imported = baseDoc.importNode(m, true) as Element;
          counters[idx] += 1;
          imported.setAttribute('number', String(counters[idx]));
          if (mIdx === 0) {
            let printEl = imported.querySelector('print');
            if (!printEl) {
              printEl = baseDoc.createElement('print');
              imported.insertBefore(printEl, imported.firstChild);
            }
            printEl.setAttribute('new-page', 'yes');
          }
          basePart.appendChild(imported);
        });
      } else {
        for (let mIdx = 0; mIdx < maxMeasuresThisPage; mIdx++) {
          counters[idx] += 1;
          const restMeasure = baseDoc.createElement('measure');
          restMeasure.setAttribute('number', String(counters[idx]));
          const noteEl = baseDoc.createElement('note');
          const restEl = baseDoc.createElement('rest');
          restEl.setAttribute('measure', 'yes');
          const durEl = baseDoc.createElement('duration');
          durEl.textContent = '16';
          const voiceEl = baseDoc.createElement('voice');
          voiceEl.textContent = '1';
          const staffEl = baseDoc.createElement('staff');
          staffEl.textContent = '1';
          noteEl.appendChild(restEl);
          noteEl.appendChild(durEl);
          noteEl.appendChild(voiceEl);
          noteEl.appendChild(staffEl);
          restMeasure.appendChild(noteEl);
          basePart.appendChild(restMeasure);
        }
      }
    });
  }

  return new XMLSerializer().serializeToString(baseDoc);
}

const STEP_SEMITONE: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

/**
 * Pure MIT MusicXML -> Standard MIDI converter using `@tonejs/midi`.
 * Replaces LGPL `verovio` with zero bundle bloat and full tie/chord/tempo support.
 */
export async function musicXmlToMidiInBrowser(xmlText: string): Promise<Blob | null> {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) return null;

    const midi = new Midi();
    let defaultBpm = 100;
    const soundEl = doc.getElementsByTagName('sound')[0];
    const perMinEl = doc.getElementsByTagName('per-minute')[0];
    const rawTempo = soundEl?.getAttribute('tempo') || perMinEl?.textContent;
    if (rawTempo) {
      const parsed = parseFloat(rawTempo);
      if (Number.isFinite(parsed) && parsed >= 20 && parsed <= 300) {
        defaultBpm = parsed;
      }
    }
    midi.header.setTempo(defaultBpm);

    const timeEl = doc.getElementsByTagName('time')[0];
    const num = parseInt(timeEl?.getElementsByTagName('beats')[0]?.textContent || '4', 10) || 4;
    const den = parseInt(timeEl?.getElementsByTagName('beat-type')[0]?.textContent || '4', 10) || 4;
    midi.header.timeSignatures.push({ ticks: 0, timeSignature: [num, den] });
    midi.header.update();

    // Map part id -> MIDI program number (1-based in MusicXML, 0-based in MIDI)
    const partPrograms = new Map<string, number>();
    const partNames = new Map<string, string>();
    const scoreParts = Array.from(doc.getElementsByTagName('score-part'));
    for (const sp of scoreParts) {
      const id = sp.getAttribute('id') || '';
      const nm = sp.getElementsByTagName('part-name')[0]?.textContent?.trim();
      if (id && nm) partNames.set(id, nm);
      const progTxt = sp.getElementsByTagName('midi-program')[0]?.textContent;
      if (id && progTxt) {
        const p = parseInt(progTxt, 10);
        if (Number.isFinite(p) && p >= 1 && p <= 128) partPrograms.set(id, p - 1);
      }
    }

    const secPerBeat = (bpm: number) => 60 / Math.max(20, bpm);
    const parts = Array.from(doc.getElementsByTagName('part'));
    for (const part of parts) {
      const partId = part.getAttribute('id') || '';
      const track = midi.addTrack();
      track.name = partNames.get(partId) || partId || 'Track';
      track.instrument.number = partPrograms.get(partId) ?? 0;

      let divisions = 1;
      let bpm = defaultBpm;
      let measureStartSec = 0;
      const openTies = new Map<string, { midiNum: number; startSec: number; durationSec: number; velocity: number }>();

      const measures = Array.from(part.getElementsByTagName('measure'));
      for (const m of measures) {
        let cursorSec = measureStartSec;
        let maxMeasureSec = measureStartSec;
        let lastNoteStartSec = measureStartSec;
        let lastNoteDurSec = 0;

        for (const child of Array.from(m.children)) {
          const tag = child.tagName;
          if (tag === 'attributes') {
            const dTxt = child.getElementsByTagName('divisions')[0]?.textContent;
            if (dTxt) {
              const d = parseInt(dTxt, 10);
              if (Number.isFinite(d) && d > 0) divisions = d;
            }
          } else if (tag === 'direction' || tag === 'sound') {
            const sEl = tag === 'sound' ? child : child.getElementsByTagName('sound')[0];
            const tAttr = sEl?.getAttribute('tempo');
            if (tAttr) {
              const nextBpm = parseFloat(tAttr);
              if (Number.isFinite(nextBpm) && nextBpm >= 20 && nextBpm <= 300) {
                bpm = nextBpm;
              }
            }
          } else if (tag === 'backup') {
            const d = parseFloat(child.getElementsByTagName('duration')[0]?.textContent || '0') || 0;
            cursorSec = Math.max(measureStartSec, cursorSec - (d / divisions) * secPerBeat(bpm));
          } else if (tag === 'forward') {
            const d = parseFloat(child.getElementsByTagName('duration')[0]?.textContent || '0') || 0;
            cursorSec += (d / divisions) * secPerBeat(bpm);
            if (cursorSec > maxMeasureSec) maxMeasureSec = cursorSec;
          } else if (tag === 'note') {
            const isGrace = child.getElementsByTagName('grace').length > 0;
            const d = parseFloat(child.getElementsByTagName('duration')[0]?.textContent || '0') || 0;
            const durSec = isGrace ? 0.08 : (d / divisions) * secPerBeat(bpm);
            const isChord = child.getElementsByTagName('chord').length > 0;
            const startSec = isChord ? lastNoteStartSec : cursorSec;
            if (!isChord && !isGrace) {
              lastNoteStartSec = cursorSec;
              lastNoteDurSec = durSec;
              cursorSec += durSec;
              if (cursorSec > maxMeasureSec) maxMeasureSec = cursorSec;
            }

            const pitchEl = child.getElementsByTagName('pitch')[0];
            if (!pitchEl) continue;
            const step = (pitchEl.getElementsByTagName('step')[0]?.textContent || 'C').trim().toUpperCase();
            const octave = parseInt(pitchEl.getElementsByTagName('octave')[0]?.textContent || '4', 10);
            const alter = parseFloat(pitchEl.getElementsByTagName('alter')[0]?.textContent || '0') || 0;
            const midiNum = Math.max(0, Math.min(127, Math.round((octave + 1) * 12 + (STEP_SEMITONE[step] ?? 0) + alter)));
            const voice = child.getElementsByTagName('voice')[0]?.textContent?.trim() || '1';
            const tieKey = `${voice}:${midiNum}`;
            const ties = Array.from(child.getElementsByTagName('tie')).map((t) => t.getAttribute('type'));
            const hasTieStart = ties.includes('start');
            const hasTieStop = ties.includes('stop');
            const effDur = isChord && durSec <= 0 ? lastNoteDurSec : durSec;

            if (hasTieStop && openTies.has(tieKey)) {
              const prev = openTies.get(tieKey)!;
              prev.durationSec += effDur;
              if (!hasTieStart) {
                track.addNote({
                  midi: prev.midiNum,
                  time: prev.startSec,
                  duration: Math.max(0.04, prev.durationSec),
                  velocity: prev.velocity,
                });
                openTies.delete(tieKey);
              }
            } else if (hasTieStart) {
              openTies.set(tieKey, {
                midiNum,
                startSec,
                durationSec: effDur,
                velocity: 0.78,
              });
            } else {
              track.addNote({
                midi: midiNum,
                time: startSec,
                duration: Math.max(0.04, effDur),
                velocity: 0.78,
              });
            }
          }
        }
        measureStartSec = Math.max(maxMeasureSec, cursorSec);
      }

      // Flush any unclosed ties cleanly
      for (const prev of openTies.values()) {
        track.addNote({
          midi: prev.midiNum,
          time: prev.startSec,
          duration: Math.max(0.04, prev.durationSec),
          velocity: prev.velocity,
        });
      }
    }

    const bytes = midi.toArray();
    return new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: 'audio/midi',
    });
  } catch {
    return null;
  }
}

export async function recognizeImageInBrowser(
  imageBlob: Blob,
  onStatus?: (msg: string) => void
): Promise<{ musicxml: string; midiBlob: Blob | null; confidence: number; rawKern: string }> {
  const { text, confidence } = await runWorkerRecognize(imageBlob, onStatus);
  const kern = normalizeBekernToKern(text);

  onStatus?.('Schritt 4/4: Notensatz (MusicXML) & Audio (MIDI) werden erstellt…');
  const musicxml = kernToMusicXml(kern);

  // Non-fatal MIDI export via pure MIT @tonejs/midi converter
  const midiBlob = await musicXmlToMidiInBrowser(musicxml);

  return { musicxml, midiBlob, confidence, rawKern: kern };
}

/**
 * Lightweight, deterministic **kern -> MusicXML converter so OpenSheetMusicDisplay
 * renders recognized SMT++ scores cleanly 100% inside the browser.
 */
function kernToMusicXml(kern: string): string {
  const lines = kern
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const headerIdx = lines.findIndex((l) => l.startsWith('**kern'));
  const colCount = headerIdx >= 0 ? Math.max(1, lines[headerIdx].split('\t').length) : 1;

  const staves: Array<{
    clef: { sign: string; line: number };
    fifths: number;
    beats: number;
    beatType: number;
    measures: string[][];
  }> = Array.from({ length: colCount }, (_, idx) => ({
    clef: colCount >= 2 && idx === 0 ? { sign: 'F', line: 4 } : { sign: 'G', line: 2 },
    fifths: 0,
    beats: 4,
    beatType: 4,
    measures: [[]],
  }));

  const parseKernToken = (
    tok: string
  ): { step: string; alter: number; octave: number; dur: number; isRest: boolean } | null => {
    const clean = tok.replace(/[()[\]{}JLk~;_'"^`&\\/:<>]/g, '').trim();
    if (!clean || clean === '.') return null;
    const durMatch = clean.match(/^(\d+)(\.?)/);
    const denom = durMatch ? parseInt(durMatch[1], 10) : 4;
    const dotted = Boolean(durMatch?.[2]);
    const baseDur = Math.max(1, Math.round((4 / Math.max(1, denom)) * 24));
    const dur = dotted ? Math.round(baseDur * 1.5) : baseDur;

    if (clean.includes('r')) {
      return { step: 'C', alter: 0, octave: 4, dur, isRest: true };
    }

    const pitchMatch = clean.match(/([A-Ga-g]+)([#-]*)/);
    if (!pitchMatch) return null;
    const letters = pitchMatch[1];
    const acc = pitchMatch[2] || '';
    const ch = letters[0];
    const step = ch.toUpperCase();
    const isLower = ch === ch.toLowerCase();
    const octave = isLower ? 3 + letters.length : 4 - letters.length;
    const alter = (acc.match(/#/g)?.length ?? 0) - (acc.match(/-/g)?.length ?? 0);
    return { step, alter, octave: Math.max(1, Math.min(7, octave)), dur, isRest: false };
  };

  for (let i = Math.max(0, headerIdx + 1); i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('!') || line.startsWith('*-')) continue;
    const cols = line.split('\t');

    if (line.startsWith('=')) {
      staves.forEach((st) => {
        if (st.measures[st.measures.length - 1].length > 0) {
          st.measures.push([]);
        }
      });
      continue;
    }

    if (line.startsWith('*')) {
      cols.forEach((c, idx) => {
        if (idx >= staves.length) return;
        if (c.startsWith('*clefG')) staves[idx].clef = { sign: 'G', line: 2 };
        if (c.startsWith('*clefF')) staves[idx].clef = { sign: 'F', line: 4 };
        const mMatch = c.match(/^\*M(\d+)\/(\d+)/);
        if (mMatch) {
          staves[idx].beats = parseInt(mMatch[1], 10);
          staves[idx].beatType = parseInt(mMatch[2], 10);
        }
        const kMatch = c.match(/^\*k\[([^\]]*)\]/);
        if (kMatch) {
          const inner = kMatch[1];
          const sharps = (inner.match(/#/g) || []).length;
          const flats = (inner.match(/-/g) || []).length;
          staves[idx].fifths = sharps - flats;
        }
      });
      continue;
    }

    cols.forEach((c, idx) => {
      if (idx >= staves.length) return;
      const parsedTokens = c
        .split(' ')
        .filter(Boolean)
        .map((sub) => parseKernToken(sub))
        .filter((p): p is NonNullable<typeof p> => p !== null);

      if (parsedTokens.length === 0) return;

      // Only treat space-separated tokens as a simultaneous chord when <= 4 notes,
      // none are rests, and all share the same duration; otherwise treat as sequential notes
      // to avoid giant cluster chords on melody/single-staff lines.
      const allNotes = parsedTokens.every((p) => !p.isRest);
      const sameDur = parsedTokens.every((p) => p.dur === parsedTokens[0].dur);
      const isRealChord = parsedTokens.length > 1 && parsedTokens.length <= 4 && allNotes && sameDur;

      const xmlNotes: string[] = [];
      const seenPitchInChord = new Set<string>();

      parsedTokens.forEach((parsed, sIdx) => {
        if (parsed.isRest) {
          xmlNotes.push(`<note><rest/><duration>${parsed.dur}</duration></note>`);
          return;
        }
        const pitchKey = `${parsed.step}${parsed.alter}${parsed.octave}`;
        if (isRealChord) {
          if (seenPitchInChord.has(pitchKey)) return;
          seenPitchInChord.add(pitchKey);
        }
        const chordTag = isRealChord && sIdx > 0 ? '<chord/>' : '';
        const alterTag = parsed.alter !== 0 ? `<alter>${parsed.alter}</alter>` : '';
        xmlNotes.push(
          `<note>${chordTag}<pitch><step>${parsed.step}</step>${alterTag}<octave>${parsed.octave}</octave></pitch><duration>${parsed.dur}</duration></note>`
        );
      });

      if (xmlNotes.length > 0) {
        staves[idx].measures[staves[idx].measures.length - 1].push(xmlNotes.join(''));
      }
    });
  }

  const ordered = staves.length === 2 ? [staves[1], staves[0]] : staves;

  const partList = ordered
    .map((_, i) => `<score-part id="P${i + 1}"><part-name>Stimme ${i + 1}</part-name></score-part>`)
    .join('');

  const partsXml = ordered
    .map((st, pIdx) => {
      const nonEmpty = st.measures.filter((m) => m.length > 0);
      const ms = nonEmpty.length > 0 ? nonEmpty : [['<note><rest/><duration>96</duration></note>']];
      const mXml = ms
        .map((notes, mIdx) => {
          const attrs =
            mIdx === 0
              ? `<attributes><divisions>24</divisions><key><fifths>${st.fifths}</fifths></key><time><beats>${st.beats}</beats><beat-type>${st.beatType}</beat-type></time><clef><sign>${st.clef.sign}</sign><line>${st.clef.line}</line></clef></attributes>`
              : '';
          return `<measure number="${mIdx + 1}">${attrs}${notes.join('')}</measure>`;
        })
        .join('');
      return `<part id="P${pIdx + 1}">${mXml}</part>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <work><work-title>MusiScan Browser-OMR</work-title></work>
  <part-list>${partList}</part-list>
  ${partsXml}
</score-partwise>`;
}
