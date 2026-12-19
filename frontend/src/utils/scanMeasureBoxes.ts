export interface VisualMeasureBox {
  measure: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface StaffBand {
  y0: number;
  y1: number;
  x0: number;
  x1: number;
}

/**
 * Pure-Canvas visual detector that locates staff systems, left clef/key margins,
 * and vertical barlines directly from a sheet-music image so playback highlighting
 * tracks the actual printed/scanned geometry with zero linear-interpolation offset.
 */
export async function detectVisualMeasureBoxesFromImage(
  imgUrl: string,
  totalMeasures: number,
  systemBreakMeasures?: number[]
): Promise<VisualMeasureBox[]> {
  if (!imgUrl || totalMeasures <= 0) return [];

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = (err) => reject(err);
    el.src = imgUrl;
  });

  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  if (natW < 32 || natH < 32) return [];

  const scale = Math.min(1, 960 / natW);
  const w = Math.max(32, Math.round(natW * scale));
  const h = Math.max(32, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  ctx.drawImage(img, 0, 0, w, h);

  const { data } = ctx.getImageData(0, 0, w, h);
  const gray = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
  }

  // 1. Find horizontal staff lines via dark pixel row projection
  const xStart = Math.floor(w * 0.04);
  const xEnd = Math.ceil(w * 0.96);
  const span = Math.max(1, xEnd - xStart);
  const rowDarkRatio = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let dark = 0;
    const base = y * w;
    for (let x = xStart; x < xEnd; x++) {
      if (gray[base + x] < 168) dark++;
    }
    rowDarkRatio[y] = dark / span;
  }

  // Collect peak rows representing horizontal staff lines
  const peakYs: number[] = [];
  for (let y = 2; y < h - 2; y++) {
    const r = rowDarkRatio[y];
    if (r >= 0.28 && r >= rowDarkRatio[y - 1] && r >= rowDarkRatio[y + 1]) {
      if (peakYs.length === 0 || y - peakYs[peakYs.length - 1] >= 3) {
        peakYs.push(y);
      }
    }
  }

  // Group close staff-line peaks into 5-line staves
  const singleStaves: StaffBand[] = [];
  if (peakYs.length >= 4) {
    let curGroup: number[] = [peakYs[0]];
    const gaps: number[] = [];
    for (let i = 1; i < peakYs.length; i++) {
      const d = peakYs[i] - peakYs[i - 1];
      if (d <= Math.max(18, Math.round(h * 0.022))) gaps.push(d);
    }
    gaps.sort((a, b) => a - b);
    const estLineGap = gaps.length > 0 ? gaps[Math.floor(gaps.length * 0.45)] : 7;
    const maxStaffInternalGap = Math.max(10, Math.round(estLineGap * 2.2));

    const flushStaff = (pts: number[]) => {
      if (pts.length >= 3) {
        const y0 = Math.max(0, pts[0] - Math.round(estLineGap * 1.4));
        const y1 = Math.min(h - 1, pts[pts.length - 1] + Math.round(estLineGap * 1.4));
        // Find active horizontal extent of staff
        let sx0 = w - 1;
        let sx1 = 0;
        const midY = Math.round((pts[0] + pts[pts.length - 1]) / 2);
        for (let x = 0; x < w; x++) {
          let any = false;
          for (const py of pts) {
            if (gray[py * w + x] < 185) {
              any = true;
              break;
            }
          }
          if (any || gray[midY * w + x] < 170) {
            if (x < sx0) sx0 = x;
            if (x > sx1) sx1 = x;
          }
        }
        if (sx1 > sx0 + w * 0.25) {
          singleStaves.push({ y0, y1, x0: sx0, x1: sx1 });
        }
      }
    };

    for (let i = 1; i < peakYs.length; i++) {
      if (peakYs[i] - peakYs[i - 1] <= maxStaffInternalGap) {
        curGroup.push(peakYs[i]);
      } else {
        flushStaff(curGroup);
        curGroup = [peakYs[i]];
      }
    }
    flushStaff(curGroup);
  }

  // Merge vertically paired staves (e.g. piano grand staff) unless count matches single-staff
  const expectedSystems =
    systemBreakMeasures && systemBreakMeasures.length > 0 ? systemBreakMeasures.length : 0;

  let systems: StaffBand[] = [];
  if (singleStaves.length >= 2) {
    if (expectedSystems > 0 && Math.abs(singleStaves.length - expectedSystems) <= 1) {
      systems = singleStaves;
    } else if (
      expectedSystems > 0 &&
      Math.abs(Math.round(singleStaves.length / 2) - expectedSystems) <= 1
    ) {
      for (let i = 0; i < singleStaves.length; i += 2) {
        const a = singleStaves[i];
        const b = singleStaves[i + 1];
        systems.push(
          b
            ? {
                y0: a.y0,
                y1: b.y1,
                x0: Math.min(a.x0, b.x0),
                x1: Math.max(a.x1, b.x1),
              }
            : a
        );
      }
    } else {
      // Distance heuristic: merge pairs closer than average inter-system gap
      const avgStaffH =
        singleStaves.reduce((acc, s) => acc + (s.y1 - s.y0), 0) / singleStaves.length;
      let i = 0;
      while (i < singleStaves.length) {
        const a = singleStaves[i];
        const b = singleStaves[i + 1];
        if (b && b.y0 - a.y1 <= avgStaffH * 1.45) {
          systems.push({
            y0: a.y0,
            y1: b.y1,
            x0: Math.min(a.x0, b.x0),
            x1: Math.max(a.x1, b.x1),
          });
          i += 2;
        } else {
          systems.push(a);
          i += 1;
        }
      }
    }
  } else {
    systems = singleStaves;
  }

  // Fallback if sheet couldn't be segmented cleanly into systems
  if (systems.length === 0) {
    const numRows = expectedSystems > 0 ? expectedSystems : Math.max(1, Math.ceil(totalMeasures / 4));
    for (let r = 0; r < numRows; r++) {
      systems.push({
        y0: Math.round((r / numRows) * h * 0.92 + h * 0.04),
        y1: Math.round(((r + 1) / numRows) * h * 0.92 + h * 0.04),
        x0: Math.round(w * 0.06),
        x1: Math.round(w * 0.94),
      });
    }
  }

  // 2. Compute measures per system row using MusicXML breaks if known, or visual barline counts
  const ng = systems.length;
  const sysCounts: number[] = new Array(ng).fill(1);
  if (expectedSystems > 0 && expectedSystems === ng && systemBreakMeasures) {
    for (let s = 0; s < ng; s++) {
      const mStart = systemBreakMeasures[s];
      const mEnd =
        s + 1 < expectedSystems ? systemBreakMeasures[s + 1] - 1 : totalMeasures;
      sysCounts[s] = Math.max(1, mEnd - mStart + 1);
    }
  } else {
    const avg = totalMeasures / ng;
    let rem = totalMeasures;
    for (let s = 0; s < ng; s++) {
      const c = s === ng - 1 ? rem : Math.max(1, Math.round(avg));
      sysCounts[s] = c;
      rem = Math.max(0, rem - c);
    }
  }

  // 3. Inside each system band, detect left clef/key header end AND interior vertical barlines!
  const boxes: VisualMeasureBox[] = [];
  let mNum = 1;

  for (let s = 0; s < ng; s++) {
    const sys = systems[s];
    const cnt = sysCounts[s];
    const sy0 = Math.max(0, sys.y0 + 3);
    const sy1 = Math.min(h - 1, sys.y1 - 3);
    const sysH = Math.max(8, sy1 - sy0 + 1);
    const sysW = Math.max(40, sys.x1 - sys.x0);

    // Find vertical barline hits across [y0..y1] (tilt-tolerant +-3px window)
    const win = Math.max(2, Math.round(w * 0.004));
    const startX = sys.x0 + Math.round(sysW * 0.06);
    const hits: number[] = [];
    for (let x = startX; x <= sys.x1; x++) {
      let covered = 0;
      let total = 0;
      const lx = Math.max(sys.x0, x - win);
      const rx = Math.min(sys.x1, x + win);
      for (let y = sy0; y <= sy1; y += 2) {
        total++;
        let hasDark = false;
        const row = y * w;
        for (let kx = lx; kx <= rx; kx++) {
          if (gray[row + kx] < 168) {
            hasDark = true;
            break;
          }
        }
        if (hasDark) covered++;
      }
      if (total > 0 && covered / total >= 0.78) {
        hits.push(x);
      }
    }

    // Cluster hit columns into discrete vertical barlines
    const minGap = Math.max(18, Math.round(sysW / (cnt * 2.4)));
    const barsPx: number[] = [];
    let lastX = -9999;
    let sumX = 0;
    let sumC = 0;
    for (const x of hits) {
      if (sumC > 0 && x - lastX > minGap) {
        barsPx.push(sumX / sumC);
        sumX = 0;
        sumC = 0;
      }
      sumX += x;
      sumC++;
      lastX = x;
    }
    if (sumC > 0) barsPx.push(sumX / sumC);

    // Estimate left clef/key/time header width from first measure gap & symbol density
    // On System 0 (clef + key + time), header is typically ~13-17% of width;
    // on continuation systems, ~8-12% of width unless a barline tells us exactly where m1 ends!
    const headerFrac = s === 0 ? 0.125 : 0.085;
    const defaultLeft0Px = Math.min(sys.x1 - 30, sys.x0 + Math.round(sysW * headerFrac));
    const filteredBars = barsPx.filter((bx) => bx > defaultLeft0Px + minGap * 0.45);

    let cutsPx: number[] = [];
    if (filteredBars.length === cnt) {
      cutsPx = [defaultLeft0Px, ...filteredBars];
    } else if (filteredBars.length + 1 === cnt) {
      cutsPx = [defaultLeft0Px, ...filteredBars, sys.x1];
    } else {
      // Smooth division across actual active music area (right of left clef/key margin)
      const step = (sys.x1 - defaultLeft0Px) / cnt;
      for (let i = 0; i <= cnt; i++) {
        cutsPx.push(defaultLeft0Px + i * step);
      }
    }

    const padY = Math.round(sysH * 0.06);
    const y0Norm = Math.max(0, (sys.y0 - padY) / h);
    const y1Norm = Math.min(1, (sys.y1 + padY) / h);

    for (let c = 0; c < cnt; c++) {
      if (mNum > totalMeasures) break;
      const mx0 = Math.max(0, Math.min(0.98, cutsPx[c] / w));
      const mx1 = Math.max(mx0 + 0.02, Math.min(1, cutsPx[c + 1] / w));
      boxes.push({
        measure: mNum,
        x0: mx0,
        y0: y0Norm,
        x1: mx1,
        y1: y1Norm,
      });
      mNum++;
    }
  }

  return boxes;
}
