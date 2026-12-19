use image::GrayImage;

use super::segnet::DetectedSystem;

#[derive(Debug, Clone)]
pub struct TabStaffInfo {
    pub y_lines: Vec<f32>,
    pub x0: usize,
    pub x1: usize,
    pub line_gap: f32,
    pub bbox: [f32; 4],
    pub num_strings: usize,
}

#[derive(Debug, Clone)]
pub struct TabEvent {
    pub measure_idx: usize,
    pub x_norm: f32,
    pub string_num: u8, // 1 = highest string (top line), num_strings = lowest
    pub fret: u8,       // 0..=24
}

/// Detects 6-line Guitar or 4-line Bass TAB staves using contiguous horizontal line runs.
/// Standard 5-line staves (including broken/faint 5-line staves, grandstaves, beams, and text) are ignored.
pub fn detect_tab_staves(
    gray: &GrayImage,
    existing_systems: &[DetectedSystem],
) -> Vec<TabStaffInfo> {
    let w = gray.width() as usize;
    let h = gray.height() as usize;
    if w < 80 || h < 60 {
        return Vec::new();
    }

    // Require contiguous horizontal line segments (>= 4% of page width, min 14 px)
    // so scattered beams, chords, noteheads, and text cannot form phantom TAB lines.
    let min_run_len = (w as f32 * 0.04).max(14.0) as usize;
    let mut run_counts = vec![0usize; h];
    let mut raw_counts = vec![0usize; h];
    let mut row_x0 = vec![w; h];
    let mut row_x1 = vec![0usize; h];

    for y in 0..h {
        let mut raw_cnt = 0usize;
        let mut run_cnt = 0usize;
        let mut min_x = w;
        let mut max_x = 0usize;
        let mut cur_run = 0usize;
        let mut cur_start = 0usize;

        for x in 0..=w {
            let is_line_px = x < w && {
                let p = gray.get_pixel(x as u32, y as u32)[0];
                if p < 185 {
                    raw_cnt += 1;
                }
                p < 175
            };
            if is_line_px {
                if cur_run == 0 {
                    cur_start = x;
                }
                cur_run += 1;
            } else if cur_run > 0 {
                if cur_run >= min_run_len {
                    run_cnt += cur_run;
                    min_x = min_x.min(cur_start);
                    max_x = max_x.max(x - 1);
                }
                cur_run = 0;
            }
        }
        raw_counts[y] = raw_cnt;
        run_counts[y] = run_cnt;
        row_x0[y] = min_x;
        row_x1[y] = max_x;
    }

    // Pick sharp long horizontal line peaks (>= 35% page width of contiguous segments)
    let min_line_pixels = (w as f32 * 0.35).max(40.0) as usize;
    let min_peak_span = (w as f32 * 0.38).max(40.0) as usize;
    let mut line_peaks: Vec<(f32, usize, usize)> = Vec::new();
    let mut y = 1usize;
    while y + 1 < h {
        if run_counts[y] >= min_line_pixels {
            let mut sum_w = 0.0f32;
            let mut sum_y = 0.0f32;
            let mut max_row_run = 0usize;
            let mut best_x0 = w;
            let mut best_x1 = 0usize;
            let mut end_y = y;
            while end_y < h && run_counts[end_y] >= min_line_pixels {
                let wt = run_counts[end_y] as f32;
                sum_w += wt;
                sum_y += end_y as f32 * wt;
                max_row_run = max_row_run.max(run_counts[end_y]);
                best_x0 = best_x0.min(row_x0[end_y]);
                best_x1 = best_x1.max(row_x1[end_y]);
                end_y += 1;
            }
            let thickness = end_y - y;
            let span = best_x1.saturating_sub(best_x0) + 1;
            if thickness <= 5
                && span >= min_peak_span
                && max_row_run as f32 >= span as f32 * 0.50
            {
                line_peaks.push((sum_y / sum_w.max(1.0), best_x0, best_x1));
            }
            y = end_y + 1;
        } else {
            y += 1;
        }
    }

    // Group contiguous evenly-spaced peaks into staves
    let mut staves = Vec::new();
    let mut i = 0usize;
    while i < line_peaks.len() {
        let mut group = vec![line_peaks[i]];
        let mut expected_gap: Option<f32> = None;
        let mut j = i + 1;
        while j < line_peaks.len() {
            let gap = line_peaks[j].0 - group.last().unwrap().0;
            if gap < 7.0 || gap > 45.0 {
                break;
            }
            if let Some(eg) = expected_gap {
                if (gap - eg).abs() > eg * 0.15 {
                    break;
                }
                expected_gap = Some((eg * (group.len() - 1) as f32 + gap) / group.len() as f32);
            } else {
                expected_gap = Some(gap);
            }
            group.push(line_peaks[j]);
            j += 1;
        }

        let num_strings = group.len();
        if num_strings == 6 || (num_strings == 4 && expected_gap.unwrap_or(0.0) >= 11.0) {
            let y_lines: Vec<f32> = group.iter().map(|g| g.0).collect();
            let gap = expected_gap.unwrap_or(12.0);
            let min_x0 = group.iter().map(|g| g.1).min().unwrap_or(0);
            let max_x0 = group.iter().map(|g| g.1).max().unwrap_or(0);
            let min_x1 = group.iter().map(|g| g.2).min().unwrap_or(w - 1);
            let max_x1 = group.iter().map(|g| g.2).max().unwrap_or(w - 1);
            let x0 = min_x0;
            let x1 = max_x1;
            let span = x1.saturating_sub(x0) + 1;

            // 1. Margin alignment: TAB string lines share aligned start/end X margins
            let margins_aligned = (max_x0.saturating_sub(min_x0) as f32) <= span as f32 * 0.12
                && (max_x1.saturating_sub(min_x1) as f32) <= span as f32 * 0.12;

            // 2. Inter-line whitespace contrast: gaps between staff lines must be predominantly clear
            let clean_gaps = (0..num_strings - 1).all(|k| {
                let mid_y = ((y_lines[k] + y_lines[k + 1]) * 0.5)
                    .round()
                    .clamp(0.0, (h - 1) as f32) as usize;
                let mut dark_mid = 0usize;
                for xx in x0..=x1 {
                    if gray.get_pixel(xx as u32, mid_y as u32)[0] < 175 {
                        dark_mid += 1;
                    }
                }
                (dark_mid as f32 / span.max(1) as f32) < 0.25
            });

            // 3. Reject 4-line candidates if a fainter/broken 5th staff line exists at +/- gap
            let mut has_faint_fifth_line = false;
            if num_strings == 4 {
                for cand_y in [y_lines[0] - gap, y_lines[3] + gap] {
                    if cand_y >= 2.0 && cand_y <= (h.saturating_sub(3)) as f32 {
                        let yc = cand_y.round() as usize;
                        for yy in yc.saturating_sub(2)..=(yc + 2).min(h - 1) {
                            let mut dark = 0usize;
                            for xx in x0..=x1 {
                                if gray.get_pixel(xx as u32, yy as u32)[0] < 185 {
                                    dark += 1;
                                }
                            }
                            if dark as f32 >= span as f32 * 0.22 {
                                has_faint_fifth_line = true;
                                break;
                            }
                        }
                    }
                    if has_faint_fifth_line {
                        break;
                    }
                }
            }

            let y_top = (y_lines[0] - gap * 0.6).max(0.0) / h as f32;
            let y_bot = (y_lines[num_strings - 1] + gap * 0.6).min(h as f32) / h as f32;

            // 4. Skip if ANY existing Segnet system (including grandstaff!) overlaps this 4-line region
            let overlaps_existing_system = existing_systems
                .iter()
                .any(|sys| y_top <= sys.bbox[3] && y_bot >= sys.bbox[1]);

            if margins_aligned
                && clean_gaps
                && (num_strings == 6 || (!has_faint_fifth_line && !overlaps_existing_system))
            {
                staves.push(TabStaffInfo {
                    y_lines,
                    x0,
                    x1,
                    line_gap: gap,
                    bbox: [
                        x0 as f32 / w as f32,
                        y_top,
                        x1 as f32 / w as f32,
                        y_bot,
                    ],
                    num_strings,
                });
            }
        }
        i = j;
    }

    staves
}

/// Extracts fret events (`0..=24`) positioned on each string of a TAB staff.
pub fn extract_tab_events(gray: &GrayImage, staff: &TabStaffInfo) -> Vec<TabEvent> {
    if staff.y_lines.len() < 4 || staff.x1 <= staff.x0 + 16 {
        return Vec::new();
    }
    let w = gray.width() as usize;
    let h = gray.height() as usize;
    let y0 = (staff.y_lines[0] - staff.line_gap * 0.65).max(0.0) as usize;
    let y1 = (staff.y_lines[staff.num_strings - 1] + staff.line_gap * 0.65).min((h - 1) as f32) as usize;
    let box_h = y1.saturating_sub(y0) + 1;
    let box_w = staff.x1 - staff.x0 + 1;
    if box_h < 12 || box_w < 20 {
        return Vec::new();
    }

    // 1. Detect vertical barlines spanning top..bottom line
    let span_top = (staff.y_lines[0] as usize).max(y0);
    let span_bot = (staff.y_lines[staff.num_strings - 1] as usize).min(y1);
    let span_h = (span_bot.saturating_sub(span_top) + 1).max(1);
    let mut bar_xs = Vec::new();
    let mut x = staff.x0 + 6;
    while x + 4 < staff.x1 {
        let mut dark = 0usize;
        for yy in span_top..=span_bot {
            if gray.get_pixel(x as u32, yy as u32)[0] < 165 {
                dark += 1;
            }
        }
        if dark * 100 >= span_h * 74 {
            // Confirm it's thin barline rather than wide text
            let mut run = 1usize;
            while x + run < staff.x1 && run < 6 {
                let mut d2 = 0usize;
                for yy in span_top..=span_bot {
                    if gray.get_pixel((x + run) as u32, yy as u32)[0] < 165 {
                        d2 += 1;
                    }
                }
                if d2 * 100 >= span_h * 65 {
                    run += 1;
                } else {
                    break;
                }
            }
            if run <= 4 {
                bar_xs.push(x + run / 2);
            }
            x += run + 6;
        } else {
            x += 1;
        }
    }

    // 2. Build line-suppressed local binary mask (1 = foreground digit ink)
    let mut ink = vec![false; box_w * box_h];
    for yy in y0..=y1 {
        let ly = yy - y0;
        let near_staff_line = staff
            .y_lines
            .iter()
            .any(|&yl| (yy as f32 - yl).abs() <= 1.25);
        for xx in staff.x0..=staff.x1 {
            let lx = xx - staff.x0;
            let pix = gray.get_pixel(xx as u32, yy as u32)[0];
            if pix >= 172 {
                continue;
            }
            if near_staff_line {
                // Keep pixel if glyph ink continues above or below (diagonal strokes included!)
                let mut has_support = false;
                for ox in -2isize..=2 {
                    let nx = xx as isize + ox;
                    if nx < 0 || nx >= w as isize {
                        continue;
                    }
                    let ux = nx as u32;
                    if (yy >= 2 && gray.get_pixel(ux, (yy - 2) as u32)[0] < 175)
                        || (yy >= 3 && gray.get_pixel(ux, (yy - 3) as u32)[0] < 175)
                        || (yy + 2 < h && gray.get_pixel(ux, (yy + 2) as u32)[0] < 175)
                        || (yy + 3 < h && gray.get_pixel(ux, (yy + 3) as u32)[0] < 175)
                    {
                        has_support = true;
                        break;
                    }
                }
                if has_support {
                    ink[ly * box_w + lx] = true;
                }
            } else {
                ink[ly * box_w + lx] = true;
            }
        }
    }

    // Erase barline columns from ink mask so barlines aren't mistaken for '1'
    for &bx in &bar_xs {
        let rel = bx.saturating_sub(staff.x0);
        for dx in rel.saturating_sub(2)..=(rel + 2).min(box_w - 1) {
            for ly in 0..box_h {
                ink[ly * box_w + dx] = false;
            }
        }
    }

    // 3. Extract connected components near each string line
    let mut visited = vec![false; box_w * box_h];
    #[derive(Clone)]
    struct Glyph {
        x0: usize,
        x1: usize,
        string_idx: usize,
        digit: u8,
    }
    let mut glyphs: Vec<Glyph> = Vec::new();
    let max_glyph_h = (staff.line_gap * 1.15).max(10.0);
    let max_glyph_w = (staff.line_gap * 1.1).max(10.0);

    for ly in 0..box_h {
        for lx in 0..box_w {
            let idx = ly * box_w + lx;
            if !ink[idx] || visited[idx] {
                continue;
            }
            let mut stack = vec![(lx, ly)];
            visited[idx] = true;
            let (mut gx0, mut gy0, mut gx1, mut gy1) = (lx, ly, lx, ly);
            let mut pixels = 0usize;
            while let Some((cx, cy)) = stack.pop() {
                pixels += 1;
                gx0 = gx0.min(cx);
                gy0 = gy0.min(cy);
                gx1 = gx1.max(cx);
                gy1 = gy1.max(cy);
                for dy in -1isize..=1 {
                    for dx in -1isize..=1 {
                        if dx == 0 && dy == 0 {
                            continue;
                        }
                        let nx = cx as isize + dx;
                        let ny = cy as isize + dy;
                        if nx >= 0 && nx < box_w as isize && ny >= 0 && ny < box_h as isize {
                            let nidx = ny as usize * box_w + nx as usize;
                            if ink[nidx] && !visited[nidx] {
                                visited[nidx] = true;
                                stack.push((nx as usize, ny as usize));
                            }
                        }
                    }
                }
            }
            let gw = gx1 - gx0 + 1;
            let gh = gy1 - gy0 + 1;
            if pixels < 5 || gh < 4 || gh as f32 > max_glyph_h || gw as f32 > max_glyph_w {
                continue;
            }
            // Skip wide left "TAB" clef letters near start edge
            let abs_x = staff.x0 + gx0;
            if abs_x < staff.x0 + (staff.line_gap * 2.4) as usize && gh as f32 > staff.line_gap * 0.9 {
                continue;
            }
            let cy_abs = y0 as f32 + (gy0 + gy1) as f32 * 0.5;
            let mut best_s = 0usize;
            let mut best_dist = f32::MAX;
            for (s, &sy) in staff.y_lines.iter().enumerate() {
                let d = (cy_abs - sy).abs();
                if d < best_dist {
                    best_dist = d;
                    best_s = s;
                }
            }
            if best_dist > staff.line_gap * 0.42 {
                continue;
            }
            let digit = classify_digit(&ink, box_w, gx0, gy0, gx1, gy1);
            glyphs.push(Glyph {
                x0: gx0,
                x1: gx1,
                string_idx: best_s,
                digit,
            });
        }
    }

    // 4. Sort left-to-right and merge 2-digit fret numbers on the same string
    glyphs.sort_by_key(|g| (g.x0, g.string_idx));
    let mut used = vec![false; glyphs.len()];
    let mut events = Vec::new();
    let merge_dx = (staff.line_gap * 0.85).max(5.0) as usize;

    for idx in 0..glyphs.len() {
        if used[idx] {
            continue;
        }
        used[idx] = true;
        let g = &glyphs[idx];
        let mut fret = g.digit;
        let mut end_x = g.x1;

        // Check immediately following digit on same string
        for j in (idx + 1)..glyphs.len() {
            if used[j] {
                continue;
            }
            let g2 = &glyphs[j];
            if g2.x0 > end_x + merge_dx {
                break;
            }
            if g2.string_idx == g.string_idx && g2.x0 >= g.x0 {
                let combined = fret as u16 * 10 + g2.digit as u16;
                if combined <= 24 {
                    fret = combined as u8;
                    end_x = g2.x1;
                    used[j] = true;
                }
                break;
            }
        }

        let abs_cx = staff.x0 + (g.x0 + end_x) / 2;
        let measure_idx = bar_xs.iter().filter(|&&bx| bx < abs_cx).count();
        events.push(TabEvent {
            measure_idx,
            x_norm: abs_cx as f32 / w.max(1) as f32,
            string_num: (g.string_idx + 1) as u8,
            fret: fret.min(24),
        });
    }

    events.sort_by(|a, b| {
        a.measure_idx
            .cmp(&b.measure_idx)
            .then_with(|| a.x_norm.partial_cmp(&b.x_norm).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| a.string_num.cmp(&b.string_num))
    });
    events
}

const DIGIT_TEMPLATES: [&[&str]; 10] = [
    // 0
    &[
        ".11111.",
        "11...11",
        "1.....1",
        "1.....1",
        "1.....1",
        "1.....1",
        "1.....1",
        "11...11",
        ".11111.",
    ],
    // 1
    &[
        "...11..",
        "..111..",
        ".1.11..",
        "...11..",
        "...11..",
        "...11..",
        "...11..",
        "...11..",
        ".11111.",
    ],
    // 2
    &[
        ".11111.",
        "11...11",
        ".....11",
        "....11.",
        "..111..",
        ".11....",
        "11.....",
        "11.....",
        "1111111",
    ],
    // 3
    &[
        ".11111.",
        "11...11",
        ".....11",
        "..1111.",
        ".....11",
        ".....11",
        ".....11",
        "11...11",
        ".11111.",
    ],
    // 4
    &[
        "....11.",
        "...111.",
        "..1.11.",
        ".1..11.",
        "1...11.",
        "1111111",
        "....11.",
        "....11.",
        "....11.",
    ],
    // 5
    &[
        "1111111",
        "11.....",
        "11.....",
        "111111.",
        ".....11",
        ".....11",
        ".....11",
        "11...11",
        ".11111.",
    ],
    // 6
    &[
        ".11111.",
        "11...11",
        "11.....",
        "111111.",
        "11...11",
        "11...11",
        "11...11",
        "11...11",
        ".11111.",
    ],
    // 7
    &[
        "1111111",
        ".....11",
        "....11.",
        "...11..",
        "...11..",
        "..11...",
        "..11...",
        "..11...",
        "..11...",
    ],
    // 8
    &[
        ".11111.",
        "11...11",
        "11...11",
        ".11111.",
        "11...11",
        "11...11",
        "11...11",
        "11...11",
        ".11111.",
    ],
    // 9
    &[
        ".11111.",
        "11...11",
        "11...11",
        "11...11",
        ".111111",
        ".....11",
        ".....11",
        "11...11",
        ".11111.",
    ],
];

fn classify_digit(
    ink: &[bool],
    stride: usize,
    gx0: usize,
    gy0: usize,
    gx1: usize,
    gy1: usize,
) -> u8 {
    let gw = (gx1 - gx0 + 1).max(1);
    let gh = (gy1 - gy0 + 1).max(1);
    // Narrow tall stroke is almost always '1'
    if gh >= 5 && gw * 10 <= gh * 5 {
        return 1;
    }

    const TW: usize = 7;
    const TH: usize = 9;
    let mut patch = [false; TW * TH];
    // Preserve aspect ratio when glyph is narrower than 7:9 so '1' isn't stretched wide
    let eff_w = ((gh as f32 * (TW as f32 / TH as f32)).round() as usize).max(gw);
    let x_pad = (eff_w.saturating_sub(gw)) / 2;
    for ty in 0..TH {
        let sy = gy0 + (ty * gh) / TH;
        for tx in 0..TW {
            let ex = (tx * eff_w) / TW;
            let on = if ex >= x_pad && ex - x_pad < gw {
                let sx = gx0 + (ex - x_pad);
                ink[sy.min(gy1) * stride + sx.min(gx1)]
            } else {
                false
            };
            patch[ty * TW + tx] = on;
        }
    }

    let mut best_digit = 0u8;
    let mut best_score = i32::MIN;
    for (d, tmpl) in DIGIT_TEMPLATES.iter().enumerate() {
        let mut score = 0i32;
        for (ty, row) in tmpl.iter().enumerate() {
            for (tx, ch) in row.bytes().enumerate() {
                let t_on = ch == b'1';
                let p_on = patch[ty * TW + tx];
                score += if t_on && p_on {
                    3
                } else if !t_on && !p_on {
                    1
                } else {
                    -2
                };
            }
        }
        if score > best_score {
            best_score = score;
            best_digit = d as u8;
        }
    }
    best_digit
}

pub fn tab_to_midi(num_strings: usize, string_num: u8, fret: u8) -> (char, i8, i8) {
    let open_guitar: [i16; 6] = [64, 59, 55, 50, 45, 40]; // E4 B3 G3 D3 A2 E2
    let open_bass: [i16; 4] = [43, 38, 33, 28]; // G2 D2 A1 E1
    let idx = (string_num.saturating_sub(1)) as usize;
    let open = if num_strings == 4 {
        open_bass.get(idx).copied().unwrap_or(28)
    } else {
        open_guitar.get(idx).copied().unwrap_or(40)
    };
    let midi = (open + fret as i16).clamp(24, 108);
    let octave = ((midi / 12) - 1) as i8;
    let pc = (midi % 12) as usize;
    const STEPS: [(char, i8); 12] = [
        ('C', 0),
        ('C', 1),
        ('D', 0),
        ('E', -1),
        ('E', 0),
        ('F', 0),
        ('F', 1),
        ('G', 0),
        ('G', 1),
        ('A', 0),
        ('B', -1),
        ('B', 0),
    ];
    let (step, alter) = STEPS[pc];
    (step, alter, octave)
}

fn format_staff_tuning_xml(num_strings: usize) -> String {
    let tunings: &[(&str, i8)] = if num_strings == 4 {
        &[("E", 1), ("A", 1), ("D", 2), ("G", 2)]
    } else {
        &[("E", 2), ("A", 2), ("D", 3), ("G", 3), ("B", 3), ("E", 4)]
    };
    let mut out = format!("        <staff-details>\n          <staff-lines>{num_strings}</staff-lines>\n");
    for (line_idx, (step, oct)) in tunings.iter().enumerate() {
        out.push_str(&format!(
            "          <staff-tuning line=\"{}\"><tuning-step>{step}</tuning-step><tuning-octave>{oct}</tuning-octave></staff-tuning>\n",
            line_idx + 1
        ));
    }
    out.push_str("        </staff-details>\n");
    out
}

fn format_tab_measures_xml(
    staves: &[TabStaffInfo],
    events_per_staff: &[Vec<TabEvent>],
    target_measures: Option<usize>,
) -> String {
    let num_strings = staves.first().map(|s| s.num_strings).unwrap_or(6);
    // Flatten per-staff events into continuous measure sequence
    let mut flat_measures: Vec<Vec<&TabEvent>> = Vec::new();
    for (s_idx, _st) in staves.iter().enumerate() {
        let evs = &events_per_staff[s_idx];
        let max_m = evs.iter().map(|e| e.measure_idx + 1).max().unwrap_or(1);
        let base_m = flat_measures.len();
        flat_measures.resize_with(base_m + max_m, Vec::new);
        for ev in evs {
            flat_measures[base_m + ev.measure_idx].push(ev);
        }
    }
    let total_m = target_measures
        .unwrap_or_else(|| flat_measures.len().max(1))
        .max(1);
    while flat_measures.len() < total_m {
        flat_measures.push(Vec::new());
    }

    let mut out = String::new();
    for m_idx in 0..total_m {
        let m_num = m_idx + 1;
        out.push_str(&format!("    <measure number=\"{m_num}\">\n"));
        if m_num == 1 {
            out.push_str("      <attributes>\n        <divisions>4</divisions>\n");
            out.push_str("        <key><fifths>0</fifths></key>\n");
            out.push_str("        <time><beats>4</beats><beat-type>4</beat-type></time>\n");
            out.push_str("        <clef><sign>TAB</sign><line>5</line></clef>\n");
            out.push_str(&format_staff_tuning_xml(num_strings));
            out.push_str("      </attributes>\n");
        }
        let mut evs = flat_measures[m_idx].clone();
        evs.sort_by(|a, b| {
            a.x_norm
                .partial_cmp(&b.x_norm)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.string_num.cmp(&b.string_num))
        });

        // Group simultaneous chord notes (within x_norm <= 0.015)
        let mut slices: Vec<Vec<&TabEvent>> = Vec::new();
        for ev in evs {
            if let Some(last_slice) = slices.last_mut() {
                if (ev.x_norm - last_slice[0].x_norm).abs() <= 0.015 {
                    last_slice.push(ev);
                    continue;
                }
            }
            slices.push(vec![ev]);
        }

        if slices.is_empty() {
            out.push_str("      <note><rest/><duration>16</duration><type>whole</type></note>\n");
        } else {
            let n_slices = slices.len();
            let (dur, ntype) = match n_slices {
                1 => (16, "whole"),
                2 => (8, "half"),
                3..=4 => (4, "quarter"),
                5..=8 => (2, "eighth"),
                _ => (1, "16th"),
            };
            for slice in slices {
                for (c_idx, ev) in slice.iter().enumerate() {
                    let (step, alter, oct) = tab_to_midi(num_strings, ev.string_num, ev.fret);
                    out.push_str("      <note>\n");
                    if c_idx > 0 {
                        out.push_str("        <chord/>\n");
                    }
                    out.push_str("        <pitch>\n");
                    out.push_str(&format!("          <step>{step}</step>\n"));
                    if alter != 0 {
                        out.push_str(&format!("          <alter>{alter}</alter>\n"));
                    }
                    out.push_str(&format!("          <octave>{oct}</octave>\n"));
                    out.push_str("        </pitch>\n");
                    out.push_str(&format!("        <duration>{dur}</duration>\n"));
                    out.push_str(&format!("        <type>{ntype}</type>\n"));
                    out.push_str("        <notations><technical>\n");
                    out.push_str(&format!("          <string>{}</string>\n", ev.string_num));
                    out.push_str(&format!("          <fret>{}</fret>\n", ev.fret));
                    out.push_str("        </technical></notations>\n");
                    out.push_str("      </note>\n");
                }
            }
        }
        out.push_str("    </measure>\n");
    }
    out
}

pub fn generate_tab_only_musicxml(
    staves: &[TabStaffInfo],
    events_per_staff: &[Vec<TabEvent>],
    title: &str,
) -> String {
    let num_strings = staves.first().map(|s| s.num_strings).unwrap_or(6);
    let inst_name = if num_strings == 4 { "Bass TAB" } else { "Guitar TAB" };
    let measures = format_tab_measures_xml(staves, events_per_staff, None);
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
<!DOCTYPE score-partwise PUBLIC \"-//Recordare//DTD MusicXML 3.1 Partwise//EN\" \"http://www.musicxml.org/dtds/partwise.dtd\">\n\
<score-partwise version=\"3.1\">\n\
  <work><work-title>{title}</work-title></work>\n\
  <part-list>\n\
    <score-part id=\"P_TAB\">\n\
      <part-name>{inst_name}</part-name>\n\
    </score-part>\n\
  </part-list>\n\
  <part id=\"P_TAB\">\n\
{measures}  </part>\n\
</score-partwise>\n"
    )
}

pub fn append_tab_part_to_musicxml(
    base_xml: &str,
    staves: &[TabStaffInfo],
    events_per_staff: &[Vec<TabEvent>],
) -> String {
    if staves.is_empty() || !base_xml.contains("</part-list>") || !base_xml.contains("</score-partwise>") {
        return base_xml.to_string();
    }
    let num_strings = staves.first().map(|s| s.num_strings).unwrap_or(6);
    let inst_name = if num_strings == 4 { "Bass TAB" } else { "Guitar TAB" };
    let target_measures = base_xml
        .split("</part>")
        .next()
        .map(|p| p.matches("<measure ").count())
        .filter(|&c| c > 0);
    let measures = format_tab_measures_xml(staves, events_per_staff, target_measures);

    let part_list_entry = format!(
        "    <score-part id=\"P_TAB\">\n      <part-name>{inst_name}</part-name>\n    </score-part>\n  </part-list>"
    );
    let part_body = format!("  <part id=\"P_TAB\">\n{measures}  </part>\n</score-partwise>");

    base_xml
        .replacen("</part-list>", &part_list_entry, 1)
        .replacen("</score-partwise>", &part_body, 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Luma;

    fn draw_digit_template(img: &mut GrayImage, ox: usize, oy: usize, digit: usize) {
        let tmpl = DIGIT_TEMPLATES[digit];
        for (ry, row) in tmpl.iter().enumerate() {
            for (rx, ch) in row.bytes().enumerate() {
                if ch == b'1' {
                    for dy in 0..2 {
                        for dx in 0..2 {
                            let x = (ox + rx * 2 + dx) as u32;
                            let y = (oy + ry * 2 + dy) as u32;
                            if x < img.width() && y < img.height() {
                                img.put_pixel(x, y, Luma([10u8]));
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn test_detect_6_line_guitar_tab_and_digits() {
        let mut img = GrayImage::from_pixel(420, 200, Luma([255u8]));
        let ys = [40usize, 62, 84, 106, 128, 150];
        for &yl in &ys {
            for x in 20..400 {
                img.put_pixel(x, yl as u32, Luma([20u8]));
            }
        }
        // Barline at x = 220
        for y in 40..=150 {
            img.put_pixel(220, y, Luma([20u8]));
            img.put_pixel(221, y, Luma([20u8]));
        }
        // Fret '5' on string 1 (y=40), fret '1' + '2' = 12 on string 3 (y=84)
        draw_digit_template(&mut img, 90, 31, 5);
        draw_digit_template(&mut img, 270, 75, 1);
        draw_digit_template(&mut img, 288, 75, 2);

        let staves = detect_tab_staves(&img, &[]);
        assert_eq!(staves.len(), 1);
        assert_eq!(staves[0].num_strings, 6);

        let evs = extract_tab_events(&img, &staves[0]);
        assert!(
            evs.iter().any(|e| e.string_num == 1 && e.fret == 5 && e.measure_idx == 0),
            "expected fret 5 on string 1 in m0; got {evs:?}"
        );
        assert!(
            evs.iter().any(|e| e.string_num == 3 && e.fret == 12 && e.measure_idx == 1),
            "expected fret 12 on string 3 in m1; got {evs:?}"
        );

        let xml = generate_tab_only_musicxml(&staves, &[evs], "Test TAB");
        assert!(xml.contains("<sign>TAB</sign>"));
        assert!(xml.contains("<fret>12</fret>"));
        assert!(xml.contains("<string>3</string>"));
    }

    #[test]
    fn test_tab_musicxml_generation_and_append() {
        let base = "<?xml version=\"1.0\"?>\n<score-partwise version=\"3.1\">\n  <part-list>\n    <score-part id=\"P1\"><part-name>Guitar</part-name></score-part>\n  </part-list>\n  <part id=\"P1\">\n    <measure number=\"1\"></measure>\n    <measure number=\"2\"></measure>\n  </part>\n</score-partwise>\n";
        let staff = TabStaffInfo {
            y_lines: vec![40.0, 60.0, 80.0, 100.0, 120.0, 140.0],
            x0: 20,
            x1: 380,
            line_gap: 20.0,
            bbox: [0.05, 0.1, 0.95, 0.8],
            num_strings: 6,
        };
        let evs = vec![
            TabEvent {
                measure_idx: 0,
                x_norm: 0.25,
                string_num: 1,
                fret: 0,
            },
            TabEvent {
                measure_idx: 1,
                x_norm: 0.65,
                string_num: 6,
                fret: 3,
            },
        ];
        let combined = append_tab_part_to_musicxml(base, &[staff], &[evs]);
        assert!(combined.contains("<score-part id=\"P_TAB\">"));
        assert!(combined.contains("<part id=\"P_TAB\">"));
        assert!(combined.contains("<fret>3</fret>"));
        assert_eq!(combined.matches("<part ").count(), 2);
    }

    #[test]
    fn test_rejects_broken_5_line_staff_as_bass_tab() {
        let mut img = GrayImage::from_pixel(440, 200, Luma([255u8]));
        // 4 crisp lines + 1 fainter/dashed 5th line at y = 120
        for &yl in &[40u32, 60, 80, 100] {
            for x in 25..410 {
                img.put_pixel(x, yl, Luma([20u8]));
            }
        }
        // Dashed 5th line covering ~35% of the span with dark ink (< 185)
        for x in 25..410 {
            if (x / 6) % 3 == 0 {
                img.put_pixel(x, 120, Luma([90u8]));
            }
        }
        let staves = detect_tab_staves(&img, &[]);
        assert!(
            staves.is_empty(),
            "expected broken 5-line staff NOT to be misdetected as Bass TAB; got {staves:?}"
        );
    }

    #[test]
    fn test_rejects_4_line_overlap_with_grandstaff() {
        let mut img = GrayImage::from_pixel(440, 220, Luma([255u8]));
        for &yl in &[110u32, 126, 142, 158] {
            for x in 25..410 {
                img.put_pixel(x, yl, Luma([20u8]));
            }
        }
        let grand_sys = DetectedSystem {
            canvas_gray: GrayImage::new(8, 8),
            is_grandstaff: true,
            bbox: [0.05, 0.2, 0.95, 0.85],
            visual_bar_count: 2,
            visual_barline_xs: Vec::new(),
            header_end_x: 0.1,
            system_group: 0,
            part_slot: 0,
            chunk_idx: 0,
            total_chunks: 1,
            has_prepended_header: false,
            has_left_clef: true,
        };
        let staves = detect_tab_staves(&img, &[grand_sys]);
        assert!(
            staves.is_empty(),
            "expected 4-line candidate overlapping grandstaff to be rejected; got {staves:?}"
        );
    }

    #[test]
    fn test_rejects_scattered_beams_and_text() {
        let mut img = GrayImage::from_pixel(440, 200, Luma([255u8]));
        // 4 evenly spaced rows made of short 6px dashes (staccato/lyrics/scattered notes)
        for &yl in &[40u32, 60, 80, 100] {
            for x in 25..410 {
                if x % 10 < 6 {
                    img.put_pixel(x, yl, Luma([20u8]));
                }
            }
        }
        let staves = detect_tab_staves(&img, &[]);
        assert!(
            staves.is_empty(),
            "expected scattered short dashes NOT to trigger TAB detection; got {staves:?}"
        );
    }

    #[test]
    fn test_detects_genuine_4_line_bass_tab() {
        let mut img = GrayImage::from_pixel(440, 200, Luma([255u8]));
        for &yl in &[45u32, 67, 89, 111] {
            for x in 25..410 {
                img.put_pixel(x, yl, Luma([20u8]));
            }
        }
        for y in 45..=111 {
            img.put_pixel(220, y, Luma([20u8]));
        }
        draw_digit_template(&mut img, 90, 36, 3);
        draw_digit_template(&mut img, 270, 80, 5);

        let staves = detect_tab_staves(&img, &[]);
        assert_eq!(staves.len(), 1);
        assert_eq!(staves[0].num_strings, 4);

        let evs = extract_tab_events(&img, &staves[0]);
        assert!(
            evs.iter().any(|e| e.string_num == 1 && e.fret == 3 && e.measure_idx == 0),
            "expected fret 3 on bass string 1; got {evs:?}"
        );
        assert!(
            evs.iter().any(|e| e.string_num == 3 && e.fret == 5 && e.measure_idx == 1),
            "expected fret 5 on bass string 3; got {evs:?}"
        );
    }
}
