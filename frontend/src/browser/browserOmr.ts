import type { VerovioToolkit } from 'verovio/esm';

let omrWorker: Worker | null = null;
let reqCounter = 0;
let verovioToolkitPromise: Promise<VerovioToolkit> | null = null;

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

async function getVerovio(): Promise<VerovioToolkit> {
  if (!verovioToolkitPromise) {
    verovioToolkitPromise = Promise.all([
      import('verovio/wasm'),
      import('verovio/esm'),
    ]).then(async ([wasmMod, esmMod]) => {
      const mod = await wasmMod.default();
      const tk = new esmMod.VerovioToolkit(mod);
      tk.setOptions({ breaks: 'auto' });
      return tk;
    });
  }
  return verovioToolkitPromise;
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

export async function musicXmlToMidiInBrowser(xmlText: string): Promise<Blob | null> {
  try {
    const tk = await getVerovio();
    const loaded = tk.loadData(xmlText);
    if (!loaded) return null;
    const midiB64 = tk.renderToMIDI();
    if (!midiB64) return null;
    return base64ToBlob(midiB64, 'audio/midi');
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

  // Non-fatal MIDI export via Verovio (never aborts recognition if Verovio rejects quirky tokens)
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
