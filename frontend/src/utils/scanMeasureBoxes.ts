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
 * tracks the actual printed/scanned geometry cleanly (even with pickup measures like Chopin Op. 28).
 */
export async function detectVisualMeasureBoxesFromImage(
  imgUrl: string,
  totalMeasures: number,
  systemBreakMeasures?: number[],
  measureWeights?: number[]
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
  const xStart = Math.floor(w * 0.05);
  const xEnd = Math.ceil(w * 0.95);
  const span = Math.max(1, xEnd - xStart);
  const rowDarkRatio = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let dark = 0;
    const base = y * w;
    for (let x = xStart; x < xEnd; x++) {
      if (gray[base + x] < 184) dark++;
    }
    rowDarkRatio[y] = dark / span;
  }

  // Collect peak rows representing horizontal staff lines
  const peakYs: number[] = [];
  for (let y = 2; y < h - 2; y++) {
    const r = rowDarkRatio[y];
    if (r >= 0.3 && r >= rowDarkRatio[y - 1] && r >= rowDarkRatio[y + 1]) {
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
    const maxStaffInternalGap = Math.max(10, Math.round(estLineGap * 2.15));

    const flushStaff = (pts: number[]) => {
      if (pts.length >= 4) {
        // Accept dense chord/beam overlays inside a single 5-line staff (even 8 peaks) as long
        // as total staff height stays within one 5-line staff (~4..7.5 * estLineGap)!
        const totalSpan = pts[pts.length - 1] - pts[0];
        if (totalSpan < estLineGap * 2.2 || totalSpan > Math.max(36, estLineGap * 7.8)) {
          return;
        }

        const y0 = Math.max(0, pts[0] - Math.round(estLineGap * 1.35));
        const y1 = Math.min(h - 1, pts[pts.length - 1] + Math.round(estLineGap * 1.35));
        let sx0 = w - 1;
        let sx1 = 0;
        const midY = Math.round((pts[0] + pts[pts.length - 1]) / 2);
        for (let x = 0; x < w; x++) {
          let any = false;
          for (const py of pts) {
            if (gray[py * w + x] < 192) {
              any = true;
              break;
            }
          }
          if (any || gray[midY * w + x] < 180) {
            if (x < sx0) sx0 = x;
            if (x > sx1) sx1 = x;
          }
        }
        if (sx1 - sx0 >= w * 0.5) {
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

  // Merge vertically paired staves (e.g. piano grand staff) cleanly matching expected MusicXML systems
  const expectedSystems =
    systemBreakMeasures && systemBreakMeasures.length > 0 ? systemBreakMeasures.length : 0;

  let systems: StaffBand[] = [];
  if (singleStaves.length >= 2) {
    if (expectedSystems >= 2 && Math.abs(singleStaves.length - expectedSystems) <= 1) {
      systems = singleStaves;
    } else if (
      expectedSystems >= 2 &&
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

  // If stray lines caused systems > expectedSystems, merge the vertically closest pair until exact match
  if (expectedSystems >= 2) {
    while (systems.length > expectedSystems) {
      let bestIdx = 0;
      let bestGap = Infinity;
      for (let i = 0; i < systems.length - 1; i++) {
        const g = systems[i + 1].y0 - systems[i].y1;
        if (g < bestGap) {
          bestGap = g;
          bestIdx = i;
        }
      }
      const a = systems[bestIdx];
      const b = systems[bestIdx + 1];
      systems.splice(bestIdx, 2, {
        y0: a.y0,
        y1: b.y1,
        x0: Math.min(a.x0, b.x0),
        x1: Math.max(a.x1, b.x1),
      });
    }
  }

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

  // 2. Pass 1: Detect vertical barlines across ALL systems FIRST so measure counts align
  //    to actual printed/scanned barlines instead of blindly dividing totalMeasures equally!
  const ng = systems.length;
  interface SystemBarScan {
    sys: StaffBand;
    sy0: number;
    sy1: number;
    sysH: number;
    sysW: number;
    defaultLeft0Px: number;
    filteredBars: number[];
    visualBarCount: number;
  }
  const scans: SystemBarScan[] = [];
  for (let s = 0; s < ng; s++) {
    const sys = systems[s];
    const sy0 = Math.max(0, sys.y0 + 3);
    const sy1 = Math.min(h - 1, sys.y1 - 3);
    const sysH = Math.max(8, sy1 - sy0 + 1);
    const sysW = Math.max(40, sys.x1 - sys.x0);

    const win = Math.max(2, Math.round(w * 0.004));
    const startX = sys.x0 + Math.round(sysW * 0.05);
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

    const minGap = Math.max(12, Math.round(sysW * 0.032));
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

    const headerFrac = s === 0 ? 0.1 : 0.072;
    const defaultLeft0Px = Math.min(sys.x1 - 30, sys.x0 + Math.round(sysW * headerFrac));
    const filteredBars = barsPx.filter((bx) => bx > defaultLeft0Px + Math.max(8, sysW * 0.022));
    // Exclude final right-edge barline when estimating interior bar counts if close to sys.x1
    const lastBar = filteredBars[filteredBars.length - 1];
    const visualBarCount =
      filteredBars.length > 0
        ? lastBar !== undefined && lastBar >= sys.x1 - Math.max(18, sysW * 0.035)
          ? Math.max(1, filteredBars.length)
          : Math.max(1, filteredBars.length + 1)
        : Math.max(1, Math.round(totalMeasures / ng));

    scans.push({ sys, sy0, sy1, sysH, sysW, defaultLeft0Px, filteredBars, visualBarCount });
  }

  // Assign measure counts per system: exact XML breaks when matching, else visual bar counts
  const sysCounts: number[] = new Array(ng).fill(1);
  if (expectedSystems > 0 && expectedSystems === ng && systemBreakMeasures) {
    for (let s = 0; s < ng; s++) {
      const mStart = systemBreakMeasures[s];
      const mEnd =
        s + 1 < expectedSystems ? systemBreakMeasures[s + 1] - 1 : totalMeasures;
      sysCounts[s] = Math.max(1, mEnd - mStart + 1);
    }
  } else {
    for (let s = 0; s < ng; s++) {
      sysCounts[s] = Math.max(1, scans[s].visualBarCount);
    }
    let sumAssigned = sysCounts.reduce((a, b) => a + b, 0);
    // Distribute residual ±1 measures proportionally to system width/bars so sum === totalMeasures
    let guard = 0;
    while (sumAssigned < totalMeasures && guard < totalMeasures * 2) {
      let best = 0;
      let bestScore = -Infinity;
      for (let s = 0; s < ng; s++) {
        const sc = scans[s].sysW / Math.max(1, sysCounts[s]);
        if (sc > bestScore) {
          bestScore = sc;
          best = s;
        }
      }
      sysCounts[best]++;
      sumAssigned++;
      guard++;
    }
    guard = 0;
    while (sumAssigned > totalMeasures && guard < totalMeasures * 2) {
      let best = -1;
      let bestScore = -Infinity;
      for (let s = 0; s < ng; s++) {
        if (sysCounts[s] <= 1) continue;
        const sc = sysCounts[s] / Math.max(1, scans[s].sysW / 100);
        if (sc > bestScore) {
          bestScore = sc;
          best = s;
        }
      }
      if (best < 0) break;
      sysCounts[best]--;
      sumAssigned--;
      guard++;
    }
  }

  // 3. Pass 2: Build normalized measure boxes inside each system using detected barlines
  const boxes: VisualMeasureBox[] = [];
  let mNum = 1;

  for (let s = 0; s < ng; s++) {
    const { sys, sysH, sysW, filteredBars } = scans[s];
    const cnt = sysCounts[s];

    // Compute normalized weights for this system's measures (supports narrow pickups)
    const localWeights: number[] = [];
    for (let c = 0; c < cnt; c++) {
      const mw = measureWeights?.[mNum - 1 + c];
      localWeights.push(mw && mw > 0 ? mw : 1);
    }
    const localSum = localWeights.reduce((a, b) => a + b, 0) || cnt;

    const hasPickup = s === 0 && localWeights.length >= 2 && localWeights[0] < localWeights[1] * 0.65;
    const headerFrac = s === 0 ? (hasPickup ? 0.088 : 0.115) : 0.072;
    const defaultLeft0Px = Math.min(sys.x1 - 30, sys.x0 + Math.round(sysW * headerFrac));
    const usableBars = filteredBars.filter((bx) => bx > defaultLeft0Px + Math.max(8, sysW * 0.022));

    // Weighted target cuts for smart nearest barline matching when extra vertical lines exist
    const weightedCuts: number[] = [defaultLeft0Px];
    let accW = 0;
    for (let c = 0; c < cnt; c++) {
      accW += localWeights[c];
      weightedCuts.push(defaultLeft0Px + (accW / localSum) * (sys.x1 - defaultLeft0Px));
    }

    let cutsPx: number[] = [];
    if (usableBars.length === cnt) {
      cutsPx = [defaultLeft0Px, ...usableBars];
    } else if (usableBars.length + 1 === cnt) {
      cutsPx = [defaultLeft0Px, ...usableBars, sys.x1];
    } else if (usableBars.length > cnt) {
      // Pick the subset of detected barlines closest to expected weighted barline positions
      const picked: number[] = [];
      let searchStart = 0;
      for (let c = 1; c < cnt; c++) {
        const targetX = weightedCuts[c];
        let bestIdx = searchStart;
        let bestDist = Infinity;
        for (let k = searchStart; k <= usableBars.length - (cnt - c); k++) {
          const d = Math.abs(usableBars[k] - targetX);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = k;
          }
        }
        picked.push(usableBars[bestIdx]);
        searchStart = bestIdx + 1;
      }
      const endBar = usableBars[usableBars.length - 1];
      cutsPx = [defaultLeft0Px, ...picked, endBar > (picked[picked.length - 1] ?? defaultLeft0Px) ? endBar : sys.x1];
    } else {
      cutsPx = weightedCuts;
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
