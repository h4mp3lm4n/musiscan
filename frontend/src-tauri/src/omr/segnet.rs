use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, GrayImage, Luma, Rgb, RgbImage};
use ndarray::Array4;
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;
use std::path::Path;

use super::tempo::{detect_tempo_above_first_system, DetectedTempo};

pub const SEGNET_WIN: usize = 320;
pub const TR_OMR_HEIGHT: u32 = 256;
pub const TR_OMR_WIDTH: u32 = 1280;

#[derive(Debug, Clone)]
pub struct DetectedSystem {
    pub canvas_gray: GrayImage, // exact 1280x256 white-padded grayscale ready for encoder
    pub is_grandstaff: bool,
    pub bbox: [f32; 4], // normalized [x0, y0, x1, y1] in 0.0..=1.0 on deskewed page
    pub visual_bar_count: usize, // tilt-tolerant visual barlines detected across this system
}

pub struct ExtractedPageSystems {
    pub systems: Vec<DetectedSystem>,
    pub cv_overlay_data_url: Option<String>,
    pub detected_tempo: Option<DetectedTempo>,
}

pub struct SegnetMasks {
    pub width: usize,
    pub height: usize,
    pub stems_rests: Vec<u8>,
    pub notehead: Vec<u8>,
    pub clefs_keys: Vec<u8>,
    pub staff: Vec<u8>,
    pub symbols: Vec<u8>,
}

/// Resize page to homr's canonical width (1920px) so staff spacing matches Segnet training scale.
pub fn normalize_page_scale(gray: &GrayImage) -> GrayImage {
    let (w, h) = gray.dimensions();
    if w == 0 || h == 0 {
        return gray.clone();
    }
    let target_w: u32 = 1920;
    if w == target_w {
        return gray.clone();
    }
    let target_h = ((h as f64) * (target_w as f64) / (w as f64)).round().max(1.0) as u32;
    image::imageops::resize(gray, target_w, target_h, FilterType::Triangle)
}

/// Run homr Segnet ONNX over 320x320 tiles and reconstruct per-pixel class masks.
pub fn run_segnet<F>(
    segnet_model_path: &Path,
    gray: &GrayImage,
    threads: usize,
    mut on_progress: F,
) -> Result<SegnetMasks, String>
where
    F: FnMut(usize, usize),
{
    let mut session = Session::builder()
        .map_err(|e| format!("Segnet Session-Builder Fehler: {e}"))?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(|e| format!("Segnet Optimierung Fehler: {e}"))?
        .with_intra_threads(threads)
        .map_err(|e| format!("Segnet Thread Fehler: {e}"))?
        .commit_from_file(segnet_model_path)
        .map_err(|e| format!("Segnet Modell konnte nicht geladen werden: {e}"))?;

    let w = gray.width() as usize;
    let h = gray.height() as usize;
    let step = SEGNET_WIN;

    let mut coords: Vec<(isize, isize)> = Vec::new();
    let mut y_loop = 0usize;
    while y_loop < h.max(SEGNET_WIN) {
        let y = (y_loop as isize).min(h as isize - SEGNET_WIN as isize);
        let mut x_loop = 0usize;
        while x_loop < w.max(SEGNET_WIN) {
            let x = (x_loop as isize).min(w as isize - SEGNET_WIN as isize);
            coords.push((y, x));
            x_loop += step;
        }
        y_loop += step;
    }

    let total_tiles = coords.len().max(1);
    let mut class_sum = vec![0f32; w * h];
    let mut weight = vec![0f32; w * h];

    // Process in batches of 4 tiles (good RAM/speed balance on Android ARM64 & desktop CPU)
    let batch_size = 4usize;
    let mut done_tiles = 0usize;

    for chunk in coords.chunks(batch_size) {
        let b = chunk.len();
        let mut batch_arr = Array4::<f32>::from_elem((b, 3, SEGNET_WIN, SEGNET_WIN), 255.0f32);

        for (bi, &(ty, tx)) in chunk.iter().enumerate() {
            let y0 = ty.max(0) as usize;
            let x0 = tx.max(0) as usize;
            let y1 = ((ty + SEGNET_WIN as isize).min(h as isize)).max(0) as usize;
            let x1 = ((tx + SEGNET_WIN as isize).min(w as isize)).max(0) as usize;

            for py in 0..(y1.saturating_sub(y0)) {
                let sy = (y0 + py) as u32;
                for px in 0..(x1.saturating_sub(x0)) {
                    let sx = (x0 + px) as u32;
                    let v = gray.get_pixel(sx, sy)[0] as f32;
                    batch_arr[[bi, 0, py, px]] = v;
                    batch_arr[[bi, 1, py, px]] = v;
                    batch_arr[[bi, 2, py, px]] = v;
                }
            }
        }

        let input_tensor = Tensor::from_array(batch_arr)
            .map_err(|e| format!("Segnet Tensor Fehler: {e}"))?;
        let outputs = session
            .run(ort::inputs!["input" => input_tensor])
            .map_err(|e| format!("Segnet Inferenz fehlgeschlagen: {e}"))?;

        let out_dyn = outputs[0]
            .try_extract_array::<f32>()
            .map_err(|e| format!("Segnet Output-Extraktion fehlgeschlagen: {e}"))?;
        let out_view = out_dyn
            .into_dimensionality::<ndarray::Ix4>()
            .map_err(|e| format!("Segnet Output-Shape unerwartet: {e}"))?;

        // out_view shape: [b, 6, 320, 320]
        for (bi, &(ty, tx)) in chunk.iter().enumerate() {
            let y0 = ty.max(0) as usize;
            let x0 = tx.max(0) as usize;
            let y1 = ((ty + SEGNET_WIN as isize).min(h as isize)).max(0) as usize;
            let x1 = ((tx + SEGNET_WIN as isize).min(w as isize)).max(0) as usize;

            for py in 0..(y1.saturating_sub(y0)) {
                let iy = y0 + py;
                for px in 0..(x1.saturating_sub(x0)) {
                    let ix = x0 + px;
                    let mut best_c = 0u8;
                    let mut best_v = f32::NEG_INFINITY;
                    for c in 0..6usize {
                        let val = out_view[[bi, c, py, px]];
                        if val > best_v {
                            best_v = val;
                            best_c = c as u8;
                        }
                    }
                    let idx = iy * w + ix;
                    class_sum[idx] += best_c as f32;
                    weight[idx] += 1.0;
                }
            }
        }

        done_tiles += b;
        on_progress(done_tiles, total_tiles);
    }

    let n = w * h;
    let mut stems_rests = vec![0u8; n];
    let mut notehead = vec![0u8; n];
    let mut clefs_keys = vec![0u8; n];
    let mut staff = vec![0u8; n];
    let mut symbols = vec![0u8; n];

    for i in 0..n {
        let cls = if weight[i] > 0.0 {
            (class_sum[i] / weight[i]) as u8
        } else {
            0
        };
        match cls {
            1 => stems_rests[i] = 1,
            2 => notehead[i] = 1,
            3 => clefs_keys[i] = 1,
            4 => staff[i] = 1,
            5 => symbols[i] = 1,
            _ => {}
        }
    }

    Ok(SegnetMasks {
        width: w,
        height: h,
        stems_rests,
        notehead,
        clefs_keys,
        staff,
        symbols,
    })
}

#[derive(Debug, Clone)]
struct StaffBand {
    y_top: usize,
    y_bot: usize,
    x_min: usize,
    x_max: usize,
}

/// Estimates skew angle from the Segnet staff-line mask alone (immune to text/notes).
fn estimate_skew_deg(staff_mask: &[u8], w: usize, h: usize) -> f32 {
    // Subsample 4x for ultra-fast projection variance search
    let step = 4usize;
    let mut pts: Vec<(f32, f32)> = Vec::new();
    let cx = w as f32 * 0.5;
    let cy = h as f32 * 0.5;
    for y in (0..h).step_by(step) {
        let row = y * w;
        for x in (0..w).step_by(step) {
            if staff_mask[row + x] != 0 {
                pts.push((x as f32 - cx, y as f32 - cy));
            }
        }
    }
    if pts.len() < 80 {
        return 0.0;
    }

    let score_angle = |deg: f32| -> f64 {
        let rad = deg.to_radians();
        let s = rad.sin();
        let c = rad.cos();
        let bins = (h / 2).max(16);
        let mut hist = vec![0u32; bins];
        for &(dx, dy) in &pts {
            let ry = (-dx * s + dy * c + cy) * 0.5;
            let b = ry.round() as isize;
            if b >= 0 && (b as usize) < bins {
                hist[b as usize] += 1;
            }
        }
        hist.iter().map(|&v| (v as f64) * (v as f64)).sum()
    };

    // Coarse search: -7.0..=7.0 deg in 0.5 deg increments
    let mut best_deg = 0.0f32;
    let mut best_score = score_angle(0.0);
    for k in -14..=14 {
        let deg = k as f32 * 0.5;
        let sc = score_angle(deg);
        if sc > best_score {
            best_score = sc;
            best_deg = deg;
        }
    }
    // Fine search around best_deg in 0.1 deg increments
    let center = best_deg;
    for k in -5..=5 {
        let deg = center + k as f32 * 0.1;
        let sc = score_angle(deg);
        if sc > best_score {
            best_score = sc;
            best_deg = deg;
        }
    }
    best_deg
}

fn rotate_gray_bilinear(src: &GrayImage, deg: f32) -> GrayImage {
    let (w, h) = src.dimensions();
    let mut dst = GrayImage::from_pixel(w, h, Luma([255u8]));
    let rad = deg.to_radians();
    let cos_a = rad.cos();
    let sin_a = rad.sin();
    let cx = w as f32 * 0.5;
    let cy = h as f32 * 0.5;

    for y in 0..h {
        let dy = y as f32 - cy;
        for x in 0..w {
            let dx = x as f32 - cx;
            // Inverse mapping
            let sx = dx * cos_a + dy * sin_a + cx;
            let sy = -dx * sin_a + dy * cos_a + cy;
            if sx >= 0.0 && sy >= 0.0 && sx < (w - 1) as f32 && sy < (h - 1) as f32 {
                let x0 = sx.floor() as u32;
                let y0 = sy.floor() as u32;
                let fx = sx - x0 as f32;
                let fy = sy - y0 as f32;
                let p00 = src.get_pixel(x0, y0)[0] as f32;
                let p10 = src.get_pixel(x0 + 1, y0)[0] as f32;
                let p01 = src.get_pixel(x0, y0 + 1)[0] as f32;
                let p11 = src.get_pixel(x0 + 1, y0 + 1)[0] as f32;
                let val = (p00 * (1.0 - fx) + p10 * fx) * (1.0 - fy)
                    + (p01 * (1.0 - fx) + p11 * fx) * fy;
                dst.put_pixel(x, y, Luma([val.round().clamp(0.0, 255.0) as u8]));
            }
        }
    }
    dst
}

fn rotate_mask_nearest(src: &[u8], w: usize, h: usize, deg: f32) -> Vec<u8> {
    let mut dst = vec![0u8; w * h];
    let rad = deg.to_radians();
    let cos_a = rad.cos();
    let sin_a = rad.sin();
    let cx = w as f32 * 0.5;
    let cy = h as f32 * 0.5;

    for y in 0..h {
        let dy = y as f32 - cy;
        let row = y * w;
        for x in 0..w {
            let dx = x as f32 - cx;
            let sx = (dx * cos_a + dy * sin_a + cx).round() as isize;
            let sy = (-dx * sin_a + dy * cos_a + cy).round() as isize;
            if sx >= 0 && sy >= 0 && (sx as usize) < w && (sy as usize) < h {
                dst[row + x] = src[(sy as usize) * w + (sx as usize)];
            }
        }
    }
    dst
}

/// Estimate staff-line spacing (unit_size in pixels) from autocorrelation of the horizontal staff projection.
fn estimate_unit_size(row_counts: &[u32]) -> f32 {
    let h = row_counts.len();
    if h < 60 {
        return 16.0;
    }
    let mut best_lag = 16usize;
    let mut best_val = 0f64;
    for lag in 7..=42usize {
        if lag >= h {
            break;
        }
        let mut sum = 0f64;
        for y in 0..(h - lag) {
            sum += (row_counts[y] as f64) * (row_counts[y + lag] as f64);
        }
        if sum > best_val {
            best_val = sum;
            best_lag = lag;
        }
    }
    best_lag as f32
}

/// Detect individual 5-line staves, group piano grand staves, and crop into 1280x256 encoder canvases.
pub fn extract_systems_from_segnet(
    gray: &GrayImage,
    masks: &SegnetMasks,
) -> Result<ExtractedPageSystems, String> {
    let w = masks.width;
    let h = masks.height;

    // 1. Deskew using Segnet staff mask if page is noticeably tilted
    let skew = estimate_skew_deg(&masks.staff, w, h);
    let (work_gray, staff_mask, conn_mask, notehead_mask, clefs_mask): (
        GrayImage,
        Vec<u8>,
        Vec<u8>,
        Vec<u8>,
        Vec<u8>,
    ) = if skew.abs() > 0.35 {
        let g = rotate_gray_bilinear(gray, skew);
        let st = rotate_mask_nearest(&masks.staff, w, h, skew);
        let combined: Vec<u8> = masks
            .symbols
            .iter()
            .zip(masks.stems_rests.iter())
            .map(|(&a, &b)| a | b)
            .collect();
        let cn = rotate_mask_nearest(&combined, w, h, skew);
        let nh = rotate_mask_nearest(&masks.notehead, w, h, skew);
        let cl = rotate_mask_nearest(&masks.clefs_keys, w, h, skew);
        (g, st, cn, nh, cl)
    } else {
        let combined: Vec<u8> = masks
            .symbols
            .iter()
            .zip(masks.stems_rests.iter())
            .map(|(&a, &b)| a | b)
            .collect();
        (
            gray.clone(),
            masks.staff.clone(),
            combined,
            masks.notehead.clone(),
            masks.clefs_keys.clone(),
        )
    };

    // 2. Horizontal projection of staff pixels
    let mut row_counts = vec![0u32; h];
    for y in 0..h {
        let row = y * w;
        let mut c = 0u32;
        for x in 0..w {
            if staff_mask[row + x] != 0 {
                c += 1;
            }
        }
        row_counts[y] = c;
    }

    let max_row = row_counts.iter().copied().max().unwrap_or(0);
    if max_row < (w as u32 / 14).max(40) {
        return Err(
            "Es wurden keine Notenlinien auf dieser Seite gefunden. Bitte prüfe Beleuchtung und Ausschnitt."
                .to_string(),
        );
    }

    let unit_size = estimate_unit_size(&row_counts);
    let line_thresh = ((max_row as f32) * 0.16).max(w as f32 * 0.06) as u32;

    // Active rows containing staff lines
    let mut active = vec![false; h];
    for y in 0..h {
        if row_counts[y] >= line_thresh {
            active[y] = true;
        }
    }

    // Bridge gaps between the 5 lines of a single staff (<= 1.85 * unit_size)
    let bridge_gap = (unit_size * 1.85).round().clamp(10.0, 56.0) as usize;
    let mut y = 0usize;
    while y < h {
        if active[y] {
            let mut gap_start = y + 1;
            while gap_start < h && active[gap_start] {
                gap_start += 1;
            }
            let mut next_on = gap_start;
            while next_on < h && !active[next_on] && (next_on - gap_start) <= bridge_gap {
                next_on += 1;
            }
            if next_on < h && active[next_on] && (next_on - gap_start) <= bridge_gap {
                for k in gap_start..next_on {
                    active[k] = true;
                }
                y = next_on;
                continue;
            }
            y = gap_start;
        } else {
            y += 1;
        }
    }

    // Collect candidate single-staff bands
    let min_staff_h = (unit_size * 2.2).round().max(18.0) as usize;
    let mut bands: Vec<StaffBand> = Vec::new();
    let mut cur_start: Option<usize> = None;
    for y in 0..=h {
        let on = y < h && active[y];
        match (cur_start, on) {
            (None, true) => cur_start = Some(y),
            (Some(s), false) => {
                let e = y.saturating_sub(1);
                if e.saturating_sub(s) + 1 >= min_staff_h {
                    // Find horizontal bounds of this staff
                    let mut x_min = w;
                    let mut x_max = 0usize;
                    let mut col_hits = vec![0u32; w];
                    for ry in s..=e {
                        let row = ry * w;
                        for rx in 0..w {
                            if staff_mask[row + rx] != 0 {
                                col_hits[rx] += 1;
                            }
                        }
                    }
                    for rx in 0..w {
                        if col_hits[rx] >= 2 {
                            if rx < x_min {
                                x_min = rx;
                            }
                            if rx > x_max {
                                x_max = rx;
                            }
                        }
                    }
                    if x_max > x_min + (w / 6) {
                        bands.push(StaffBand {
                            y_top: s,
                            y_bot: e,
                            x_min,
                            x_max,
                        });
                    }
                }
                cur_start = None;
            }
            _ => {}
        }
    }

    if bands.is_empty() {
        return Err(
            "Notensysteme konnten nicht sicher abgegrenzt werden. Tipp: Nutze den 4-Punkt-Zuschnitt für eine gerade Ansicht."
                .to_string(),
        );
    }

    // Refine unit_size from median single-staff height / 4.0
    let mut heights: Vec<f32> = bands
        .iter()
        .map(|b| (b.y_bot.saturating_sub(b.y_top) + 1) as f32)
        .collect();
    heights.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median_staff_h = heights[heights.len() / 2];
    let refined_unit = (median_staff_h / 4.0).clamp(8.0, 48.0);

    // 3. Pair adjacent staves into Grand Staffs when connected by a left-edge brace/barline
    //    or clear alternating piano spacing.
    let mut systems_raw: Vec<(usize, usize, usize, usize, bool)> = Vec::new(); // (y_top, y_bot, x_min, x_max, is_grandstaff)
    let mut i = 0usize;
    while i < bands.len() {
        let cur = &bands[i];
        let mut paired = false;
        if i + 1 < bands.len() {
            let nxt = &bands[i + 1];
            let gap = nxt.y_top.saturating_sub(cur.y_bot) as f32;
            let x_align = (cur.x_min as isize - nxt.x_min as isize).unsigned_abs() as f32
                <= refined_unit * 8.0;

            // Check left-margin connector in symbols|stems OR dark vertical line in grayscale image
            let left_connector = if gap > 0.0 && gap <= refined_unit * 14.0 && x_align {
                let x_left = cur.x_min.min(nxt.x_min).saturating_sub((refined_unit * 4.5) as usize);
                let x_right = (cur.x_min.max(nxt.x_min) + (refined_unit * 1.5) as usize).min(w);
                let gap_rows = nxt.y_top.saturating_sub(cur.y_bot).max(1);
                let mut hit_rows = 0usize;
                for gy in cur.y_bot..nxt.y_top {
                    let row = gy * w;
                    let mut row_hit = false;
                    for gx in x_left..x_right {
                        if conn_mask[row + gx] != 0
                            || work_gray.get_pixel(gx as u32, gy as u32)[0] < 145
                        {
                            row_hit = true;
                            break;
                        }
                    }
                    if row_hit {
                        hit_rows += 1;
                    }
                }
                (hit_rows as f32 / gap_rows as f32) >= 0.55
            } else {
                false
            };

            // Also check alternating pair spacing when >= 4 staves (e.g. piano page with faint brace)
            let gap_after = if i + 2 < bands.len() {
                Some(bands[i + 2].y_top.saturating_sub(nxt.y_bot) as f32)
            } else {
                None
            };
            let spacing_pair = x_align
                && gap <= refined_unit * 12.0
                && gap_after.map(|ga| gap < ga * 0.80).unwrap_or(false);

            if left_connector || spacing_pair {
                systems_raw.push((
                    cur.y_top,
                    nxt.y_bot,
                    cur.x_min.min(nxt.x_min),
                    cur.x_max.max(nxt.x_max),
                    true,
                ));
                i += 2;
                paired = true;
            }
        }
        if !paired {
            systems_raw.push((cur.y_top, cur.y_bot, cur.x_min, cur.x_max, false));
            i += 1;
        }
    }

    // Drop tiny stray single-staff fragments (e.g. bottom-of-page range legends next to page numbers)
    // when the page clearly consists of full-width piano grand-staff systems.
    let gs_widths: Vec<usize> = systems_raw
        .iter()
        .filter(|s| s.4)
        .map(|s| s.3.saturating_sub(s.2))
        .collect();
    if gs_widths.len() >= 2 {
        let mut sorted_w = gs_widths;
        sorted_w.sort_unstable();
        let med_w = sorted_w[sorted_w.len() / 2];
        systems_raw.retain(|s| s.4 || s.3.saturating_sub(s.2) * 2 >= med_w);
    }

    // 4. Crop each system cleanly with homr margins and fit onto 1280x256 white canvas
    // Using 3.0 * refined_unit vertically keeps ledger lines intact while preventing excessive
    // horizontal compression on dense 16th-note piano systems.
    let mut out: Vec<DetectedSystem> = Vec::with_capacity(systems_raw.len());
    for (idx, &(y_top, y_bot, x_min, x_max, is_grandstaff)) in systems_raw.iter().enumerate() {
        let pad_x = (refined_unit * 2.2).round() as usize;
        let pad_y = (refined_unit * 3.0).round() as usize;

        let prev_limit = if idx > 0 {
            let prev_bot = systems_raw[idx - 1].1;
            // Don't cross into previous system's staff lines
            prev_bot.saturating_add((y_top.saturating_sub(prev_bot)) / 3)
        } else {
            0
        };
        let next_limit = if idx + 1 < systems_raw.len() {
            let next_top = systems_raw[idx + 1].0;
            next_top.saturating_sub((next_top.saturating_sub(y_bot)) / 3)
        } else {
            h
        };

        let cx0 = x_min.saturating_sub(pad_x);
        let cx1 = (x_max + pad_x).min(w);
        let cy0 = y_top.saturating_sub(pad_y).max(prev_limit);
        let cy1 = (y_bot + pad_y).min(next_limit).min(h);

        let crop_w = cx1.saturating_sub(cx0) as u32;
        let crop_h = cy1.saturating_sub(cy0) as u32;
        if crop_w < 32 || crop_h < 16 {
            continue;
        }

        let cropped = image::imageops::crop_imm(&work_gray, cx0 as u32, cy0 as u32, crop_w, crop_h)
            .to_image();
        let canvas = fit_on_tromr_canvas(&cropped);
        let wf = w.max(1) as f32;
        let hf = h.max(1) as f32;
        let visual_bar_count = if is_grandstaff {
            count_visual_grandstaff_barlines(&work_gray, &conn_mask, y_top, y_bot, x_min, x_max)
        } else {
            0
        };
        out.push(DetectedSystem {
            canvas_gray: canvas,
            is_grandstaff,
            bbox: [
                cx0 as f32 / wf,
                cy0 as f32 / hf,
                cx1 as f32 / wf,
                cy1 as f32 / hf,
            ],
            visual_bar_count,
        });
    }

    if out.is_empty() {
        return Err("Keine gültigen Notenzeilen extrahiert.".to_string());
    }

    // Detect printed tempo word (e.g. Allegretto / Vivace) & metronome (e.g. ♩ = 140) above System 1
    let detected_tempo = systems_raw.first().and_then(|&(y_top, _y_bot, x_min, x_max, _)| {
        detect_tempo_above_first_system(&work_gray, y_top, x_min, x_max, refined_unit)
    });

    let cv_overlay_data_url = render_segnet_overlay_data_url(
        &work_gray,
        &staff_mask,
        &notehead_mask,
        &clefs_mask,
        &conn_mask,
    );

    Ok(ExtractedPageSystems {
        systems: out,
        cv_overlay_data_url,
        detected_tempo,
    })
}

/// Counts continuous full-height barlines spanning both staves of a piano grand staff,
/// fusing Segnet's stems/symbols mask (`conn_mask`) with tilt/curve-tolerant grayscale tracing
/// so even slightly curved or antialiased smartphone photos report their true measure count.
fn count_visual_grandstaff_barlines(
    gray: &GrayImage,
    conn_mask: &[u8],
    y_top: usize,
    y_bot: usize,
    x_min: usize,
    x_max: usize,
) -> usize {
    let (w, h) = gray.dimensions();
    let wi = w as usize;
    let hi = h as usize;
    let y0 = y_top.min(hi.saturating_sub(1));
    let y1 = y_bot.min(hi.saturating_sub(1));
    let x0 = x_min.min(wi.saturating_sub(1));
    let x1 = (x_max + 4).min(wi.saturating_sub(1));
    if y1 <= y0 + 24 || x1 <= x0 + 60 {
        return 0;
    }

    let span_w = x1 - x0;
    // Allow +-7px horizontal drift across full grandstaff height (handles ~1.8° page curve)
    let win = 7usize;
    let mut hits: Vec<usize> = Vec::new();

    // Skip left system connector (first 7% of width)
    let start_dx = (span_w * 7) / 100;
    for dx in start_dx..span_w {
        let cx = x0 + dx;
        let lx = cx.saturating_sub(win).max(x0);
        let rx = (cx + win).min(x1);
        let mut covered = 0usize;
        // Sample every 2nd row for speed
        let mut total_rows = 0usize;
        let mut y = y0;
        while y <= y1 {
            total_rows += 1;
            let row = y * wi;
            let mut row_dark = false;
            for x in lx..=rx {
                if conn_mask.get(row + x).copied().unwrap_or(0) != 0
                    || gray.get_pixel(x as u32, y as u32)[0] < 178
                {
                    row_dark = true;
                    break;
                }
            }
            if row_dark {
                covered += 1;
            }
            y += 2;
        }
        if total_rows > 0 && covered * 100 >= total_rows * 82 {
            hits.push(dx);
        }
    }

    // Cluster adjacent hit columns (at least 4% of system width apart) into distinct barlines
    let min_gap = (span_w / 24).max(24);
    let mut clusters: usize = 0;
    let mut last_x: Option<usize> = None;
    for dx in hits {
        if last_x.map(|lx| dx > lx + min_gap).unwrap_or(true) {
            clusters += 1;
        }
        last_x = Some(dx);
    }

    // Sanity cap (a single piano system has between 1 and 12 measures)
    if (1..=12).contains(&clusters) {
        clusters
    } else {
        0
    }
}

/// Encodes a compact 360px-wide JPEG preview of the preprocessed sheet for live CV visualization.
pub fn render_gray_preview_data_url(gray: &GrayImage) -> Option<String> {
    let (w, h) = gray.dimensions();
    if w == 0 || h == 0 {
        return None;
    }
    let target_w = 360u32.min(w);
    let target_h = ((h as f64) * (target_w as f64) / (w as f64)).round().max(1.0) as u32;
    let small = image::imageops::resize(gray, target_w, target_h, FilterType::Triangle);
    let mut rgb = RgbImage::new(target_w, target_h);
    for (x, y, px) in small.enumerate_pixels() {
        let v = px[0];
        rgb.put_pixel(x, y, Rgb([v, v, v]));
    }
    encode_rgb_jpeg_data_url(&rgb, 74)
}

/// Composites the real Segnet neural-network pixel masks (staves, noteheads, clefs, stems/symbols)
/// onto a compact 360px-wide preview so the user can watch the computer vision pipeline live.
fn render_segnet_overlay_data_url(
    gray: &GrayImage,
    staff_mask: &[u8],
    notehead_mask: &[u8],
    clefs_mask: &[u8],
    conn_mask: &[u8],
) -> Option<String> {
    let (w, h) = gray.dimensions();
    if w == 0 || h == 0 {
        return None;
    }
    let wi = w as usize;
    let hi = h as usize;
    let target_w = 360u32.min(w);
    let target_h = ((h as f64) * (target_w as f64) / (w as f64)).round().max(1.0) as u32;
    let small = image::imageops::resize(gray, target_w, target_h, FilterType::Triangle);
    let mut rgb = RgbImage::new(target_w, target_h);

    let sx_ratio = wi as f32 / target_w as f32;
    let sy_ratio = hi as f32 / target_h as f32;

    for py in 0..target_h {
        let sy0 = ((py as f32) * sy_ratio).floor() as usize;
        let sy1 = (((py + 1) as f32) * sy_ratio).ceil() as usize;
        let sy1 = sy1.max(sy0 + 1).min(hi);
        for px in 0..target_w {
            let sx0 = ((px as f32) * sx_ratio).floor() as usize;
            let sx1 = (((px + 1) as f32) * sx_ratio).ceil() as usize;
            let sx1 = sx1.max(sx0 + 1).min(wi);

            let mut has_note = false;
            let mut has_clef = false;
            let mut has_conn = false;
            let mut has_staff = false;

            // Sample up to 2x2 points inside the source footprint for crisp thin staff/notehead visibility
            let step_y = ((sy1 - sy0) / 2).max(1);
            let step_x = ((sx1 - sx0) / 2).max(1);
            let mut y = sy0;
            while y < sy1 {
                let row = y * wi;
                let mut x = sx0;
                while x < sx1 {
                    let idx = row + x;
                    if notehead_mask[idx] != 0 {
                        has_note = true;
                    } else if clefs_mask[idx] != 0 {
                        has_clef = true;
                    } else if conn_mask[idx] != 0 {
                        has_conn = true;
                    } else if staff_mask[idx] != 0 {
                        has_staff = true;
                    }
                    x += step_x;
                }
                y += step_y;
            }

            // Slightly darken paper into a sleek blueprint/CV aesthetic so overlays pop
            let base = small.get_pixel(px, py)[0] as f32;
            let mut r = base * 0.92;
            let mut g = base * 0.95;
            let mut b = base * 0.99;

            // Priority: notehead (emerald) > clef/key (amber) > stems/symbols (violet) > staff (sky)
            let blend = |orig: (f32, f32, f32), tint: (f32, f32, f32), a: f32| -> (f32, f32, f32) {
                (
                    orig.0 * (1.0 - a) + tint.0 * a,
                    orig.1 * (1.0 - a) + tint.1 * a,
                    orig.2 * (1.0 - a) + tint.2 * a,
                )
            };

            if has_note {
                (r, g, b) = blend((r, g, b), (16.0, 210.0, 140.0), 0.78);
            } else if has_clef {
                (r, g, b) = blend((r, g, b), (245.0, 175.0, 25.0), 0.76);
            } else if has_conn {
                (r, g, b) = blend((r, g, b), (150.0, 110.0, 250.0), 0.62);
            } else if has_staff {
                (r, g, b) = blend((r, g, b), (14.0, 165.0, 233.0), 0.68);
            }

            rgb.put_pixel(
                px,
                py,
                Rgb([
                    r.clamp(0.0, 255.0) as u8,
                    g.clamp(0.0, 255.0) as u8,
                    b.clamp(0.0, 255.0) as u8,
                ]),
            );
        }
    }

    encode_rgb_jpeg_data_url(&rgb, 78)
}

fn encode_rgb_jpeg_data_url(rgb: &RgbImage, quality: u8) -> Option<String> {
    let mut buf: Vec<u8> = Vec::with_capacity(24 * 1024);
    let mut enc = JpegEncoder::new_with_quality(&mut buf, quality);
    enc.encode_image(rgb).ok()?;
    Some(format!("data:image/jpeg;base64,{}", B64.encode(&buf)))
}

/// Exact replica of homr/staff_parsing.py `get_tr_omr_canvas_size` + `center_image_on_canvas`.
fn fit_on_tromr_canvas(crop: &GrayImage) -> GrayImage {
    let (cw, ch) = crop.dimensions();
    let max_h = TR_OMR_HEIGHT as f64;
    let max_w = TR_OMR_WIDTH as f64;
    let target_ratio = max_h / max_w;

    let (new_w, new_h) = if (ch as f64) / (cw as f64) > target_ratio {
        let nw = (((cw as f64) / (ch as f64)) * max_h).floor().max(1.0) as u32;
        (nw.min(TR_OMR_WIDTH), TR_OMR_HEIGHT)
    } else {
        let nh = (((ch as f64) / (cw as f64)) * max_w).floor().max(1.0) as u32;
        (TR_OMR_WIDTH, nh.min(TR_OMR_HEIGHT))
    };

    let resized = image::imageops::resize(crop, new_w, new_h, FilterType::Triangle);
    let mut canvas = GrayImage::from_pixel(TR_OMR_WIDTH, TR_OMR_HEIGHT, Luma([255u8]));
    let y_off = (TR_OMR_HEIGHT.saturating_sub(new_h)) / 2;

    for y in 0..new_h {
        for x in 0..new_w {
            canvas.put_pixel(x, y + y_off, *resized.get_pixel(x, y));
        }
    }
    canvas
}
