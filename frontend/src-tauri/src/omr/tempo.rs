use image::GrayImage;

use super::tempo_templates::{DIGIT_H, DIGIT_TEMPLATES, DIGIT_W, WORD_H, WORD_TEMPLATES, WORD_W};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectedTempo {
    pub word: Option<String>,
    pub bpm: u16,
    pub beat_unit: &'static str, // "quarter" | "eighth" | "half"
    pub dotted: bool,
    pub explicit_metronome: bool,
}

#[derive(Debug, Clone, Copy)]
struct Blob {
    x0: usize,
    y0: usize,
    x1: usize, // exclusive
    y1: usize, // exclusive
    area: usize,
}

impl Blob {
    fn w(&self) -> usize {
        self.x1.saturating_sub(self.x0)
    }
    fn h(&self) -> usize {
        self.y1.saturating_sub(self.y0)
    }
    fn cy(&self) -> f32 {
        (self.y0 + self.y1) as f32 * 0.5
    }
}

/// Detects printed tempo words (e.g. `Allegretto`, `Vivace`, `Allegro`) and explicit metronome
/// markings (e.g. `(♩ = 140)`, `♩ = 120`) from the header region directly above System 1.
/// Runs 100% offline in pure Rust in < 5 ms with zero external dependencies.
pub fn detect_tempo_above_first_system(
    gray: &GrayImage,
    sys0_top_y: usize,
    sys0_left_x: usize,
    sys0_right_x: usize,
    unit_size: f32,
) -> Option<DetectedTempo> {
    let (img_w, img_h) = gray.dimensions();
    let wi = img_w as usize;
    let hi = img_h as usize;
    if wi < 64 || hi < 64 || sys0_top_y < 20 {
        return None;
    }

    let u = unit_size.clamp(10.0, 42.0);
    let y0 = sys0_top_y.saturating_sub((u * 11.5).round() as usize);
    let y1 = (sys0_top_y + (u * 0.45).round() as usize).min(hi);
    let x0 = sys0_left_x.saturating_sub((u * 3.0).round() as usize);
    let sys_w = sys0_right_x.saturating_sub(sys0_left_x).max(200);
    let x1 = (sys0_left_x + (sys_w * 3) / 5).min(wi);

    if y1 <= y0 + 18 || x1 <= x0 + 40 {
        return None;
    }

    let cw = x1 - x0;
    let ch = y1 - y0;

    // Binarize header crop, masking out any long horizontal staff line touching the very bottom edge
    let mut bw = vec![0u8; cw * ch];
    for y in 0..ch {
        let sy = (y0 + y) as u32;
        let row = y * cw;
        let mut row_ink = 0usize;
        for x in 0..cw {
            let v = gray.get_pixel((x0 + x) as u32, sy)[0];
            if v < 175 {
                bw[row + x] = 1;
                row_ink += 1;
            }
        }
        // Clear full-width staff lines near the bottom of the header strip
        if y + 18 >= ch && row_ink * 3 >= cw {
            for x in 0..cw {
                bw[row + x] = 0;
            }
        }
    }

    let blobs = extract_blobs(&bw, cw, ch);
    if blobs.is_empty() {
        return None;
    }

    let metronome = detect_metronome(&bw, cw, &blobs);
    let word_hit = detect_tempo_word(&bw, cw, &blobs);

    match (word_hit, metronome) {
        (Some((word, _default_bpm)), Some((bpm, beat_unit, dotted))) => Some(DetectedTempo {
            word: Some(word.to_string()),
            bpm,
            beat_unit,
            dotted,
            explicit_metronome: true,
        }),
        (None, Some((bpm, beat_unit, dotted))) => Some(DetectedTempo {
            word: None,
            bpm,
            beat_unit,
            dotted,
            explicit_metronome: true,
        }),
        (Some((word, default_bpm)), None) => Some(DetectedTempo {
            word: Some(word.to_string()),
            bpm: default_bpm,
            beat_unit: "quarter",
            dotted: false,
            explicit_metronome: false,
        }),
        (None, None) => None,
    }
}

fn extract_blobs(bw: &[u8], w: usize, h: usize) -> Vec<Blob> {
    let mut visited = vec![0u8; w * h];
    let mut queue: Vec<(usize, usize)> = Vec::with_capacity(256);
    let mut blobs: Vec<Blob> = Vec::new();

    for y in 0..h {
        for x in 0..w {
            let idx = y * w + x;
            if bw[idx] == 0 || visited[idx] != 0 {
                continue;
            }
            visited[idx] = 1;
            queue.clear();
            queue.push((x, y));
            let mut head = 0usize;
            let mut x0 = x;
            let mut y0 = y;
            let mut x1 = x + 1;
            let mut y1 = y + 1;

            while head < queue.len() {
                let (cx, cy) = queue[head];
                head += 1;
                if cx < x0 {
                    x0 = cx;
                }
                if cy < y0 {
                    y0 = cy;
                }
                if cx + 1 > x1 {
                    x1 = cx + 1;
                }
                if cy + 1 > y1 {
                    y1 = cy + 1;
                }
                let ny0 = cy.saturating_sub(1);
                let ny1 = (cy + 1).min(h - 1);
                let nx0 = cx.saturating_sub(1);
                let nx1 = (cx + 1).min(w - 1);
                for ny in ny0..=ny1 {
                    let nrow = ny * w;
                    for nx in nx0..=nx1 {
                        let nidx = nrow + nx;
                        if bw[nidx] != 0 && visited[nidx] == 0 {
                            visited[nidx] = 1;
                            queue.push((nx, ny));
                        }
                    }
                }
            }

            let area = queue.len();
            if area >= 6 {
                blobs.push(Blob {
                    x0,
                    y0,
                    x1,
                    y1,
                    area,
                });
            }
        }
    }
    blobs
}

/// Detects an explicit `= NNN` metronome marking (e.g. `♩ = 140`).
/// Returns `(quarter_bpm, beat_unit, dotted)`.
fn detect_metronome(bw: &[u8], w: usize, blobs: &[Blob]) -> Option<(u16, &'static str, bool)> {
    // 1. Collect candidate horizontal bars for '='
    let mut bars: Vec<Blob> = Vec::new();
    for &b in blobs {
        let bw_ = b.w();
        let bh_ = b.h();
        if (7..=42).contains(&bw_)
            && (2..=12).contains(&bh_)
            && bw_ * 10 >= bh_ * 16
            && b.area * 100 >= bw_ * bh_ * 40
        {
            bars.push(b);
        }
    }

    let mut eq_boxes: Vec<(usize, usize, usize, usize)> = Vec::new();
    for i in 0..bars.len() {
        for j in (i + 1)..bars.len() {
            let (a, b) = if bars[i].y0 <= bars[j].y0 {
                (bars[i], bars[j])
            } else {
                (bars[j], bars[i])
            };
            let gap = b.y0 as isize - a.y1 as isize;
            let dx = (a.x0 as isize - b.x0 as isize).abs();
            let dw = (a.w() as isize - b.w() as isize).abs();
            if (0..=18).contains(&gap) && dx <= 7 && dw <= 8 {
                eq_boxes.push((a.x0.min(b.x0), a.y0, a.x1.max(b.x1), b.y1));
            }
        }
    }

    // 1b. Also detect single merged '=' blobs where top & bottom horizontal bars touch by 1px
    for &b in blobs {
        let bw_ = b.w();
        let bh_ = b.h();
        if (10..=42).contains(&bw_) && (7..=24).contains(&bh_) && bw_ * 10 >= bh_ * 11 {
            // Check horizontal ink density in top band, middle band, bottom band
            let mut row_fill = vec![0.0f32; bh_];
            for ry in 0..bh_ {
                let row = (b.y0 + ry) * w;
                let mut cnt = 0usize;
                for rx in 0..bw_ {
                    if bw[row + b.x0 + rx] != 0 {
                        cnt += 1;
                    }
                }
                row_fill[ry] = cnt as f32 / bw_ as f32;
            }
            let third = (bh_ / 3).max(1);
            let top_max = row_fill[..third].iter().copied().fold(0.0f32, f32::max);
            let bot_max = row_fill[bh_ - third..]
                .iter()
                .copied()
                .fold(0.0f32, f32::max);
            let mid_min = row_fill[third..(bh_ - third).max(third + 1)]
                .iter()
                .copied()
                .fold(1.0f32, f32::min);
            if top_max >= 0.55 && bot_max >= 0.55 && mid_min <= top_max.min(bot_max) * 0.72 {
                eq_boxes.push((b.x0, b.y0, b.x1, b.y1));
            }
        }
    }

    let mut best_result: Option<(f32, u16, &'static str, bool)> = None;

    for (ex0, ey0, ex1, ey1) in eq_boxes {
        let eq_cy = (ey0 + ey1) as f32 * 0.5;
        let mut cands: Vec<Blob> = blobs
            .iter()
            .copied()
            .filter(|b| {
                b.x0 >= ex1.saturating_sub(2)
                    && b.x0 <= ex1 + 150
                    && (12..=58).contains(&b.h())
                    && (4..=42).contains(&b.w())
                    && (b.cy() - eq_cy).abs() <= 20.0
            })
            .collect();
        cands.sort_by_key(|b| b.x0);

        // Keep only the contiguous digit group immediately after '=' (exclude closing ')')
        let mut digits: Vec<Blob> = Vec::new();
        for b in cands {
            // Stop at a taller thin closing parenthesis ')' or big gap
            if !digits.is_empty() {
                let prev = *digits.last().unwrap();
                let gap = b.x0.saturating_sub(prev.x1);
                let prev_h = prev.h();
                if gap > prev_h.max(24) {
                    break;
                }
                // Closing ')' is notably taller & thinner than the preceding digits
                if digits.len() >= 2 && b.h() >= prev_h + 5 && b.w() * 3 <= b.h() {
                    break;
                }
            }
            digits.push(b);
            if digits.len() >= 3 {
                break;
            }
        }

        if digits.len() < 2 {
            continue;
        }

        let mut num_val: u32 = 0;
        let mut score_sum = 0.0f32;
        let mut all_ok = true;
        for d in &digits {
            let (dig, sc) = classify_digit(bw, w, *d);
            if sc < 0.42 {
                all_ok = false;
                break;
            }
            num_val = num_val * 10 + dig as u32;
            score_sum += sc;
        }
        if !all_ok {
            continue;
        }

        // Check for a small augmentation dot between notehead and '=' (e.g. dotted quarter = 60)
        let dotted = blobs.iter().any(|b| {
            b.x0 >= ex0.saturating_sub(30)
                && b.x1 <= ex0 + 2
                && (2..=9).contains(&b.w())
                && (2..=9).contains(&b.h())
                && (b.cy() - eq_cy).abs() <= 14.0
        });

        let raw_bpm = num_val as u16;
        if !(40..=240).contains(&raw_bpm) {
            continue;
        }
        let quarter_bpm = if dotted {
            ((raw_bpm as u32 * 3) / 2).clamp(40, 220) as u16
        } else {
            raw_bpm.clamp(40, 220)
        };
        let avg_score = score_sum / digits.len() as f32;
        if best_result.map(|(bs, _, _, _)| avg_score > bs).unwrap_or(true) {
            best_result = Some((avg_score, quarter_bpm, "quarter", dotted));
        }
    }

    best_result.map(|(_, bpm, unit, dotted)| (bpm, unit, dotted))
}

fn classify_digit(bw: &[u8], img_w: usize, b: Blob) -> (u8, f32) {
    let sample = resize_blob_area(bw, img_w, b, DIGIT_W, DIGIT_H);
    let ar = b.w() as f32 / b.h().max(1) as f32;

    let mut best_d = 0u8;
    let mut best_sc = -1.0f32;
    for d in 0..10usize {
        let mut sc = -1.0f32;
        for tmpl in &DIGIT_TEMPLATES[d] {
            let c = zncc(&sample, tmpl);
            if c > sc {
                sc = c;
            }
        }
        if d == 1 && ar < 0.55 {
            sc += 0.08;
        }
        if d != 1 && ar < 0.42 {
            sc -= 0.15;
        }
        if sc > best_sc {
            best_sc = sc;
            best_d = d as u8;
        }
    }
    (best_d, best_sc)
}

/// Detects classical Italian tempo words (`Allegretto`, `Allegro`, `Vivace`, `Andante`, etc.).
fn detect_tempo_word(bw: &[u8], img_w: usize, blobs: &[Blob]) -> Option<(&'static str, u16)> {
    // Keep letter-sized blobs
    let mut chars: Vec<Blob> = blobs
        .iter()
        .copied()
        .filter(|b| (3..=55).contains(&b.w()) && (8..=56).contains(&b.h()))
        .collect();
    if chars.len() < 3 {
        return None;
    }
    chars.sort_by_key(|b| b.x0);

    // Group into horizontal words
    let mut words: Vec<(Blob, usize)> = Vec::new(); // (merged_bbox, blob_count)
    for ch in chars {
        let mut merged = false;
        for (wb, cnt) in &mut words {
            let dy = (wb.cy() - ch.cy()).abs();
            let gap = ch.x0 as isize - wb.x1 as isize;
            if dy <= 16.0 && (-4..=18).contains(&gap) {
                wb.x0 = wb.x0.min(ch.x0);
                wb.y0 = wb.y0.min(ch.y0);
                wb.x1 = wb.x1.max(ch.x1);
                wb.y1 = wb.y1.max(ch.y1);
                wb.area += ch.area;
                *cnt += 1;
                merged = true;
                break;
            }
        }
        if !merged {
            words.push((ch, 1));
        }
    }

    let mut overall_best: Option<(f32, &'static str, u16)> = None;

    for (wb, cnt) in words {
        if cnt < 3 || !(55..=360).contains(&wb.w()) || !(14..=56).contains(&wb.h()) {
            continue;
        }
        let ar = wb.w() as f32 / wb.h().max(1) as f32;
        let sample = resize_blob_area(bw, img_w, wb, WORD_W, WORD_H);

        let mut best_sc = -1.0f32;
        let mut second_sc = -1.0f32;
        let mut best_entry: Option<(&'static str, u16)> = None;

        for wt in WORD_TEMPLATES {
            let mut w_sc = -1.0f32;
            for (fi, tmpl) in wt.bitmaps.iter().enumerate() {
                let tar = wt.aspect_ratios[fi];
                if (ar - tar).abs() / ar.max(tar).max(0.1) > 0.36 {
                    continue;
                }
                let c = zncc(&sample, tmpl);
                if c > w_sc {
                    w_sc = c;
                }
            }
            if w_sc > best_sc {
                second_sc = best_sc;
                best_sc = w_sc;
                best_entry = Some((wt.word, wt.default_bpm));
            } else if w_sc > second_sc {
                second_sc = w_sc;
            }
        }

        if let Some((word, bpm)) = best_entry {
            if best_sc >= 0.32 && (best_sc - second_sc) >= 0.04 {
                if overall_best.map(|(s, _, _)| best_sc > s).unwrap_or(true) {
                    overall_best = Some((best_sc, word, bpm));
                }
            }
        }
    }

    overall_best.map(|(_, word, bpm)| (word, bpm))
}

fn resize_blob_area(bw: &[u8], img_w: usize, b: Blob, tw: usize, th: usize) -> Vec<f32> {
    let sw = b.w().max(1);
    let sh = b.h().max(1);
    let mut out = vec![0.0f32; tw * th];
    for ty in 0..th {
        let sy0 = (ty * sh) / th;
        let sy1 = (((ty + 1) * sh) / th).max(sy0 + 1).min(sh);
        for tx in 0..tw {
            let sx0 = (tx * sw) / tw;
            let sx1 = (((tx + 1) * sw) / tw).max(sx0 + 1).min(sw);
            let mut sum = 0u32;
            let mut cnt = 0u32;
            for sy in sy0..sy1 {
                let row = (b.y0 + sy) * img_w;
                for sx in sx0..sx1 {
                    sum += bw[row + b.x0 + sx] as u32;
                    cnt += 1;
                }
            }
            out[ty * tw + tx] = (sum as f32 / cnt.max(1) as f32) * 255.0;
        }
    }
    out
}

fn zncc(a: &[f32], b: &[u8]) -> f32 {
    let n = a.len().min(b.len());
    if n == 0 {
        return -1.0;
    }
    let nf = n as f32;
    let mut ma = 0.0f32;
    let mut mb = 0.0f32;
    for i in 0..n {
        ma += a[i];
        mb += b[i] as f32;
    }
    ma /= nf;
    mb /= nf;

    let mut num = 0.0f32;
    let mut da = 0.0f32;
    let mut db = 0.0f32;
    for i in 0..n {
        let va = a[i] - ma;
        let vb = b[i] as f32 - mb;
        num += va * vb;
        da += va * va;
        db += vb * vb;
    }
    let denom = (da * db).sqrt();
    if denom < 1e-5 {
        -1.0
    } else {
        num / denom
    }
}
