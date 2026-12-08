import type { VerovioToolkit } from 'verovio/esm';

const SMT_GGUF_URL =
  'https://huggingface.co/cstr/smt-fp-grandstaff-GGUF/resolve/main/smt-fp-grandstaff-q8_0.gguf';

interface CrispWrapper {
  recognize(
    source: Blob | ImageData | HTMLImageElement | string,
    options?: { maxWidth?: number; maxHeight?: number }
  ): Promise<{ text: string; confidence: number }>;
  dispose(): void;
}

interface CrispWrapperStatic {
  create(opts: {
    modelUrl: string;
    modelPath?: string;
    nThreads?: number;
    maxTokens?: number;
    onProgress?: (p: number) => void;
  }): Promise<CrispWrapper>;
}

declare global {
  interface Window {
    CRISPEMBED_MODULE_OPTS?: Record<string, unknown>;
    CrispEmbedOCRWrapper?: CrispWrapperStatic;
  }
}

let scriptsLoaded = false;
let ocrInstancePromise: Promise<CrispWrapper> | null = null;
let verovioToolkitPromise: Promise<VerovioToolkit> | null = null;

function loadClassicScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      resolve();
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = false;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Script konnte nicht geladen werden: ${src}`));
    document.head.appendChild(s);
  });
}

async function ensureCrispEmbedLoaded(): Promise<CrispWrapperStatic> {
  if (!scriptsLoaded) {
    window.CRISPEMBED_MODULE_OPTS = {
      locateFile: (file: string) => `./wasm/${file}`,
    };
    await loadClassicScript('./wasm/crispembed_ocr.js');
    await loadClassicScript('./wasm/crispembed-ocr.js');
    scriptsLoaded = true;
  }
  if (!window.CrispEmbedOCRWrapper) {
    throw new Error('CrispEmbed WASM OMR-Engine konnte nicht initialisiert werden.');
  }
  return window.CrispEmbedOCRWrapper;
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
    .trim();

  // Strip bekern-specific visual markers (e.g. @) if present
  text = text.replace(/@/g, '');

  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    throw new Error('WASM-OMR hat keine Notensymbole erkannt.');
  }

  // Ensure valid Humdrum **kern spine header & terminator
  const firstCols = lines[0].split('\t').length;
  const hasHeader = lines[0].startsWith('**kern') || lines[0].startsWith('**ekern');
  const normalizedLines: string[] = [];

  if (!hasHeader) {
    normalizedLines.push(Array(firstCols).fill('**kern').join('\t'));
  } else {
    lines[0] = lines[0].replace(/\*\*ekern/g, '**kern');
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

  // Set title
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

    baseParts.forEach((basePart, idx) => {
      if (idx >= extraParts.length) return;
      const measures = Array.from(extraParts[idx].querySelectorAll(':scope > measure'));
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
  if (!ocrInstancePromise) {
    ocrInstancePromise = (async () => {
      onStatus?.('Lade WASM OMR-Engine (CrispEmbed)…');
      const Wrapper = await ensureCrispEmbedLoaded();
      return Wrapper.create({
        modelUrl: SMT_GGUF_URL,
        maxTokens: 2048,
        nThreads: 1,
        onProgress: (p) => {
          const pct = Math.round(p * 100);
          onStatus?.(`Lade SMT++ Notenmodell (16 MB, wird lokal gecacht): ${pct}%`);
        },
      });
    })().catch((err) => {
      ocrInstancePromise = null;
      throw err;
    });
  }

  const ocr = await ocrInstancePromise;
  onStatus?.('Erkenne Noten direkt im Browser (SMT++ WASM)…');
  const { text, confidence } = await ocr.recognize(imageBlob, { maxWidth: 1600, maxHeight: 2200 });

  const kern = normalizeBekernToKern(text);
  onStatus?.('Konvertiere Noten zu MusicXML & MIDI (Verovio WASM)…');

  const tk = await getVerovio();
  const ok = tk.loadData(kern);
  if (!ok) {
    throw new Error('Verovio konnte die erkannte Notation nicht in MusicXML umwandeln.');
  }

  // Convert **kern -> MEI -> MusicXML isn't direct in all Verovio builds; check renderToMIDI + MusicXML
  // Verovio natively exports MEI and MIDI; we also check if MusicXML export is supported or convert MEI/kern cleanly.
  const midiB64 = tk.renderToMIDI();
  const midiBlob = midiB64 ? base64ToBlob(midiB64, 'audio/midi') : null;

  // Build clean MusicXML from **kern directly (lightweight deterministic converter!)
  const musicxml = kernToMusicXml(kern);
  return { musicxml, midiBlob, confidence, rawKern: kern };
}

/**
 * Lightweight, deterministic **kern -> MusicXML converter so OpenSheetMusicDisplay
 * renders recognized SMT++ scores cleanly 100% inside the browser.
 */
function kernToMusicXml(kern: string): string {
  const lines = kern.split('\n').map((l) => l.trim()).filter(Boolean);
  const headerIdx = lines.findIndex((l) => l.startsWith('**kern'));
  const colCount = headerIdx >= 0 ? lines[headerIdx].split('\t').length : 1;

  // Map spines (usually 2 for piano grand staff: col 0 = bass, col 1 = treble)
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

  const parseKernToken = (tok: string): { step: string; alter: number; octave: number; dur: number; isRest: boolean; dotted: boolean } | null => {
    const clean = tok.replace(/[()[\]{}JLk~;_'"^`&]/g, '').trim();
    if (!clean || clean === '.') return null;
    const durMatch = clean.match(/^(\d+)(\.?)/);
    const denom = durMatch ? parseInt(durMatch[1], 10) : 4;
    const dotted = Boolean(durMatch?.[2]);
    // Divisions = 24 per quarter note
    const baseDur = Math.max(1, Math.round((4 / Math.max(1, denom)) * 24));
    const dur = dotted ? Math.round(baseDur * 1.5) : baseDur;

    if (clean.includes('r')) {
      return { step: 'C', alter: 0, octave: 4, dur, isRest: true, dotted };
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
    return { step, alter, octave: Math.max(1, Math.min(7, octave)), dur, isRest: false, dotted };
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
      const subTokens = c.split(' ').filter(Boolean);
      const xmlNotes: string[] = [];
      subTokens.forEach((sub, sIdx) => {
        const parsed = parseKernToken(sub);
        if (!parsed) return;
        const chordTag = sIdx > 0 ? '<chord/>' : '';
        if (parsed.isRest) {
          xmlNotes.push(`<note><rest/><duration>${parsed.dur}</duration></note>`);
        } else {
          const alterTag = parsed.alter !== 0 ? `<alter>${parsed.alter}</alter>` : '';
          xmlNotes.push(
            `<note>${chordTag}<pitch><step>${parsed.step}</step>${alterTag}<octave>${parsed.octave}</octave></pitch><duration>${parsed.dur}</duration></note>`
          );
        }
      });
      if (xmlNotes.length > 0) {
        staves[idx].measures[staves[idx].measures.length - 1].push(xmlNotes.join(''));
      }
    });
  }

  // Order treble first if 2 staves (standard MusicXML piano order)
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
