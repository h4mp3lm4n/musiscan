/**
 * Guitar chord diagram lookup, transposition, and compact inline SVG renderer.
 * Supports open chords, movable barre shapes, and automatic capo transposition.
 */

export interface GuitarChordShape {
  /** 6 strings (low E to high e): -1 = muted, 0 = open, >0 = fret number relative to nut */
  frets: [number, number, number, number, number, number];
  /** Optional base fret shown at the top-left of the grid */
  baseFret?: number;
  /** Optional barre fret numbers */
  barres?: number[];
}

const SEMITONE_BY_STEP: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

function splitChordSymbol(raw: string): {
  root: string;
  rootPc: number;
  preferFlat: boolean;
  quality: string;
  bass: string | null;
  bassPc: number | null;
} | null {
  const cleaned = raw.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  const m = cleaned.match(/^([A-G])([#b]?)(.*?)(?:\/([A-G][#b]?))?$/);
  if (!m) return null;
  const [, step, acc, qual, bassRaw] = m;
  const basePc = SEMITONE_BY_STEP[step];
  if (basePc === undefined) return null;
  const alter = acc === '#' ? 1 : acc === 'b' ? -1 : 0;
  const rootPc = (basePc + alter + 12) % 12;
  let bassPc: number | null = null;
  if (bassRaw) {
    const bStep = bassRaw[0];
    const bAcc = bassRaw.slice(1);
    const bBase = SEMITONE_BY_STEP[bStep];
    if (bBase !== undefined) {
      bassPc = (bBase + (bAcc === '#' ? 1 : bAcc === 'b' ? -1 : 0) + 12) % 12;
    }
  }
  return {
    root: `${step}${acc}`,
    rootPc,
    preferFlat: acc === 'b' || step === 'F',
    quality: qual.trim(),
    bass: bassRaw || null,
    bassPc,
  };
}

function pcToName(pc: number, preferFlat: boolean): string {
  const idx = ((pc % 12) + 12) % 12;
  return preferFlat ? FLAT_NAMES[idx] : SHARP_NAMES[idx];
}

/** Transposes a chord symbol string (including optional `/Bass`) by `semitones`. */
export function transposeChordSymbol(chordText: string, semitones: number): string {
  if (!semitones) return chordText;
  const parts = splitChordSymbol(chordText);
  if (!parts) return chordText;
  const nextRoot = pcToName(parts.rootPc + semitones, parts.preferFlat);
  const nextBass =
    parts.bassPc !== null ? `/${pcToName(parts.bassPc + semitones, parts.preferFlat)}` : '';
  return `${nextRoot}${parts.quality}${nextBass}`;
}

const OPEN_SHAPES: Record<string, GuitarChordShape> = {
  C: { frets: [-1, 3, 2, 0, 1, 0] },
  Cmaj7: { frets: [-1, 3, 2, 0, 0, 0] },
  C7: { frets: [-1, 3, 2, 3, 1, 0] },
  Cm: { frets: [-1, 3, 5, 5, 4, 3], baseFret: 3, barres: [3] },
  Cm7: { frets: [-1, 3, 5, 3, 4, 3], baseFret: 3, barres: [3] },
  Cadd9: { frets: [-1, 3, 2, 0, 3, 0] },
  D: { frets: [-1, -1, 0, 2, 3, 2] },
  Dm: { frets: [-1, -1, 0, 2, 3, 1] },
  D7: { frets: [-1, -1, 0, 2, 1, 2] },
  Dmaj7: { frets: [-1, -1, 0, 2, 2, 2] },
  Dm7: { frets: [-1, -1, 0, 2, 1, 1] },
  Dsus4: { frets: [-1, -1, 0, 2, 3, 3] },
  Dsus2: { frets: [-1, -1, 0, 2, 3, 0] },
  E: { frets: [0, 2, 2, 1, 0, 0] },
  Em: { frets: [0, 2, 2, 0, 0, 0] },
  E7: { frets: [0, 2, 0, 1, 0, 0] },
  Em7: { frets: [0, 2, 0, 0, 0, 0] },
  Emaj7: { frets: [0, 2, 1, 1, 0, 0] },
  Esus4: { frets: [0, 2, 2, 2, 0, 0] },
  F: { frets: [1, 3, 3, 2, 1, 1], baseFret: 1, barres: [1] },
  Fm: { frets: [1, 3, 3, 1, 1, 1], baseFret: 1, barres: [1] },
  F7: { frets: [1, 3, 1, 2, 1, 1], baseFret: 1, barres: [1] },
  Fmaj7: { frets: [-1, -1, 3, 2, 1, 0] },
  Fm7: { frets: [1, 3, 1, 1, 1, 1], baseFret: 1, barres: [1] },
  G: { frets: [3, 2, 0, 0, 0, 3] },
  Gm: { frets: [3, 5, 5, 3, 3, 3], baseFret: 3, barres: [3] },
  G7: { frets: [3, 2, 0, 0, 0, 1] },
  Gmaj7: { frets: [3, 2, 0, 0, 0, 2] },
  Gm7: { frets: [3, 5, 3, 3, 3, 3], baseFret: 3, barres: [3] },
  Gsus4: { frets: [3, 3, 0, 0, 1, 3] },
  A: { frets: [-1, 0, 2, 2, 2, 0] },
  Am: { frets: [-1, 0, 2, 2, 1, 0] },
  A7: { frets: [-1, 0, 2, 0, 2, 0] },
  Am7: { frets: [-1, 0, 2, 0, 1, 0] },
  Amaj7: { frets: [-1, 0, 2, 1, 2, 0] },
  Asus4: { frets: [-1, 0, 2, 2, 3, 0] },
  Asus2: { frets: [-1, 0, 2, 2, 0, 0] },
  B: { frets: [-1, 2, 4, 4, 4, 2], baseFret: 2, barres: [2] },
  Bm: { frets: [-1, 2, 4, 4, 3, 2], baseFret: 2, barres: [2] },
  B7: { frets: [-1, 2, 1, 2, 0, 2] },
  Bm7: { frets: [-1, 2, 4, 2, 3, 2], baseFret: 2, barres: [2] },
  Bm7b5: { frets: [-1, 2, 3, 2, 3, -1], baseFret: 1 },
  Bb: { frets: [-1, 1, 3, 3, 3, 1], baseFret: 1, barres: [1] },
  Bbm: { frets: [-1, 1, 3, 3, 2, 1], baseFret: 1, barres: [1] },
  Bbmaj7: { frets: [-1, 1, 3, 2, 3, 1], baseFret: 1, barres: [1] },
};

function normalizeQualityKey(q: string): string {
  const low = q.toLowerCase();
  if (!low || low === 'maj') return '';
  if (low === 'min' || low === '-') return 'm';
  if (low === 'min7' || low === '-7') return 'm7';
  if (low === 'maj7' || low === 'Δ' || low === 'Δ7') return 'maj7';
  if (low === '9') return '7';
  if (low === '13') return '7';
  if (low === 'm9') return 'm7';
  if (low === 'maj9') return 'maj7';
  if (low === 'dim' || low === 'dim7' || low === '°') return 'm7b5';
  if (low === 'ø' || low === 'ø7') return 'm7b5';
  return q;
}

/** Looks up an exact open shape or synthesizes an E-shape / A-shape movable barre fingering. */
export function getGuitarChordShape(chordText: string): GuitarChordShape | null {
  const parts = splitChordSymbol(chordText);
  if (!parts) return null;
  const qKey = normalizeQualityKey(parts.quality);
  const directKey = `${parts.root}${qKey}`;
  if (OPEN_SHAPES[directKey]) return OPEN_SHAPES[directKey];

  const sharpKey = `${pcToName(parts.rootPc, false)}${qKey}`;
  if (OPEN_SHAPES[sharpKey]) return OPEN_SHAPES[sharpKey];
  const flatKey = `${pcToName(parts.rootPc, true)}${qKey}`;
  if (OPEN_SHAPES[flatKey]) return OPEN_SHAPES[flatKey];

  // Fallback: movable E-shape barre rooted on low E (E = pc 4)
  const eOffset = (parts.rootPc - 4 + 12) % 12;
  const f = Math.max(1, eOffset);
  if (qKey === 'm') {
    return { frets: [f, f + 2, f + 2, f, f, f], baseFret: f, barres: [f] };
  }
  if (qKey === 'm7') {
    return { frets: [f, f + 2, f, f, f, f], baseFret: f, barres: [f] };
  }
  if (qKey === '7') {
    return { frets: [f, f + 2, f, f + 1, f, f], baseFret: f, barres: [f] };
  }
  if (qKey === 'maj7') {
    return { frets: [f, f + 2, f + 1, f + 1, f, f], baseFret: f, barres: [f] };
  }
  if (qKey === 'm7b5') {
    return { frets: [f, -1, f, f, f - 1, -1], baseFret: Math.max(1, f - 1) };
  }
  if (qKey === 'sus4') {
    return { frets: [f, f + 2, f + 2, f + 2, f, f], baseFret: f, barres: [f] };
  }
  return { frets: [f, f + 2, f + 2, f + 1, f, f], baseFret: f, barres: [f] };
}

/**
 * Renders a crisp compact inline SVG guitar chord diagram.
 * When `capo > 0`, displays the transposed playable shape with a sounding-pitch subtitle.
 */
export function renderChordDiagramSvg(chordText: string, capo = 0): string {
  const playLabel = capo > 0 ? transposeChordSymbol(chordText, -capo) : chordText;
  const shape = getGuitarChordShape(playLabel);
  if (!shape) return '';

  const nonZero = shape.frets.filter((fr) => fr > 0);
  const minFret = nonZero.length ? Math.min(...nonZero) : 1;
  const maxFret = nonZero.length ? Math.max(...nonZero) : 4;
  const baseFret = shape.baseFret ?? (maxFret <= 4 ? 1 : minFret);

  const width = 68;
  const height = 84;
  const ox = 12;
  const oy = 24;
  const strGap = 8.8;
  const fretGap = 11.5;
  const fretCount = 4;

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-label="${esc(playLabel)}">`,
    `<text x="${width / 2}" y="12" text-anchor="middle" font-size="11" font-weight="700" fill="currentColor" font-family="system-ui, sans-serif">${esc(playLabel)}</text>`,
  ];

  // Nut or base fret label
  if (baseFret <= 1) {
    lines.push(
      `<line x1="${ox}" y1="${oy}" x2="${ox + strGap * 5}" y2="${oy}" stroke="currentColor" stroke-width="2.6"/>`
    );
  } else {
    lines.push(
      `<text x="${ox - 4}" y="${oy + fretGap * 0.75}" text-anchor="end" font-size="8.5" font-weight="600" fill="currentColor" opacity="0.75">${baseFret}</text>`
    );
  }

  for (let fr = 0; fr <= fretCount; fr++) {
    const y = oy + fr * fretGap;
    lines.push(
      `<line x1="${ox}" y1="${y}" x2="${ox + strGap * 5}" y2="${y}" stroke="currentColor" stroke-width="0.9" opacity="0.45"/>`
    );
  }
  for (let s = 0; s < 6; s++) {
    const x = ox + s * strGap;
    lines.push(
      `<line x1="${x}" y1="${oy}" x2="${x}" y2="${oy + fretCount * fretGap}" stroke="currentColor" stroke-width="0.9" opacity="0.65"/>`
    );
  }

  // Optional barre bar
  if (shape.barres) {
    for (const bf of shape.barres) {
      const rel = bf - baseFret + 1;
      if (rel >= 1 && rel <= fretCount) {
        const activeIdxs = shape.frets
          .map((fr, idx) => (fr >= bf ? idx : -1))
          .filter((idx) => idx >= 0);
        if (activeIdxs.length >= 2) {
          const sx0 = ox + activeIdxs[0] * strGap;
          const sx1 = ox + activeIdxs[activeIdxs.length - 1] * strGap;
          const cy = oy + (rel - 0.5) * fretGap;
          lines.push(
            `<rect x="${sx0 - 3}" y="${cy - 3}" width="${sx1 - sx0 + 6}" height="6" rx="3" fill="currentColor"/>`
          );
        }
      }
    }
  }

  // Mute / open / finger dots
  shape.frets.forEach((fr, s) => {
    const x = ox + s * strGap;
    if (fr < 0) {
      lines.push(
        `<text x="${x}" y="${oy - 3.5}" text-anchor="middle" font-size="8.5" fill="currentColor" opacity="0.7">×</text>`
      );
    } else if (fr === 0) {
      lines.push(
        `<circle cx="${x}" cy="${oy - 5.5}" r="2.5" fill="none" stroke="currentColor" stroke-width="1"/>`
      );
    } else {
      const rel = fr - baseFret + 1;
      if (rel >= 1 && rel <= fretCount) {
        const cy = oy + (rel - 0.5) * fretGap;
        lines.push(`<circle cx="${x}" cy="${cy}" r="3.2" fill="currentColor"/>`);
      }
    }
  });

  if (capo > 0) {
    lines.push(
      `<text x="${width / 2}" y="${height - 3}" text-anchor="middle" font-size="7.5" fill="currentColor" opacity="0.65" font-family="system-ui, sans-serif">(= ${esc(chordText)})</text>`
    );
  }
  lines.push('</svg>');
  return lines.join('');
}
