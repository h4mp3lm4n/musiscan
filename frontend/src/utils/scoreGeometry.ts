import {
  getMeasureNoteSlots,
  type ChordPlacementMode,
  type EditorDuration,
  type MeasureNoteSlot,
  type StaffClefId,
} from './musicXmlEditor';

export interface RenderedNoteHit {
  measureNumber: number;
  noteIndex: number;
  staff: number;
  voice: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isRest: boolean;
  isChord: boolean;
  step?: string;
  octave?: number;
  alter?: number;
  durationType: EditorDuration;
  beatOffset?: number;
  chordGroupId: string;
  chordRootNoteIndex: number;
}

export interface MeasureStaffGeometry {
  measureNumber: number;
  staff: number;
  x: number;
  y: number;
  width: number;
  height: number;
  noteAreaLeftX: number;
  noteAreaRightX: number;
  staffTopY: number;
  staffBottomY: number;
  lineSpacing: number;
  clef: StaffClefId;
  keyFifths: number;
  beats: number;
  beatType: number;
  notes: RenderedNoteHit[];
}

export interface ScoreGeometryMap {
  width: number;
  height: number;
  zoom: number;
  measures: MeasureStaffGeometry[];
  notes: RenderedNoteHit[];
}

export interface GhostPlacement {
  measureNumber: number;
  staff: number;
  clef: StaffClefId;
  placementKind: 'chord' | 'single';
  snapX: number;
  snapY: number;
  staffTopY: number;
  staffBottomY: number;
  step: string;
  octave: number;
  pitchLabel: string;
  staffStepOffset: number;
  lineSpacing: number;
  ledgerLineYs: number[];
  chordTargetNoteIndex?: number;
  chordGuideTopY?: number;
  chordGuideBottomY?: number;
  chordExistingPitches?: string[];
  insertAtNoteIndex?: number;
  targetBeatOffset?: number;
  isRest: boolean;
}

export interface MarqueeRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;

/**
 * Diatonic index (`octave * 7 + stepIndex`) of the bottom staff line (`staffStepOffset = 0`)
 * for each supported clef.
 */
const CLEF_BOTTOM_LINE_DIATONIC: Record<StaffClefId, number> = {
  G2: 4 * 7 + 2, // E4
  F4: 2 * 7 + 4, // G2
  C3: 3 * 7 + 3, // F3 (Alto clef: C4 on middle line = step 4)
  C4: 3 * 7 + 1, // D3 (Tenor clef: C4 on 4th line = step 6)
};

const MAX_LEDGER_LINES = 5;
const MIN_STAFF_STEP = -MAX_LEDGER_LINES * 2; // -10 (5th ledger line below)
const MAX_STAFF_STEP = 8 + MAX_LEDGER_LINES * 2; // +18 (5th ledger line above)

const OSMD_NOTE_ENUM_TO_STEP: Record<number, string> = {
  0: 'C',
  2: 'D',
  4: 'E',
  5: 'F',
  7: 'G',
  9: 'A',
  11: 'B',
};

/** Computes exact Y positions of all required ledger lines for a given diatonic `staffStepOffset`. */
export function computeLedgerLineYs(
  staffStepOffset: number,
  staffBottomY: number,
  lineSpacing: number
): number[] {
  const halfSpace = lineSpacing / 2;
  const ys: number[] = [];
  if (staffStepOffset <= -2) {
    for (let s = -2; s >= staffStepOffset; s -= 2) {
      ys.push(staffBottomY - s * halfSpace);
    }
  } else if (staffStepOffset >= 10) {
    for (let s = 10; s <= staffStepOffset; s += 2) {
      ys.push(staffBottomY - s * halfSpace);
    }
  }
  return ys;
}

/** Converts a diatonic pitch `(step, octave)` to its exact Y coordinate on a 5-line staff. */
export function pitchToStaffY(
  step: string,
  octave: number,
  clef: StaffClefId,
  staffBottomY: number,
  lineSpacing: number
): number {
  const sIdx = STEPS.indexOf(step.toUpperCase() as (typeof STEPS)[number]);
  const diatonic = octave * 7 + (sIdx >= 0 ? sIdx : 0);
  const bottomDiatonic = CLEF_BOTTOM_LINE_DIATONIC[clef] ?? CLEF_BOTTOM_LINE_DIATONIC.G2;
  const staffStepOffset = diatonic - bottomDiatonic;
  return staffBottomY - staffStepOffset * (lineSpacing / 2);
}

/**
 * Snaps an arbitrary container-relative Y coordinate to the nearest diatonic staff line or space
 * (including up to 5 ledger lines above and below the 5-line staff).
 */
export function staffYToPitch(
  y: number,
  clef: StaffClefId,
  staffBottomY: number,
  lineSpacing: number
): {
  step: string;
  octave: number;
  staffStepOffset: number;
  snapY: number;
  ledgerLineYs: number[];
  pitchLabel: string;
} {
  const halfSpace = Math.max(1, lineSpacing / 2);
  const rawStep = Math.round((staffBottomY - y) / halfSpace);
  const staffStepOffset = Math.max(MIN_STAFF_STEP, Math.min(MAX_STAFF_STEP, rawStep));
  const bottomDiatonic = CLEF_BOTTOM_LINE_DIATONIC[clef] ?? CLEF_BOTTOM_LINE_DIATONIC.G2;
  const absDiatonic = bottomDiatonic + staffStepOffset;
  const octave = Math.max(0, Math.min(8, Math.floor(absDiatonic / 7)));
  const step = STEPS[((absDiatonic % 7) + 7) % 7];
  const snapY = staffBottomY - staffStepOffset * halfSpace;
  const ledgerLineYs = computeLedgerLineYs(staffStepOffset, staffBottomY, lineSpacing);
  return {
    step,
    octave,
    staffStepOffset,
    snapY,
    ledgerLineYs,
    pitchLabel: `${step}${octave}`,
  };
}

function normalizeClefId(sign: string | null | undefined, line: number | null | undefined): StaffClefId {
  const s = (sign || 'G').toUpperCase();
  if (s === 'F') return 'F4';
  if (s === 'C') return line === 4 ? 'C4' : 'C3';
  return 'G2';
}

function clefFromOsmdInstruction(clefInst: any, fallback: StaffClefId): StaffClefId {
  if (!clefInst) return fallback;
  const ct = clefInst.ClefType ?? clefInst.clefType;
  const line = clefInst.Line ?? clefInst.line;
  if (ct === 0 || ct === 'G') return 'G2';
  if (ct === 1 || ct === 'F') return 'F4';
  if (ct === 2 || ct === 'C') return line === 4 ? 'C4' : 'C3';
  return fallback;
}

interface XmlMeasureMeta {
  measureIndex: number; // 0-based document order inside <part>
  measureNumber: number; // exact XML <measure number="..."> (supports 0 for pickup measures!)
  stavesCount: number;
  clefsByStaff: Record<number, StaffClefId>;
  keyFifths: number;
  beats: number;
  beatType: number;
  slots: MeasureNoteSlot[];
}

function parseXmlMeasureMeta(xml: string): XmlMeasureMeta[] {
  const list: XmlMeasureMeta[] = [];
  if (!xml) return list;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) return list;
    const part = doc.getElementsByTagName('part')[0];
    if (!part) return list;

    let stavesCount = 1;
    let keyFifths = 0;
    let beats = 4;
    let beatType = 4;
    const runningClefs: Record<number, StaffClefId> = { 1: 'G2', 2: 'F4' };

    const measures = Array.from(part.children).filter((c) => c.tagName === 'measure');
    for (let i = 0; i < measures.length; i++) {
      const m = measures[i];
      const rawAttr = m.getAttribute('number');
      const parsedNum = rawAttr !== null && rawAttr.trim() !== '' ? Number(rawAttr) : NaN;
      const num = Number.isFinite(parsedNum) ? parsedNum : i + 1;
      const attrEls = Array.from(m.children).filter((c) => c.tagName === 'attributes');
      for (const attr of attrEls) {
        const stEl = attr.getElementsByTagName('staves')[0];
        if (stEl?.textContent) {
          const parsed = parseInt(stEl.textContent, 10);
          if (Number.isFinite(parsed) && parsed > 0) stavesCount = parsed;
        }
        const fifthsEl = attr.getElementsByTagName('fifths')[0];
        if (fifthsEl?.textContent) {
          const f = parseInt(fifthsEl.textContent, 10);
          if (Number.isFinite(f)) keyFifths = Math.max(-7, Math.min(7, f));
        }
        const timeEl = attr.getElementsByTagName('time')[0];
        if (timeEl) {
          const b = parseInt(timeEl.getElementsByTagName('beats')[0]?.textContent || '', 10);
          const bt = parseInt(timeEl.getElementsByTagName('beat-type')[0]?.textContent || '', 10);
          if (Number.isFinite(b) && b > 0) beats = b;
          if (Number.isFinite(bt) && bt > 0) beatType = bt;
        }
        const clefEls = Array.from(attr.getElementsByTagName('clef'));
        for (const cEl of clefEls) {
          const stNum = parseInt(cEl.getAttribute('number') || '1', 10) || 1;
          const sign = cEl.getElementsByTagName('sign')[0]?.textContent;
          const line = parseInt(cEl.getElementsByTagName('line')[0]?.textContent || '2', 10);
          runningClefs[stNum] = normalizeClefId(sign, line);
        }
      }

      list.push({
        measureIndex: i,
        measureNumber: num,
        stavesCount,
        clefsByStaff: { ...runningClefs },
        keyFifths,
        beats,
        beatType,
        slots: getMeasureNoteSlots(xml, num),
      });
    }
  } catch {
    return list;
  }
  return list;
}

function extractOsmdNotePitch(sourceNote: any): {
  step?: string;
  octave?: number;
  alter?: number;
} {
  const pitch = sourceNote?.Pitch ?? sourceNote?.pitch;
  if (!pitch) return {};
  const fn = pitch.FundamentalNote ?? pitch.fundamentalNote;
  const step = OSMD_NOTE_ENUM_TO_STEP[fn];
  const rawOct = pitch.Octave ?? pitch.octave;
  const octave = typeof rawOct === 'number' ? rawOct + 3 : undefined;
  const alter =
    typeof pitch.AccidentalHalfTones === 'number'
      ? pitch.AccidentalHalfTones
      : undefined;
  return { step, octave, alter };
}

function matchGraphicalNoteToXmlSlot(
  staffSlots: MeasureNoteSlot[],
  usedNoteIndices: Set<number>,
  info: {
    isRest: boolean;
    step?: string;
    octave?: number;
    alter?: number;
    beatOffset: number;
  }
): MeasureNoteSlot | null {
  let bestSlot: MeasureNoteSlot | null = null;
  let bestScore = -Infinity;

  for (const slot of staffSlots) {
    if (usedNoteIndices.has(slot.noteIndex)) continue;
    if (slot.isRest !== info.isRest) continue;

    const beatDiff = Math.abs(slot.beatOffset - info.beatOffset);
    let score = -beatDiff * 50;

    if (!info.isRest && info.step && slot.step) {
      if (slot.step.toUpperCase() === info.step.toUpperCase()) {
        score += 30;
        if (slot.octave === info.octave) {
          score += 30;
          const slotAlter = slot.alter ?? 0;
          const infoAlter = info.alter ?? 0;
          if (slotAlter === infoAlter) score += 8;
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestSlot = slot;
    }
  }

  if (bestSlot) {
    usedNoteIndices.add(bestSlot.noteIndex);
  }
  return bestSlot;
}

function rectRelativeToContainer(
  el: Element | null | undefined,
  containerRect: DOMRect
): { x: number; y: number; width: number; height: number } | null {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 && r.height <= 0) return null;
  return {
    x: r.left - containerRect.left + r.width / 2,
    y: r.top - containerRect.top + r.height / 2,
    width: Math.max(8, r.width),
    height: Math.max(8, r.height),
  };
}

/**
 * Extracts exact container-relative measure boxes, 5-line stave coordinates, clefs, key signatures,
 * and every rendered notehead/rest hitbox mapped back to XML `(measureNumber, noteIndex)`.
 * Works reliably at any OSMD zoom level or responsive CSS scale.
 */
export function extractScoreGeometry(
  containerEl: HTMLElement,
  xml: string,
  osmd?: any
): ScoreGeometryMap {
  const containerRect = containerEl.getBoundingClientRect();
  const svg = containerEl.querySelector('svg') as SVGSVGElement | null;
  const svgRect = svg?.getBoundingClientRect() ?? containerRect;
  const offsetX = svgRect.left - containerRect.left;
  const offsetY = svgRect.top - containerRect.top;

  let vfToPxX = typeof osmd?.zoom === 'number' && osmd.zoom > 0 ? osmd.zoom : 1;
  let vfToPxY = vfToPxX;
  let vbX = 0;
  let vbY = 0;
  if (svg?.viewBox?.baseVal && svg.viewBox.baseVal.width > 0 && svg.viewBox.baseVal.height > 0 && svgRect.width > 0 && svgRect.height > 0) {
    vbX = svg.viewBox.baseVal.x || 0;
    vbY = svg.viewBox.baseVal.y || 0;
    vfToPxX = svgRect.width / svg.viewBox.baseVal.width;
    vfToPxY = svgRect.height / svg.viewBox.baseVal.height;
  }
  const osmdUnitToPxX = 10 * vfToPxX;
  const osmdUnitToPxY = 10 * vfToPxY;

  const xmlMeasures = parseXmlMeasureMeta(xml);
  const measures: MeasureStaffGeometry[] = [];
  const allNotes: RenderedNoteHit[] = [];

  const measureList = osmd?.GraphicSheet?.MeasureList;
  if (Array.isArray(measureList) && measureList.length > 0) {
    for (let mIdx = 0; mIdx < measureList.length; mIdx++) {
      const staffMeasures = measureList[mIdx];
      if (!Array.isArray(staffMeasures)) continue;

      // Always map OSMD MeasureList[mIdx] positionally to the corresponding XML <measure>
      // (avoids off-by-one & duplicate measureNumber=1 bugs when OSMD renumbers short pickup measures to 0!)
      const meta = xmlMeasures[mIdx];
      const usedXmlNoteIndices = new Set<number>();

      for (let sIdx = 0; sIdx < staffMeasures.length; sIdx++) {
        const gm = staffMeasures[sIdx];
        if (!gm || gm.IsExtraGraphicalMeasure) continue;
        if (typeof gm.isVisible === 'function' && !gm.isVisible()) continue;

        const measureNumber =
          meta !== undefined
            ? meta.measureNumber
            : typeof gm.MeasureNumber === 'number' && gm.MeasureNumber >= 0
              ? gm.MeasureNumber
              : mIdx + 1;
        const staffFromOsmd = gm.ParentStaff?.Id;
        const staff =
          typeof staffFromOsmd === 'number' && staffFromOsmd >= 1 ? staffFromOsmd : sIdx + 1;
        const xmlClef = meta?.clefsByStaff[staff] ?? (staff === 2 ? 'F4' : 'G2');
        const clef = clefFromOsmdInstruction(gm.InitiallyActiveClef, xmlClef);
        const keyFifths = meta?.keyFifths ?? 0;
        const beats = meta?.beats ?? 4;
        const beatType = meta?.beatType ?? 4;

        const vfStave = typeof gm.getVFStave === 'function' ? gm.getVFStave() : gm.stave;
        const bb = gm.PositionAndShape;

        let x = 0;
        let width = 0;
        let staffTopY = 0;
        let staffBottomY = 0;
        let lineSpacing = Math.max(6, osmdUnitToPxY);
        let noteAreaLeftX = 0;
        let noteAreaRightX = 0;

        if (vfStave && typeof vfStave.getYForLine === 'function') {
          staffTopY = offsetY + (vfStave.getYForLine(0) - vbY) * vfToPxY;
          staffBottomY = offsetY + (vfStave.getYForLine(4) - vbY) * vfToPxY;
          const computedSpacing = (staffBottomY - staffTopY) / 4;
          if (computedSpacing > 2) lineSpacing = computedSpacing;
          const staveX = typeof vfStave.getX === 'function' ? vfStave.getX() : vfStave.x ?? 0;
          const staveW = typeof vfStave.getWidth === 'function' ? vfStave.getWidth() : vfStave.width ?? 0;
          x = offsetX + (staveX - vbX) * vfToPxX;
          width = staveW * vfToPxX;
          const rawNoteStart =
            typeof vfStave.getNoteStartX === 'function'
              ? vfStave.getNoteStartX()
              : staveX + (gm.beginInstructionsWidth ?? 0) * 10;
          const rawNoteEnd =
            typeof vfStave.getNoteEndX === 'function'
              ? vfStave.getNoteEndX()
              : staveX + staveW - (gm.endInstructionsWidth ?? 0) * 10;
          noteAreaLeftX = offsetX + (rawNoteStart - vbX) * vfToPxX;
          noteAreaRightX = offsetX + (rawNoteEnd - vbX) * vfToPxX;
        } else if (bb?.AbsolutePosition && bb?.Size) {
          x = offsetX + (bb.AbsolutePosition.x + (bb.BorderLeft ?? 0)) * osmdUnitToPxX;
          const x1 = offsetX + (bb.AbsolutePosition.x + (bb.BorderRight ?? bb.Size.width)) * osmdUnitToPxX;
          width = Math.max(20, x1 - x);
          staffTopY = offsetY + bb.AbsolutePosition.y * osmdUnitToPxY;
          lineSpacing = Math.max(6, osmdUnitToPxY);
          staffBottomY = staffTopY + 4 * lineSpacing;
          noteAreaLeftX = x + Math.max(4, (gm.beginInstructionsWidth ?? 0) * osmdUnitToPxX);
          noteAreaRightX = x + width - Math.max(4, (gm.endInstructionsWidth ?? 0) * osmdUnitToPxX);
        } else {
          continue;
        }

        if (noteAreaRightX <= noteAreaLeftX + 4) {
          noteAreaLeftX = x + Math.min(width * 0.25, lineSpacing * 2);
          noteAreaRightX = x + width - Math.min(width * 0.1, lineSpacing);
        }

        const staffSlots = (meta?.slots ?? []).filter((s) => s.staff === staff);
        const fallbackSlots = staffSlots.length > 0 ? staffSlots : (meta?.slots ?? []);
        const measureNotes: RenderedNoteHit[] = [];

        const staffEntries = Array.isArray(gm.staffEntries) ? gm.staffEntries : [];
        for (const se of staffEntries) {
          const relBeat =
            typeof se?.relInMeasureTimestamp?.RealValue === 'number'
              ? se.relInMeasureTimestamp.RealValue * 4
              : 0;
          const gves = Array.isArray(se?.graphicalVoiceEntries) ? se.graphicalVoiceEntries : [];

          for (const gve of gves) {
            const gNotes = Array.isArray(gve?.notes) ? gve.notes : [];
            for (let gni = 0; gni < gNotes.length; gni++) {
              const gn = gNotes[gni];
              const src = gn?.sourceNote;
              if (!src) continue;

              const isRest = typeof src.isRest === 'function' ? Boolean(src.isRest()) : Boolean(src.isRestFlag);
              const osmdPitch = isRest ? {} : extractOsmdNotePitch(src);
              const matchedSlot = matchGraphicalNoteToXmlSlot(fallbackSlots, usedXmlNoteIndices, {
                isRest,
                step: osmdPitch.step,
                octave: osmdPitch.octave,
                alter: osmdPitch.alter,
                beatOffset: relBeat,
              });

              // Never emit synthetic/unmatched OSMD-only notes with colliding fallback indices
              // (e.g. implicit OSMD filler rests that don't exist as <note> elements in XML).
              if (!matchedSlot && (meta?.slots?.length ?? 0) > 0) {
                continue;
              }

              // Resolve exact DOM hitbox relative to containerEl
              let box: { x: number; y: number; width: number; height: number } | null = null;
              if (!isRest && typeof gn.getNoteheadSVGs === 'function') {
                const nhEls: Element[] = gn.getNoteheadSVGs() || [];
                const vfIdx = Array.isArray(gn.vfnote)
                  ? gn.vfnote[1]
                  : typeof gn.vfnoteIndex === 'number'
                    ? gn.vfnoteIndex
                    : gni;
                let targetNh: Element | undefined = nhEls[vfIdx] ?? nhEls[0];
                // When a chord has multiple noteheads, verify/select the notehead matching this pitch's Y
                const matchStep = matchedSlot?.step ?? osmdPitch.step;
                const matchOct = matchedSlot?.octave ?? osmdPitch.octave;
                if (nhEls.length > 1 && matchStep && typeof matchOct === 'number') {
                  const expectedY = pitchToStaffY(matchStep, matchOct, clef, staffBottomY, lineSpacing);
                  let bestNh = targetNh;
                  let bestDy = Infinity;
                  for (const candNh of nhEls) {
                    const cb = rectRelativeToContainer(candNh, containerRect);
                    if (!cb) continue;
                    const dy = Math.abs(cb.y - expectedY);
                    if (dy < bestDy) {
                      bestDy = dy;
                      bestNh = candNh;
                    }
                  }
                  if (bestNh) targetNh = bestNh;
                }
                box = rectRelativeToContainer(targetNh, containerRect);
              }
              if (!box && typeof gn.getVFNoteSVG === 'function') {
                box = rectRelativeToContainer(gn.getVFNoteSVG(), containerRect);
              }
              if (!box && typeof gn.getSVGGElement === 'function') {
                box = rectRelativeToContainer(gn.getSVGGElement(), containerRect);
              }
              if (!box) {
                const gPos = gn?.PositionAndShape?.AbsolutePosition ?? se?.PositionAndShape?.AbsolutePosition;
                const fallbackX = gPos
                  ? offsetX + gPos.x * osmdUnitToPxX
                  : noteAreaLeftX + ((relBeat + 0.5) / Math.max(1, beats)) * (noteAreaRightX - noteAreaLeftX);
                const step = matchedSlot?.step ?? osmdPitch.step;
                const octave = matchedSlot?.octave ?? osmdPitch.octave;
                const fallbackY =
                  !isRest && step && typeof octave === 'number'
                    ? pitchToStaffY(step, octave, clef, staffBottomY, lineSpacing)
                    : (staffTopY + staffBottomY) / 2;
                box = {
                  x: fallbackX,
                  y: fallbackY,
                  width: Math.max(10, lineSpacing * 1.25),
                  height: Math.max(9, lineSpacing * 1.05),
                };
              }

              const noteIndex = matchedSlot ? matchedSlot.noteIndex : allNotes.length;
              const chordGroupIndex = matchedSlot ? matchedSlot.chordGroupIndex : measureNotes.length;
              const chordRootNoteIndex = matchedSlot ? matchedSlot.chordRootNoteIndex : noteIndex;

              const hit: RenderedNoteHit = {
                measureNumber,
                noteIndex,
                staff,
                voice: matchedSlot?.voice ?? (staff === 2 ? '5' : '1'),
                x: box.x,
                y: box.y,
                width: box.width,
                height: box.height,
                isRest,
                isChord: matchedSlot?.isChord ?? false,
                step: matchedSlot?.step ?? osmdPitch.step,
                octave: matchedSlot?.octave ?? osmdPitch.octave,
                alter: matchedSlot?.alter ?? osmdPitch.alter,
                durationType: matchedSlot?.durationType ?? 'quarter',
                beatOffset: matchedSlot?.beatOffset ?? relBeat,
                chordGroupId: `m${measureNumber}-s${staff}-g${chordGroupIndex}`,
                chordRootNoteIndex,
              };
              measureNotes.push(hit);
              allNotes.push(hit);
            }
          }
        }

        // If measure had a full-measure rest in XML that OSMD rendered as a multi-rest / bare rest
        // without populating staffEntries, still expose a centered rest hitbox so click/replace works.
        if (measureNotes.length === 0 && staffSlots.length === 1 && staffSlots[0].isRest) {
          const restSlot = staffSlots[0];
          const hit: RenderedNoteHit = {
            measureNumber,
            noteIndex: restSlot.noteIndex,
            staff,
            voice: restSlot.voice,
            x: (noteAreaLeftX + noteAreaRightX) / 2,
            y: (staffTopY + staffBottomY) / 2,
            width: Math.max(14, lineSpacing * 1.5),
            height: Math.max(12, lineSpacing * 1.4),
            isRest: true,
            isChord: false,
            durationType: restSlot.durationType,
            chordGroupId: `m${measureNumber}-s${staff}-g${restSlot.chordGroupIndex}`,
            chordRootNoteIndex: restSlot.chordRootNoteIndex,
          };
          measureNotes.push(hit);
          allNotes.push(hit);
        }

        measureNotes.sort((a, b) => a.x - b.x || a.noteIndex - b.noteIndex);

        const padTop = lineSpacing * 1.5;
        const padBottom = lineSpacing * 1.5;
        measures.push({
          measureNumber,
          staff,
          x,
          y: staffTopY - padTop,
          width,
          height: staffBottomY - staffTopY + padTop + padBottom,
          noteAreaLeftX,
          noteAreaRightX,
          staffTopY,
          staffBottomY,
          lineSpacing,
          clef,
          keyFifths,
          beats,
          beatType,
          notes: measureNotes,
        });
      }
    }
  } else if (svg) {
    // Pure-SVG fallback when osmd instance is unavailable (OSMD 1.9 / VexFlow 4 uses .vf-measure / .staffline)
    let measureEls = Array.from(svg.querySelectorAll('.vf-measure'));
    if (measureEls.length === 0) {
      measureEls = Array.from(svg.querySelectorAll('.staffline, .vf-stave'));
    }
    measureEls.forEach((staveEl, idx) => {
      const r = staveEl.getBoundingClientRect();
      if (r.width <= 4 || r.height <= 4) return;
      const meta = xmlMeasures[idx];
      const mNum = meta?.measureNumber ?? idx + 1;
      const staffTopY = r.top - containerRect.top;
      const staffBottomY = r.bottom - containerRect.top;
      const lineSpacing = Math.max(6, (staffBottomY - staffTopY) / 4);
      const x = r.left - containerRect.left;
      const width = r.width;
      const clef = meta?.clefsByStaff[1] ?? 'G2';
      measures.push({
        measureNumber: mNum,
        staff: 1,
        x,
        y: staffTopY - lineSpacing * 1.5,
        width,
        height: staffBottomY - staffTopY + lineSpacing * 3,
        noteAreaLeftX: x + Math.min(width * 0.25, lineSpacing * 2),
        noteAreaRightX: x + width - Math.min(width * 0.1, lineSpacing),
        staffTopY,
        staffBottomY,
        lineSpacing,
        clef,
        keyFifths: meta?.keyFifths ?? 0,
        beats: meta?.beats ?? 4,
        beatType: meta?.beatType ?? 4,
        notes: [],
      });
    });
  }

  return {
    width: Math.max(containerRect.width, svgRect.width),
    height: Math.max(containerRect.height, svgRect.height),
    zoom: vfToPxX,
    measures,
    notes: allNotes,
  };
}

interface ChordColumn {
  chordGroupId: string;
  rootNoteIndex: number;
  x: number;
  minY: number;
  maxY: number;
  notes: RenderedNoteHit[];
}

function buildPitchedColumns(measure: MeasureStaffGeometry): ChordColumn[] {
  const byGroup = new Map<string, RenderedNoteHit[]>();
  for (const n of measure.notes) {
    if (n.isRest) continue;
    const arr = byGroup.get(n.chordGroupId) ?? [];
    arr.push(n);
    byGroup.set(n.chordGroupId, arr);
  }

  const cols: ChordColumn[] = [];
  for (const [chordGroupId, notes] of byGroup.entries()) {
    const root = notes.find((n) => !n.isChord) ?? notes[0];
    const avgX = notes.reduce((acc, n) => acc + n.x, 0) / notes.length;
    const minY = Math.min(...notes.map((n) => n.y));
    const maxY = Math.max(...notes.map((n) => n.y));
    cols.push({
      chordGroupId,
      rootNoteIndex: root.chordRootNoteIndex,
      x: root.x || avgX,
      minY,
      maxY,
      notes,
    });
  }
  cols.sort((a, b) => a.x - b.x || a.rootNoteIndex - b.rootNoteIndex);
  return cols;
}

/**
 * Resolves a container-relative pointer `(x, y)` into an exact ghost note placement:
 * - Active measure & staff (with generous ledger-line zones up to 5 ledger lines above/below)
 * - Exact diatonic pitch & ledger lines for that staff's active clef
 * - Unambiguous chord-vs-single placement decision and guide geometry
 */
export function resolvePointerPlacement(
  geom: ScoreGeometryMap,
  x: number,
  y: number,
  chordMode: ChordPlacementMode,
  isRest: boolean
): GhostPlacement | null {
  if (!geom.measures.length) return null;

  let activeMeasure: MeasureStaffGeometry | null = null;
  let bestScore = Infinity;

  for (const m of geom.measures) {
    const ledgerZone = m.lineSpacing * (MAX_LEDGER_LINES + 0.65);
    const minY = m.staffTopY - ledgerZone;
    const maxY = m.staffBottomY + ledgerZone;
    const hPad = Math.max(4, m.lineSpacing * 0.45);
    if (x < m.x - hPad || x > m.x + m.width + hPad) continue;
    if (y < minY || y > maxY) continue;

    const staffCenterY = (m.staffTopY + m.staffBottomY) / 2;
    const dx = x < m.x ? m.x - x : x > m.x + m.width ? x - (m.x + m.width) : 0;
    const dyStaff = y < m.staffTopY ? m.staffTopY - y : y > m.staffBottomY ? y - m.staffBottomY : 0;
    const dyCenter = Math.abs(y - staffCenterY);
    const score = dx * 4 + dyStaff * 2 + dyCenter * 0.25;
    if (score < bestScore) {
      bestScore = score;
      activeMeasure = m;
    }
  }

  if (!activeMeasure) return null;

  const snapped = isRest
    ? {
        step: 'B',
        octave: activeMeasure.clef === 'F4' ? 3 : 4,
        staffStepOffset: 4,
        snapY: (activeMeasure.staffTopY + activeMeasure.staffBottomY) / 2,
        ledgerLineYs: [] as number[],
        pitchLabel: 'Rest',
      }
    : staffYToPitch(y, activeMeasure.clef, activeMeasure.staffBottomY, activeMeasure.lineSpacing);

  const pitchedCols = buildPitchedColumns(activeMeasure);
  const chordSnapTol = Math.max(12, activeMeasure.lineSpacing * 1.35);

  let nearestCol: ChordColumn | null = null;
  let nearestDx = Infinity;
  for (const col of pitchedCols) {
    const d = Math.abs(x - col.x);
    if (d < nearestDx) {
      nearestDx = d;
      nearestCol = col;
    }
  }

  const pitchAlreadyInNearest =
    !!nearestCol &&
    nearestCol.notes.some(
      (n) =>
        n.step?.toUpperCase() === snapped.step.toUpperCase() &&
        n.octave === snapped.octave
    );

  const shouldChord =
    !isRest &&
    nearestCol !== null &&
    ((chordMode === 'auto' && nearestDx <= chordSnapTol && !pitchAlreadyInNearest) ||
      (chordMode === 'chord' && !pitchAlreadyInNearest));

  if (shouldChord && nearestCol) {
    const guidePad = activeMeasure.lineSpacing * 0.65;
    return {
      measureNumber: activeMeasure.measureNumber,
      staff: activeMeasure.staff,
      clef: activeMeasure.clef,
      placementKind: 'chord',
      snapX: nearestCol.x,
      snapY: snapped.snapY,
      staffTopY: activeMeasure.staffTopY,
      staffBottomY: activeMeasure.staffBottomY,
      step: snapped.step,
      octave: snapped.octave,
      pitchLabel: snapped.pitchLabel,
      staffStepOffset: snapped.staffStepOffset,
      lineSpacing: activeMeasure.lineSpacing,
      ledgerLineYs: snapped.ledgerLineYs,
      chordTargetNoteIndex: nearestCol.rootNoteIndex,
      chordGuideTopY: Math.min(snapped.snapY, nearestCol.minY) - guidePad,
      chordGuideBottomY: Math.max(snapped.snapY, nearestCol.maxY) + guidePad,
      chordExistingPitches: nearestCol.notes
        .filter((n) => n.step && typeof n.octave === 'number')
        .map((n) => `${n.step}${n.octave}`),
      isRest: false,
    };
  }

  // Single-note / rest chronological insertion slot
  const clampedX = Math.max(
    activeMeasure.noteAreaLeftX,
    Math.min(activeMeasure.noteAreaRightX, x)
  );

  // Deduplicate by chord group root, sorted left-to-right
  const rootEntries: RenderedNoteHit[] = [];
  const seenGroups = new Set<string>();
  for (const n of activeMeasure.notes) {
    if (seenGroups.has(n.chordGroupId)) continue;
    seenGroups.add(n.chordGroupId);
    rootEntries.push(n);
  }
  rootEntries.sort((a, b) => a.x - b.x || a.noteIndex - b.noteIndex);

  let insertAtNoteIndex: number | undefined;
  const onlyRests = rootEntries.length > 0 && rootEntries.every((n) => n.isRest);
  if (onlyRests) {
    insertAtNoteIndex = rootEntries[0].chordRootNoteIndex;
  } else {
    const firstAfter = rootEntries.find((n) => !n.isRest && n.x > x);
    if (firstAfter) {
      insertAtNoteIndex = firstAfter.chordRootNoteIndex;
    } else {
      const trailingRest = rootEntries.find((n) => n.isRest && n.x >= x - chordSnapTol * 0.5);
      insertAtNoteIndex = trailingRest ? trailingRest.chordRootNoteIndex : undefined;
    }
  }

  // Cross-staff rhythmic beat offset calculation (so entering a treble note horizontally
  // past a bass note creates leading rests instead of collapsing onto beat 0!)
  let targetBeatOffset: number | undefined;
  if (!isRest) {
    const sameMeasureAllStaves = geom.measures.filter(
      (m) => m.measureNumber === activeMeasure.measureNumber
    );
    const anchors: Array<{ x: number; beat: number }> = [
      { x: activeMeasure.noteAreaLeftX, beat: 0 },
    ];
    let otherStaffHasNoteLeft = false;
    for (const sm of sameMeasureAllStaves) {
      for (const n of sm.notes) {
        if (n.isRest || typeof n.beatOffset !== 'number') continue;
        anchors.push({ x: n.x, beat: n.beatOffset });
        if (sm.staff !== activeMeasure.staff && n.x <= clampedX - activeMeasure.lineSpacing * 1.1) {
          otherStaffHasNoteLeft = true;
        }
      }
    }
    anchors.push({ x: activeMeasure.noteAreaRightX, beat: activeMeasure.beats });
    anchors.sort((a, b) => a.x - b.x || a.beat - b.beat);

    const mono: Array<{ x: number; beat: number }> = [];
    for (const a of anchors) {
      const prev = mono[mono.length - 1];
      if (!prev) {
        mono.push({ ...a });
      } else if (a.x > prev.x + 1 && a.beat >= prev.beat) {
        mono.push({ ...a });
      } else if (a.beat > prev.beat) {
        prev.beat = a.beat;
      }
    }

    let rawBeat = 0;
    for (let i = 0; i < mono.length - 1; i++) {
      const a = mono[i];
      const b = mono[i + 1];
      if (clampedX >= a.x && clampedX <= b.x) {
        const spanX = Math.max(1, b.x - a.x);
        const frac = (clampedX - a.x) / spanX;
        rawBeat = a.beat + frac * (b.beat - a.beat);
        break;
      }
      if (clampedX > b.x) rawBeat = b.beat;
    }

    const quantizedBeat = Math.max(
      0,
      Math.min(Math.max(0, activeMeasure.beats - 0.5), Math.round(rawBeat * 2) / 2)
    );
    if (quantizedBeat >= 0.5 && otherStaffHasNoteLeft) {
      targetBeatOffset = quantizedBeat;
    }
  }

  return {
    measureNumber: activeMeasure.measureNumber,
    staff: activeMeasure.staff,
    clef: activeMeasure.clef,
    placementKind: 'single',
    snapX: clampedX,
    snapY: snapped.snapY,
    staffTopY: activeMeasure.staffTopY,
    staffBottomY: activeMeasure.staffBottomY,
    step: snapped.step,
    octave: snapped.octave,
    pitchLabel: snapped.pitchLabel,
    staffStepOffset: snapped.staffStepOffset,
    lineSpacing: activeMeasure.lineSpacing,
    ledgerLineYs: snapped.ledgerLineYs,
    insertAtNoteIndex,
    targetBeatOffset,
    isRest,
  };
}

/** Returns all rendered notes whose hitboxes intersect the given marquee rectangle. */
export function findNotesInMarquee(
  geom: ScoreGeometryMap,
  rect: MarqueeRect
): RenderedNoteHit[] {
  const left = Math.min(rect.x1, rect.x2);
  const right = Math.max(rect.x1, rect.x2);
  const top = Math.min(rect.y1, rect.y2);
  const bottom = Math.max(rect.y1, rect.y2);

  return geom.notes.filter((n) => {
    const nLeft = n.x - n.width / 2;
    const nRight = n.x + n.width / 2;
    const nTop = n.y - n.height / 2;
    const nBottom = n.y + n.height / 2;
    return nRight >= left && nLeft <= right && nBottom >= top && nTop <= bottom;
  });
}

function pointToSegmentDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0.0001) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Returns all rendered notes enclosed by (or closely grazed by) a freeform lasso polygon.
 * Ideal for isolating diagonal eighth/16th runs without grabbing neighboring staves or beats.
 */
export function findNotesInPolygon(
  geom: ScoreGeometryMap,
  polygon: Array<{ x: number; y: number }>
): RenderedNoteHit[] {
  if (polygon.length < 3) return [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of polygon) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const pad = 8;

  return geom.notes.filter((n) => {
    if (n.x < minX - pad || n.x > maxX + pad || n.y < minY - pad || n.y > maxY + pad) {
      return false;
    }
    let inside = false;
    const edgeTol = Math.max(6, n.width * 0.45);
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const pi = polygon[i];
      const pj = polygon[j];
      const intersects =
        pi.y > n.y !== pj.y > n.y &&
        n.x < ((pj.x - pi.x) * (n.y - pi.y)) / (pj.y - pi.y + 1e-9) + pi.x;
      if (intersects) inside = !inside;
      if (pointToSegmentDist(n.x, n.y, pj.x, pj.y, pi.x, pi.y) <= edgeTol) {
        return true;
      }
    }
    return inside;
  });
}

/** Finds the nearest rendered notehead/rest within `maxDist` pixels (default 24px). */
export function findNearestNoteHit(
  geom: ScoreGeometryMap,
  x: number,
  y: number,
  maxDist = 24
): RenderedNoteHit | null {
  let best: RenderedNoteHit | null = null;
  let bestDist = maxDist;

  for (const n of geom.notes) {
    // Give slightly more forgiving hit test if point lies directly inside the hitbox
    const halfW = n.width / 2;
    const halfH = n.height / 2;
    const dx = Math.max(0, Math.abs(x - n.x) - halfW * 0.35);
    const dy = Math.max(0, Math.abs(y - n.y) - halfH * 0.35);
    const dist = Math.hypot(dx, dy);
    if (dist <= bestDist) {
      bestDist = dist;
      best = n;
    }
  }
  return best;
}
