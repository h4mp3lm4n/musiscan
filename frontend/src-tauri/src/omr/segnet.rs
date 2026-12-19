use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, GrayImage, Luma, Rgb, RgbImage};
use ndarray::Array4;
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use super::tempo::{detect_tempo_above_first_system, DetectedTempo};

static SEGNET_CACHE: OnceLock<Mutex<Option<(PathBuf, Session)>>> = OnceLock::new();

pub const SEGNET_WIN: usize = 320;
pub const TR_OMR_HEIGHT: u32 = 256;
pub const TR_OMR_WIDTH: u32 = 1280;

#[derive(Debug, Clone)]
pub struct DetectedSystem {
    pub canvas_gray: GrayImage, // exact 1280x256 white-padded grayscale ready for encoder
    pub is_grandstaff: bool,
    pub bbox: [f32; 4], // normalized [x0, y0, x1, y1] in 0.0..=1.0 on deskewed page
    pub visual_bar_count: usize, // tilt-tolerant visual barlines detected across this system
    pub visual_barline_xs: Vec<f32>, // sorted visual barline x coordinates normalized in 0.0..=1.0
    pub header_end_x: f32, // normalized x coordinate where left clef/key header ends (start of measure 1)
    pub system_group: usize, // 0-based page system (row) index; simultaneous parts share system_group
    pub part_slot: usize,    // 0-based vertical part index within the system (e.g. 0=Vocal, 1=Piano)
    pub chunk_idx: usize,    // 0-based horizontal split chunk within a wide handwritten system
    pub total_chunks: usize, // total horizontal chunks for this system (1 = unsplit)
    pub has_prepended_header: bool, // true when a clef/key strip was prepended onto this crop
    pub has_left_clef: bool, // true when Segnet detected a visual clef at the left edge of this staff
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
    normalize_page_scale_for_mode(gray, false)
}

/// Mode-aware page scaling:
/// - Printed mode: canonical 1920px width (exact homr training scale).
/// - Handwriting mode: estimates actual staff spacing so both oversized hand-drawn staves
///   (e.g. 2 big staves on a smartphone photo) and wide landscape manuscript sheets land inside
///   Segnet's optimal 13–17px staff-unit window while capping width to <= 2400px for mobile speed.
pub fn normalize_page_scale_for_mode(gray: &GrayImage, handwriting: bool) -> GrayImage {
    let (w, h) = gray.dimensions();
    if w == 0 || h == 0 {
        return gray.clone();
    }
    let target_w: u32 = if !handwriting {
        1920
    } else if let Some(est_unit) = estimate_gray_staff_unit(gray) {
        let desired_scale = 15.5 / est_unit;
        let scaled_w = ((w as f32) * desired_scale).round() as u32;
        scaled_w.clamp(1440, 2600)
    } else if w * 10 > h * 13 {
        // Wide landscape manuscript (like CVC-MUSCIMA or landscape notebook)
        2240
    } else {
        1920
    };
    if w == target_w {
        return gray.clone();
    }
    let target_h = ((h as f64) * (target_w as f64) / (w as f64)).round().max(1.0) as u32;
    image::imageops::resize(gray, target_w, target_h, FilterType::Triangle)
}

/// Fast (~2ms) autocorrelation estimator of vertical staff-line spacing directly on grayscale ink,
/// allowing Handwriting mode to normalize huge or tiny hand-drawn staves before running Segnet.
fn estimate_gray_staff_unit(gray: &GrayImage) -> Option<f32> {
    let (w, h) = gray.dimensions();
    let wi = w as usize;
    let hi = h as usize;
    if wi < 120 || hi < 120 {
        return None;
    }
    // Count horizontally-continuous thin dark pixels per row (sample every 3rd column for speed)
    let mut row_score = vec![0f32; hi];
    let x0 = wi / 10;
    let x1 = (wi * 9) / 10;
    for y in 2..(hi - 2) {
        let mut s = 0u32;
        let mut x = x0;
        while x + 6 < x1 {
            let v0 = gray.get_pixel(x as u32, y as u32)[0];
            if v0 < 155 {
                let v1 = gray.get_pixel((x + 3) as u32, y as u32)[0];
                let v2 = gray.get_pixel((x + 6) as u32, y as u32)[0];
                let up = gray.get_pixel(x as u32, (y - 2) as u32)[0];
                let dn = gray.get_pixel(x as u32, (y + 2) as u32)[0];
                if v1 < 165 && v2 < 165 && (up > 175 || dn > 175) {
                    s += 1;
                }
            }
            x += 3;
        }
        row_score[y] = s as f32;
    }

    let mean: f32 = row_score.iter().sum::<f32>() / hi as f32;
    if mean < 1.5 {
        return None;
    }
    let centered: Vec<f32> = row_score.iter().map(|&v| (v - mean).max(0.0)).collect();
    let energy: f32 = centered.iter().map(|&v| v * v).sum();
    if energy < 1.0 {
        return None;
    }

    // Search lags in [3..=56] px using a 5-line harmonic comb while penalizing sub-harmonics
    // (L/2) so small web JPEGs (4-6px staff spacing) find their TRUE fundamental spacing instead
    // of locking onto a 2x/3x harmonic and shrinking dense pages down to 1280px!
    let max_lag = 56usize.min(hi / 8);
    if max_lag < 3 {
        return None;
    }
    let mut ac = vec![0.0f32; max_lag * 4 + 1];
    let ac_limit = (max_lag * 4).min(hi.saturating_sub(1));
    for lag in 1..=ac_limit {
        let mut s = 0.0f32;
        for y in 0..(hi - lag) {
            s += centered[y] * centered[y + lag];
        }
        ac[lag] = s / energy;
    }

    let mut best_lag = 0usize;
    let mut best_val = 0.0f32;
    for lag in 3..=max_lag {
        let c1 = ac[lag];
        let c2 = if lag * 2 <= ac_limit { ac[lag * 2] } else { 0.0 };
        let c3 = if lag * 3 <= ac_limit { ac[lag * 3] } else { 0.0 };
        let c4 = if lag * 4 <= ac_limit { ac[lag * 4] } else { 0.0 };
        // Penalize even harmonics whose half-lag is already strong (prevents 2x lock-on)
        let half_pen = if lag >= 6 { ac[lag / 2] * 0.65 } else { 0.0 };
        let combined = c1 + 0.80 * c2 + 0.55 * c3 + 0.35 * c4 - half_pen;
        if combined > best_val {
            best_val = combined;
            best_lag = lag;
        }
    }
    if best_lag >= 3 && best_val >= 0.34 {
        Some(best_lag as f32)
    } else {
        None
    }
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
    let cache = SEGNET_CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = cache
        .lock()
        .map_err(|_| "Segnet Session-Cache Lock Fehler".to_string())?;
    let need_load = match guard.as_ref() {
        Some((cached_path, _)) => cached_path.as_path() != segnet_model_path,
        None => true,
    };
    if need_load {
        let sess = Session::builder()
            .map_err(|e| format!("Segnet Session-Builder Fehler: {e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("Segnet Optimierung Fehler: {e}"))?
            .with_intra_threads(threads)
            .map_err(|e| format!("Segnet Thread Fehler: {e}"))?
            .with_inter_threads(1)
            .map_err(|e| format!("Segnet Inter-Thread Fehler: {e}"))?
            .commit_from_file(segnet_model_path)
            .map_err(|e| format!("Segnet Modell konnte nicht geladen werden: {e}"))?;
        *guard = Some((segnet_model_path.to_path_buf(), sess));
    }
    let session = &mut guard.as_mut().expect("segnet cached").1;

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
    extract_systems_from_segnet_with_mode(gray, masks, false)
}

/// Mode-aware system extraction: when `handwriting == true`, adds hybrid horizontal-line fallback
/// for faint pencil/hand-drawn staves and piecewise vertical curved-staff straightening!
pub fn extract_systems_from_segnet_with_mode(
    gray: &GrayImage,
    masks: &SegnetMasks,
    handwriting: bool,
) -> Result<ExtractedPageSystems, String> {
    let w = masks.width;
    let h = masks.height;

    // 1. Deskew using Segnet staff mask if page is noticeably tilted
    let skew = estimate_skew_deg(&masks.staff, w, h);
    let (work_gray, mut staff_mask, conn_mask, notehead_mask, clefs_mask): (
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

    // 2. Horizontal projection of staff pixels (with handwriting fallback for faint hand-drawn lines)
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

    let mut max_row = row_counts.iter().copied().max().unwrap_or(0);
    if handwriting && max_row < (w as u32 / 7).max(90) {
        // Augment sparse Segnet staff mask with horizontal dark-run detector for faint pencil/hand-drawn staves
        let min_run = (w / 56).clamp(18, 44);
        for y in 2..(h.saturating_sub(2)) {
            let row = y * w;
            let mut run = 0usize;
            for x in 0..w {
                let dark = work_gray.get_pixel(x as u32, y as u32)[0] < 185;
                let thin = work_gray.get_pixel(x as u32, (y - 2) as u32)[0] > 155
                    || work_gray.get_pixel(x as u32, (y + 2) as u32)[0] > 155;
                if dark && thin {
                    run += 1;
                } else {
                    if run >= min_run {
                        for rx in (x - run)..x {
                            staff_mask[row + rx] = 1;
                        }
                    }
                    run = 0;
                }
            }
            if run >= min_run {
                for rx in (w - run)..w {
                    staff_mask[row + rx] = 1;
                }
            }
            let mut c = 0u32;
            for x in 0..w {
                if staff_mask[row + x] != 0 {
                    c += 1;
                }
            }
            row_counts[y] = c;
        }
        max_row = row_counts.iter().copied().max().unwrap_or(0);
    }
    let min_staff_row_req = if handwriting {
        (w as u32 / 20).max(32)
    } else {
        (w as u32 / 14).max(40)
    };
    if max_row < min_staff_row_req {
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

    // Handwriting-only: drop completely empty pre-printed blank staves (very common on real
    // manuscript notebooks where only the top 3-5 staves have written music and the rest are blank!)
    // so blank lines never hallucinate phantom parts/rests or waste decoder time.
    if handwriting && bands.len() >= 2 {
        let mut music_scores: Vec<(usize, usize, usize)> = Vec::with_capacity(bands.len());
        let pad_v = (unit_size * 1.4).round().max(10.0) as usize;
        for b in &bands {
            let y0 = b.y_top.saturating_sub(pad_v);
            let y1 = (b.y_bot + pad_v).min(h.saturating_sub(1));
            let x0 = b.x_min;
            let x1 = b.x_max.min(w.saturating_sub(1));
            let area = ((y1.saturating_sub(y0) + 1) * (x1.saturating_sub(x0) + 1)).max(1);
            let mut core_px = 0usize; // noteheads + clefs/keys
            let mut all_sym_px = 0usize; // noteheads + clefs + stems/rests/symbols
            for ry in y0..=y1 {
                let row = ry * w;
                for rx in x0..=x1 {
                    let idx = row + rx;
                    if notehead_mask[idx] != 0 || clefs_mask[idx] != 0 {
                        core_px += 1;
                        all_sym_px += 1;
                    } else if conn_mask[idx] != 0 {
                        all_sym_px += 1;
                    }
                }
            }
            music_scores.push((core_px, all_sym_px, area));
        }
        let max_core = music_scores.iter().map(|s| s.0).max().unwrap_or(0);
        if max_core >= 60 {
            let min_core = (max_core / 18).clamp(24, 90);
            let filtered: Vec<StaffBand> = bands
                .iter()
                .zip(music_scores.iter())
                .filter(|(_, &(core, all_sym, area))| {
                    core >= min_core || (core >= 14 && all_sym * 1000 >= area * 3)
                })
                .map(|(b, _)| b.clone())
                .collect();
            if !filtered.is_empty() {
                bands = filtered;
            }
        }
    }

    // Refine unit_size from median single-staff height / 4.0
    let mut heights: Vec<f32> = bands
        .iter()
        .map(|b| (b.y_bot.saturating_sub(b.y_top) + 1) as f32)
        .collect();
    heights.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median_staff_h = heights[heights.len() / 2];
    let refined_unit = (median_staff_h / 4.0).clamp(8.0, 48.0);

    // 3. Multi-staff system grouping & brace/barline-aware part partitioning!
    //    Supports:
    //    - 1-staff Lead Sheet / Solo Melody ([Single])
    //    - 2-staff Piano / Organ Grand Staff ([Grand])
    //    - 2-staff Choir with lyrics between staves ([Single, Single])
    //    - 3-staff Vocal + Piano / Violin + Piano ([Single, Grand] or [Grand, Single])
    //    - 4-staff SATB Choir / String Quartet / Duet + Piano ([Single*4], [Single,Single,Grand], [Grand,Grand])
    //    - 5+ staff Choir + Piano ([Single*, Grand])

    let has_left_system_line = |idx_a: usize, idx_b: usize| -> bool {
        let cur = &bands[idx_a];
        let nxt = &bands[idx_b];
        let gap = nxt.y_top.saturating_sub(cur.y_bot) as f32;
        if gap <= 0.0 || gap > refined_unit * 28.0 {
            return false;
        }
        let x_align = (cur.x_min as isize - nxt.x_min as isize).unsigned_abs() as f32
            <= refined_unit * 12.0;
        if !x_align {
            return false;
        }
        // Stay tightly around the actual staff left edge (x_min - 2.2*unit .. x_min + 1.6*unit)
        // so dark book spines / table edges to the far left never falsely link separate systems!
        let x_left = cur
            .x_min
            .min(nxt.x_min)
            .saturating_sub((refined_unit * 2.2) as usize);
        let x_right = (cur.x_min.max(nxt.x_min) + (refined_unit * 1.6) as usize).min(w);
        if x_right <= x_left {
            return false;
        }
        let gap_rows = nxt.y_top.saturating_sub(cur.y_bot).max(1);
        let mut hit_rows = 0usize;
        let mut segnet_hit_rows = 0usize;
        for gy in cur.y_bot..nxt.y_top {
            let row = gy * w;
            let mut row_hit = false;
            let mut seg_hit = false;
            for gx in x_left..x_right {
                if conn_mask[row + gx] != 0 {
                    row_hit = true;
                    seg_hit = true;
                    break;
                }
                if work_gray.get_pixel(gx as u32, gy as u32)[0] < 145 {
                    row_hit = true;
                }
            }
            if row_hit {
                hit_rows += 1;
            }
            if seg_hit {
                segnet_hit_rows += 1;
            }
        }
        if (hit_rows as f32 / gap_rows as f32) < 0.52 {
            return false;
        }
        if handwriting {
            // In handwriting mode, cursive voice labels ("Alto", "Tenore", "Piano") or stray
            // margin ink can trigger Segnet `conn_mask` across different X columns of the gap.
            // Require a genuinely vertically-aligned left bracket/barline within +-6px of one X!
            let mut best_col_hits = 0usize;
            for cx in x_left..x_right {
                let lx = cx.saturating_sub(6).max(x_left);
                let rx = (cx + 6).min(x_right.saturating_sub(1));
                let mut chits = 0usize;
                for gy in cur.y_bot..nxt.y_top {
                    let row = gy * w;
                    let mut ok = false;
                    for gx in lx..=rx {
                        if conn_mask[row + gx] != 0
                            || work_gray.get_pixel(gx as u32, gy as u32)[0] < 145
                        {
                            ok = true;
                            break;
                        }
                    }
                    if ok {
                        chits += 1;
                    }
                }
                if chits > best_col_hits {
                    best_col_hits = chits;
                }
            }
            if (best_col_hits as f32 / gap_rows as f32) < 0.60 {
                return false;
            }
        }
        // Reject dark book-spine / page-border shadows: a true system barline or choir bracket
        // is either recognized by Segnet (`conn_mask`) OR is a crisp thin stroke (not a solid dark band).
        if (segnet_hit_rows as f32 / gap_rows as f32) >= 0.35 {
            return true;
        }
        // Check that at the gap midpoint, dark pixels in x_left..x_right form a thin stroke,
        // NOT a wide dark margin border (which fills > 55% of the search band).
        let mid_y = (cur.y_bot + nxt.y_top) / 2;
        let band_w = (x_right - x_left).max(1);
        let mut dark_cols = 0usize;
        for gx in x_left..x_right {
            if work_gray.get_pixel(gx as u32, mid_y as u32)[0] < 145 {
                dark_cols += 1;
            }
        }
        dark_cols > 0 && dark_cols * 100 <= band_w * 55 && dark_cols <= 18
    };

    // Counts interior vertical barlines (10%..94% of staff width) that bridge continuously
    // across the vertical gap between adjacent staves — true for Piano RH+LH grand staffs,
    // and 0 for Vocal↔Piano or Solo↔Piano where lyrics/inter-part whitespace breaks barlines!
    let interior_barline_bridge_count = |idx_a: usize, idx_b: usize| -> usize {
        let cur = &bands[idx_a];
        let nxt = &bands[idx_b];
        let gap = nxt.y_top.saturating_sub(cur.y_bot) as f32;
        if gap <= 0.0 || gap > refined_unit * 16.0 {
            return 0;
        }
        let x0 = cur.x_min.max(nxt.x_min);
        let x1 = cur.x_max.min(nxt.x_max);
        if x1 <= x0 + 80 {
            return 0;
        }
        let span_w = x1 - x0;
        let start_dx = (span_w * 10) / 100;
        let end_dx = (span_w * 94) / 100;
        if end_dx <= start_dx + 20 {
            return 0;
        }
        let y0 = cur.y_bot;
        let y1 = nxt.y_top;
        let gap_rows = y1.saturating_sub(y0);
        if gap_rows < 4 {
            return 0;
        }
        let win = 5usize;
        let mut hits: Vec<usize> = Vec::new();
        for dx in start_dx..end_dx {
            let cx = x0 + dx;
            let lx = cx.saturating_sub(win).max(x0);
            let rx = (cx + win).min(x1);
            let mut covered = 0usize;
            let mut total = 0usize;
            let mut y = y0;
            while y <= y1 {
                total += 1;
                let row = y * w;
                let mut dark = false;
                for x in lx..=rx {
                    if conn_mask.get(row + x).copied().unwrap_or(0) != 0
                        || work_gray.get_pixel(x as u32, y as u32)[0] < 170
                    {
                        dark = true;
                        break;
                    }
                }
                if dark {
                    covered += 1;
                }
                y += 2;
            }
            // Also verify the barline continues through both staff heights around cx
            if total > 0 && covered * 100 >= total * 82 {
                // Reject wide text/lyrics blobs: a barline is thin horizontally in the middle of the gap
                let mid_y = (y0 + y1) / 2;
                let mut wide_dark = 0usize;
                let check_l = cx.saturating_sub(14).max(x0);
                let check_r = (cx + 14).min(x1);
                for x in check_l..=check_r {
                    if work_gray.get_pixel(x as u32, mid_y as u32)[0] < 170 {
                        wide_dark += 1;
                    }
                }
                if wide_dark <= 10 {
                    hits.push(dx);
                }
            }
        }
        let min_gap = (span_w / 24).max(24);
        let mut clusters = 0usize;
        let mut last_x: Option<usize> = None;
        for dx in hits {
            if last_x.map(|lx| dx > lx + min_gap).unwrap_or(true) {
                clusters += 1;
            }
            last_x = Some(dx);
        }
        clusters
    };

    // Precompute pairwise links between consecutive bands
    let n_bands = bands.len();
    let mut left_links = vec![false; n_bands.saturating_sub(1)];
    let mut bridge_counts = vec![0usize; n_bands.saturating_sub(1)];
    let mut gaps = vec![0f32; n_bands.saturating_sub(1)];
    for k in 0..n_bands.saturating_sub(1) {
        gaps[k] = bands[k + 1].y_top.saturating_sub(bands[k].y_bot) as f32;
        left_links[k] = has_left_system_line(k, k + 1);
        bridge_counts[k] = interior_barline_bridge_count(k, k + 1);
    }

    // Handwriting guard: on a uniform single-staff instrumental/vocal manuscript (e.g. 6-12 evenly
    // spaced staves with NO interior grand-staff barline bridges), a dark left page border or
    // curved left margin can falsely trigger `left_links` on 1-2 pairs and invent phantom Grand Staves.
    if handwriting && n_bands >= 4 {
        let bridged_pairs = bridge_counts.iter().filter(|&&c| c >= 2).count();
        if bridged_pairs == 0 {
            let mut sorted_g = gaps.clone();
            sorted_g.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let min_g = sorted_g.first().copied().unwrap_or(1.0).max(1.0);
            let max_g = sorted_g.last().copied().unwrap_or(1.0);
            let med_g = sorted_g[sorted_g.len() / 2].max(1.0);
            let uniform_spacing = (max_g / min_g) < 1.65 || (med_g / max_g) > 0.74;
            if uniform_spacing {
                for l in &mut left_links {
                    *l = false;
                }
            }
        }
    }

    // Measures horizontal non-barline ink density (lyrics/text!) in the vertical middle of the
    // gap between two adjacent staves. Vocal↔Piano gaps with lyrics have high density (0.12..0.45),
    // whereas Piano RH↔LH gaps are mostly open whitespace (< 0.06).
    let gap_lyrics_density = |idx_a: usize, idx_b: usize| -> f32 {
        let cur = &bands[idx_a];
        let nxt = &bands[idx_b];
        let y0 = cur.y_bot;
        let y1 = nxt.y_top;
        if y1 <= y0 + 12 {
            return 0.0;
        }
        let margin = ((y1 - y0) / 5).max(3);
        let gy0 = y0 + margin;
        let gy1 = y1.saturating_sub(margin);
        if gy1 <= gy0 + 4 {
            return 0.0;
        }
        let x0 = cur.x_min.max(nxt.x_min);
        let x1 = cur.x_max.min(nxt.x_max);
        if x1 <= x0 + 60 {
            return 0.0;
        }
        let span_w = x1 - x0;
        let sx0 = x0 + (span_w * 8) / 100;
        let sx1 = x0 + (span_w * 92) / 100;
        let band_h = (gy1 - gy0).max(1);
        let mut lyric_cols = 0usize;
        let mut total_cols = 0usize;
        for x in (sx0..sx1).step_by(2) {
            total_cols += 1;
            let mut dark_rows = 0usize;
            for y in gy0..gy1 {
                if work_gray.get_pixel(x as u32, y as u32)[0] < 165 {
                    dark_rows += 1;
                }
            }
            // Lyrics occupy a horizontal slice (~15%..72% of gap height), NOT full 85%+ vertical barlines
            if dark_rows >= 2 && dark_rows * 100 <= band_h * 75 {
                lyric_cols += 1;
            }
        }
        lyric_cols as f32 / total_cols.max(1) as f32
    };

    // Group consecutive bands into page systems (rows of simultaneous staves)
    let mut raw_groups: Vec<Vec<usize>> = Vec::new();
    let any_explicit_link = left_links.iter().any(|&b| b) || bridge_counts.iter().any(|&c| c >= 2);
    if any_explicit_link {
        let mut cur_grp: Vec<usize> = vec![0];
        for k in 0..n_bands.saturating_sub(1) {
            // Guard against clipped-margin piano pages where a dark margin artifact touches
            // the left edge across inter-system gaps: if an unbridged gap sits directly after
            // a strongly bridged Grand Staff (RH↔LH) AND directly before another bridged Grand Staff,
            // it is an inter-system break unless the gap is noticeably tighter than the grand staff!
            let between_two_grandstaffs = bridge_counts[k] == 0
                && k > 0
                && k + 1 < bridge_counts.len()
                && bridge_counts[k - 1] >= 2
                && bridge_counts[k + 1] >= 2
                && gaps[k] >= gaps[k - 1] * 0.90;

            let linked = !between_two_grandstaffs
                && (left_links[k]
                    || (bridge_counts[k] >= 2 && gaps[k] <= refined_unit * 14.0)
                    || (bridge_counts[k] >= 1
                        && gaps[k] <= refined_unit * 11.5
                        && gaps.get(k + 1).map(|&ga| gaps[k] < ga * 0.80).unwrap_or(true)));
            if linked {
                cur_grp.push(k + 1);
            } else {
                raw_groups.push(cur_grp);
                cur_grp = vec![k + 1];
            }
        }
        raw_groups.push(cur_grp);
    } else {
        // Fallback when no left connectors or bridges are visible (faint piano scan or single-staff page):
        // preserve classic alternating piano pair heuristic!
        let mut i = 0usize;
        while i < n_bands {
            if i + 1 < n_bands {
                let x_align = (bands[i].x_min as isize - bands[i + 1].x_min as isize).unsigned_abs()
                    as f32
                    <= refined_unit * 8.0;
                let gap = gaps[i];
                let gap_after = gaps.get(i + 1).copied();
                let spacing_pair = x_align
                    && gap <= refined_unit * 12.0
                    && gap_after.map(|ga| gap < ga * 0.80).unwrap_or(false);
                if spacing_pair {
                    raw_groups.push(vec![i, i + 1]);
                    i += 2;
                    continue;
                }
            }
            raw_groups.push(vec![i]);
            i += 1;
        }
    }

    // Handwriting-only: guard against noisy left margins welding multiple systems into a single
    // giant 5-12 staff group (which would explode part count into 6-10 phantom voices!).
    // Split any oversized handwritten group at unbridged internal gaps that are noticeably wider
    // than the group's typical intra-system gap (or at every pair if alternating piano bridges!).
    if handwriting {
        let mut split_groups: Vec<Vec<usize>> = Vec::with_capacity(raw_groups.len());
        for grp in raw_groups {
            if grp.len() >= 5 {
                let mut internal_gaps: Vec<f32> = grp
                    .windows(2)
                    .map(|w| gaps.get(w[0]).copied().unwrap_or(0.0))
                    .collect();
                internal_gaps.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                let med_gap = internal_gaps[internal_gaps.len() / 2].max(1.0);
                let mut cur: Vec<usize> = vec![grp[0]];
                for w in grp.windows(2) {
                    let k = w[0];
                    let g = gaps.get(k).copied().unwrap_or(0.0);
                    let b = bridge_counts.get(k).copied().unwrap_or(0);
                    let next_b = bridge_counts.get(k + 1).copied().unwrap_or(0);
                    let prev_b = if k > 0 {
                        bridge_counts.get(k - 1).copied().unwrap_or(0)
                    } else {
                        0
                    };
                    let clear_break = (b == 0 && g > med_gap * 1.28 && g > refined_unit * 3.5)
                        || (b == 0 && prev_b >= 1 && next_b >= 1 && g >= med_gap * 0.92);
                    if clear_break {
                        split_groups.push(cur);
                        cur = vec![w[1]];
                    } else {
                        cur.push(w[1]);
                    }
                }
                split_groups.push(cur);
            } else {
                split_groups.push(grp);
            }
        }
        raw_groups = split_groups;

        // Guard 2: If a dark/textured left page edge welded 4+ staves of a solo handwritten
        // manuscript into one giant multi-voice group (e.g. 6 staves of a 9-staff violin part),
        // check whether this is a genuine orchestral/choir system (clefs on >= 65% of staves AND
        // strong interior barline bridges on >= 50% of pairs). If not, split into solo staves!
        let mut un_welded: Vec<Vec<usize>> = Vec::with_capacity(raw_groups.len() + 4);
        for grp in raw_groups {
            if grp.len() >= 4 {
                let mut staves_with_clef = 0usize;
                for &b_idx in &grp {
                    let b = &bands[b_idx];
                    let x_end = (b.x_min + ((b.x_max.saturating_sub(b.x_min)) * 16) / 100).min(w);
                    let mut chits = 0usize;
                    for y in b.y_top..=b.y_bot.min(h.saturating_sub(1)) {
                        let row = y * w;
                        for x in b.x_min..x_end {
                            if clefs_mask[row + x] != 0 {
                                chits += 1;
                            }
                        }
                    }
                    if chits >= 18 {
                        staves_with_clef += 1;
                    }
                }
                let strong_bridges = grp
                    .windows(2)
                    .filter(|w2| bridge_counts.get(w2[0]).copied().unwrap_or(0) >= 2)
                    .count();
                let pairs = grp.len().saturating_sub(1).max(1);
                let genuine_multi =
                    staves_with_clef * 100 >= grp.len() * 65 && strong_bridges * 2 >= pairs;
                if !genuine_multi {
                    for &idx in &grp {
                        un_welded.push(vec![idx]);
                    }
                    continue;
                }
            }
            un_welded.push(grp);
        }
        raw_groups = un_welded;

        // Guard 3: Also guard against a single phantom 2-staff Grand Staff on an overwhelmingly single-staff
        // handwritten manuscript (e.g. 7-8 single staves + 1 accidental pair with bridge_count <= 1
        // caused by a tall barline/stem touching the next line): split that isolated pair back!
        if raw_groups.len() >= 4 {
            let single_cnt = raw_groups.iter().filter(|g| g.len() == 1).count();
            if single_cnt * 4 >= raw_groups.len() * 3 {
                let mut ungrouped: Vec<Vec<usize>> = Vec::with_capacity(raw_groups.len() + 2);
                for grp in raw_groups {
                    if grp.len() == 2 && bridge_counts.get(grp[0]).copied().unwrap_or(0) <= 1 {
                        ungrouped.push(vec![grp[0]]);
                        ungrouped.push(vec![grp[1]]);
                    } else {
                        ungrouped.push(grp);
                    }
                }
                raw_groups = ungrouped;
            }
        }
    }

    // Drop tiny stray single-staff fragments (e.g. bottom-of-page range legends next to page numbers)
    // when the page clearly consists of full-width multi-staff systems.
    let multi_widths: Vec<usize> = raw_groups
        .iter()
        .filter(|g| g.len() >= 2)
        .map(|g| {
            let xmin = g.iter().map(|&idx| bands[idx].x_min).min().unwrap_or(0);
            let xmax = g.iter().map(|&idx| bands[idx].x_max).max().unwrap_or(0);
            xmax.saturating_sub(xmin)
        })
        .collect();
    if multi_widths.len() >= 2 {
        let mut sorted_w = multi_widths;
        sorted_w.sort_unstable();
        let med_w = sorted_w[sorted_w.len() / 2];
        raw_groups.retain(|g| {
            if g.len() >= 2 {
                return true;
            }
            let b = &bands[g[0]];
            b.x_max.saturating_sub(b.x_min) * 2 >= med_w
        });
    }

    // Partition each page system group into part slices: Vec<bool> where true = Grand(2 staves), false = Single(1 staff)
    let partition_group = |grp: &[usize]| -> Vec<bool> {
        let k = grp.len();
        match k {
            0 => vec![],
            1 => vec![false],
            2 => {
                let i0 = grp[0];
                let b01 = bridge_counts.get(i0).copied().unwrap_or(0);
                let g01 = gaps.get(i0).copied().unwrap_or(0.0);
                // 2 staves with interior barlines OR compact piano gap -> Piano Grand Staff;
                // 2 staves separated by huge lyrics block (> 14*unit) with 0 interior barlines -> 2 Choir parts!
                if b01 >= 1 && g01 <= refined_unit * 14.5 {
                    vec![true]
                } else if g01 > refined_unit * 14.0 && b01 == 0 {
                    vec![false, false]
                } else if g01 <= refined_unit * 12.5 {
                    vec![true]
                } else {
                    vec![false, false]
                }
            }
            3 => {
                let b01 = bridge_counts.get(grp[0]).copied().unwrap_or(0);
                let b12 = bridge_counts.get(grp[1]).copied().unwrap_or(0);
                let g01 = gaps.get(grp[0]).copied().unwrap_or(0.0);
                let g12 = gaps.get(grp[1]).copied().unwrap_or(0.0);
                let lyr01 = gap_lyrics_density(grp[0], grp[1]);
                let lyr12 = gap_lyrics_density(grp[1], grp[2]);
                if lyr01 > lyr12 + 0.045 {
                    // Clear lyrics band between staff 0 and staff 1 -> Vocal/Solo + Piano Grand Staff!
                    vec![false, true]
                } else if b12 >= 1 && b01 == 0 {
                    vec![false, true] // Vocal/Solo + Piano (most common!)
                } else if b01 >= 2 && b12 == 0 && lyr01 <= lyr12 + 0.02 {
                    vec![true, false] // Piano + Bass / Organ manuals + pedal
                } else if b01 >= 1 && b12 >= 1 {
                    // Continuous full-system barlines through all 3 staves (very common in handwritten
                    // Vocal+Piano manuscripts): strongly prefer [Solo, Grand] unless upper pair is
                    // dramatically tighter (< 65%) with zero lyrics!
                    if g01 < g12 * 0.65 && lyr01 <= lyr12 + 0.01 {
                        vec![true, false]
                    } else {
                        vec![false, true]
                    }
                } else if b01 == 0 && b12 == 0 {
                    if g12 <= refined_unit * 12.5 && g12 < g01 * 0.92 {
                        vec![false, true]
                    } else if g01 <= refined_unit * 12.5 && g01 < g12 * 0.85 {
                        vec![true, false]
                    } else {
                        vec![false, false, false]
                    }
                } else if g12 <= g01 * 1.15 {
                    vec![false, true]
                } else {
                    vec![true, false]
                }
            }
            4 => {
                let b01 = bridge_counts.get(grp[0]).copied().unwrap_or(0);
                let b12 = bridge_counts.get(grp[1]).copied().unwrap_or(0);
                let b23 = bridge_counts.get(grp[2]).copied().unwrap_or(0);
                let g01 = gaps.get(grp[0]).copied().unwrap_or(0.0);
                let g23 = gaps.get(grp[2]).copied().unwrap_or(0.0);
                if b23 >= 1 && b01 == 0 && b12 == 0 && g23 <= refined_unit * 14.5 {
                    vec![false, false, true] // Duet + Piano
                } else if b01 >= 1
                    && b23 >= 1
                    && b12 == 0
                    && g01 <= refined_unit * 14.5
                    && g23 <= refined_unit * 14.5
                {
                    vec![true, true] // 2x Grand Staff (Closed SATB or Piano 4-hands)
                } else {
                    vec![false, false, false, false] // Open SATB Choir / String Quartet
                }
            }
            _ => {
                // General K >= 5 (e.g. SATB + Piano = 6 staves): pair Piano grand staff at bottom if bridged
                let mut res: Vec<bool> = Vec::new();
                let mut pos = 0usize;
                while pos < k {
                    if pos + 2 == k {
                        let b_last = bridge_counts.get(grp[pos]).copied().unwrap_or(0);
                        let g_last = gaps.get(grp[pos]).copied().unwrap_or(0.0);
                        if b_last >= 1 && g_last <= refined_unit * 14.5 {
                            res.push(true);
                            pos += 2;
                            continue;
                        }
                    }
                    res.push(false);
                    pos += 1;
                }
                res
            }
        }
    };

    let mut group_templates: Vec<Vec<bool>> = raw_groups.iter().map(|g| partition_group(g)).collect();

    // Enforce page-wide consensus template for groups of the same staff count K
    // (e.g. if 4 of 5 Vocal+Piano systems are [Single, Grand], enforce [Single, Grand] on all 5!)
    let mut template_votes: std::collections::HashMap<(usize, Vec<bool>), usize> =
        std::collections::HashMap::new();
    for (g, tmpl) in raw_groups.iter().zip(group_templates.iter()) {
        *template_votes.entry((g.len(), tmpl.clone())).or_insert(0) += 1;
    }
    let mut best_for_k: std::collections::HashMap<usize, Vec<bool>> =
        std::collections::HashMap::new();
    for ((k, tmpl), cnt) in template_votes {
        let replace = match best_for_k.get(&k) {
            None => true,
            Some(prev) => {
                let prev_cnt = raw_groups
                    .iter()
                    .zip(group_templates.iter())
                    .filter(|(g, t)| g.len() == k && *t == prev)
                    .count();
                cnt > prev_cnt
            }
        };
        if replace {
            best_for_k.insert(k, tmpl);
        }
    }
    for (g, tmpl) in raw_groups.iter().zip(group_templates.iter_mut()) {
        if let Some(best) = best_for_k.get(&g.len()) {
            *tmpl = best.clone();
        }
    }

    // Determine dominant multi-part template on the page so a piano-only intro/interlude system
    // ([Grand]) maps to the Piano part_slot (e.g. slot 1) instead of overwriting Vocal (slot 0)!
    let dominant_multi_tmpl: Option<Vec<bool>> = group_templates
        .iter()
        .filter(|t| t.len() >= 2)
        .max_by_key(|t| t.len())
        .cloned();

    // Flatten into concrete crop specs:
    // (y_top, y_bot, x_min, x_max, is_grandstaff, system_group, part_slot, sub_bands)
    let mut systems_raw: Vec<(
        usize,
        usize,
        usize,
        usize,
        bool,
        usize,
        usize,
        Vec<(usize, usize)>,
    )> = Vec::new();
    for (sys_group_idx, (grp, tmpl)) in raw_groups.iter().zip(group_templates.iter()).enumerate() {
        let mut cursor = 0usize;
        for (slot_idx, &is_grand) in tmpl.iter().enumerate() {
            let assigned_slot = if tmpl.len() == 1 && is_grand {
                if let Some(ref dom) = dominant_multi_tmpl {
                    if dom.last() == Some(&true) {
                        dom.len() - 1
                    } else {
                        slot_idx
                    }
                } else {
                    slot_idx
                }
            } else {
                slot_idx
            };

            if is_grand && cursor + 1 < grp.len() {
                let b0 = &bands[grp[cursor]];
                let b1 = &bands[grp[cursor + 1]];
                systems_raw.push((
                    b0.y_top,
                    b1.y_bot,
                    b0.x_min.min(b1.x_min),
                    b0.x_max.max(b1.x_max),
                    true,
                    sys_group_idx,
                    assigned_slot,
                    vec![(b0.y_top, b0.y_bot), (b1.y_top, b1.y_bot)],
                ));
                cursor += 2;
            } else if cursor < grp.len() {
                let b0 = &bands[grp[cursor]];
                systems_raw.push((
                    b0.y_top,
                    b0.y_bot,
                    b0.x_min,
                    b0.x_max,
                    false,
                    sys_group_idx,
                    assigned_slot,
                    vec![(b0.y_top, b0.y_bot)],
                ));
                cursor += 1;
            }
        }
    }

    // 4. Crop each system/part cleanly with homr margins and fit onto 1280x256 white canvas.
    //    For single-staff vocal/choir parts, use tighter bottom padding so lyrics below the staff
    //    do not bleed into the Transformer crop and create phantom notes!
    let has_multi_part_layout = systems_raw.iter().any(|s| s.6 > 0);

    let mut out: Vec<DetectedSystem> = Vec::with_capacity(systems_raw.len());
    for (idx, &(y_top, y_bot, x_min, x_max, is_grandstaff, system_group, part_slot, ref sub_bands)) in
        systems_raw.iter().enumerate()
    {
        let pad_x = if handwriting {
            (refined_unit * 2.1).round() as usize
        } else {
            (refined_unit * 2.2).round() as usize
        };
        let pad_y_top = if is_grandstaff {
            (refined_unit * 3.0).round() as usize
        } else {
            (refined_unit * 2.5).round() as usize
        };
        let pad_y_bot = if is_grandstaff {
            (refined_unit * 3.0).round() as usize
        } else {
            (refined_unit * 2.1).round() as usize
        };

        let prev_limit = if idx > 0 {
            let prev_bot = systems_raw[idx - 1].1;
            let same_sys = systems_raw[idx - 1].5 == system_group;
            let frac = if same_sys { 2 } else { 3 };
            prev_bot.saturating_add((y_top.saturating_sub(prev_bot)) / frac)
        } else {
            0
        };
        let next_limit = if idx + 1 < systems_raw.len() {
            let next_top = systems_raw[idx + 1].0;
            let same_sys = systems_raw[idx + 1].5 == system_group;
            let frac = if same_sys { 2 } else { 3 };
            next_top.saturating_sub((next_top.saturating_sub(y_bot)) / frac)
        } else {
            h
        };

        let cx0 = x_min.saturating_sub(pad_x);
        let cx1 = (x_max + pad_x).min(w);
        let cy0 = y_top.saturating_sub(pad_y_top).max(prev_limit);
        let cy1 = (y_bot + pad_y_bot).min(next_limit).min(h);

        let crop_w = cx1.saturating_sub(cx0) as u32;
        let crop_h = cy1.saturating_sub(cy0) as u32;
        if crop_w < 32 || crop_h < 16 {
            continue;
        }

        let mut raw_crop =
            image::imageops::crop_imm(&work_gray, cx0 as u32, cy0 as u32, crop_w, crop_h)
                .to_image();
        let is_vocal_above_piano = handwriting && has_multi_part_layout && !is_grandstaff;
        if handwriting {
            clean_handwriting_crop_margins(
                &mut raw_crop,
                &staff_mask,
                &notehead_mask,
                &clefs_mask,
                &conn_mask,
                w,
                cx0,
                cy0,
                x_min,
                x_max,
                y_top,
                y_bot,
                refined_unit,
                is_vocal_above_piano,
            );
        }
        let cropped = if handwriting {
            straighten_curved_system(
                &raw_crop,
                &staff_mask,
                w,
                h,
                cx0,
                cy0,
                sub_bands,
                refined_unit,
            )
        } else {
            raw_crop
        };

        // Check whether Segnet sees a drawn clef/key signature near the left of this staff.
        // Clefless continuation staves on historical manuscripts get `has_left_clef = false`,
        // which signals the Transformer decoder to lock onto the part's established clef!
        let sy0_rel = y_top.saturating_sub(cy0).min((crop_h as usize).saturating_sub(1));
        let sy1_rel = y_bot.saturating_sub(cy0).min((crop_h as usize).saturating_sub(1));
        let (has_left_clef, left_header_w) = detect_left_clef_header(
            &clefs_mask,
            &notehead_mask,
            w,
            cx0,
            cy0,
            crop_w as usize,
            sy0_rel,
            sy1_rel,
            refined_unit,
        );

        let wf = w.max(1) as f32;
        let hf = h.max(1) as f32;
        let visual_barline_xs = if is_grandstaff {
            detect_visual_grandstaff_barlines(&work_gray, &conn_mask, y_top, y_bot, x_min, x_max)
        } else {
            detect_visual_single_staff_barlines(&work_gray, &conn_mask, y_top, y_bot, x_min, x_max)
        };
        let visual_bar_count = if is_grandstaff || handwriting {
            visual_barline_xs.len()
        } else {
            0
        };
        let header_end_x = if left_header_w > 0 {
            ((cx0 + left_header_w) as f32 / wf).clamp(cx0 as f32 / wf, (cx1 as f32 / wf) - 0.04)
        } else {
            (cx0 as f32 / wf + 0.03).min((cx1 as f32 / wf) - 0.04)
        };

        let canvas = fit_on_tromr_canvas(&cropped);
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
            visual_barline_xs,
            header_end_x,
            system_group,
            part_slot,
            chunk_idx: 0,
            total_chunks: 1,
            has_prepended_header: false,
            has_left_clef,
        });
    }

    if out.is_empty() {
        return Err("Keine gültigen Notenzeilen extrahiert.".to_string());
    }

    // Detect printed tempo word (e.g. Allegretto / Vivace) & metronome (e.g. ♩ = 140) above System 1
    let detected_tempo = systems_raw
        .first()
        .and_then(|&(y_top, _y_bot, x_min, x_max, _, _, _, _)| {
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

/// Detects continuous full-height barlines spanning both staves of a piano grand staff,
/// fusing Segnet's stems/symbols mask (`conn_mask`) with tilt/curve-tolerant grayscale tracing
/// so even slightly curved or antialiased smartphone photos report exact barline x coordinates.
fn detect_visual_grandstaff_barlines(
    gray: &GrayImage,
    conn_mask: &[u8],
    y_top: usize,
    y_bot: usize,
    x_min: usize,
    x_max: usize,
) -> Vec<f32> {
    let (w, h) = gray.dimensions();
    let wi = w as usize;
    let hi = h as usize;
    let y0 = y_top.min(hi.saturating_sub(1));
    let y1 = y_bot.min(hi.saturating_sub(1));
    let x0 = x_min.min(wi.saturating_sub(1));
    let x1 = (x_max + 4).min(wi.saturating_sub(1));
    if y1 <= y0 + 24 || x1 <= x0 + 60 {
        return Vec::new();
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

    // Cluster adjacent hit columns (at least 4% of system width apart) into distinct barline centers
    let min_gap = (span_w / 24).max(24);
    let wf = w.max(1) as f32;
    let mut barlines: Vec<f32> = Vec::new();
    let mut last_x: Option<usize> = None;
    let mut cur_sum = 0usize;
    let mut cur_cnt = 0usize;
    for dx in hits {
        if last_x.map(|lx| dx > lx + min_gap).unwrap_or(false) && cur_cnt > 0 {
            let center_x = x0 + (cur_sum / cur_cnt);
            barlines.push((center_x as f32 / wf).clamp(0.0, 1.0));
            cur_sum = 0;
            cur_cnt = 0;
        }
        cur_sum += dx;
        cur_cnt += 1;
        last_x = Some(dx);
    }
    if cur_cnt > 0 {
        let center_x = x0 + (cur_sum / cur_cnt);
        barlines.push((center_x as f32 / wf).clamp(0.0, 1.0));
    }

    // Sanity cap (a single piano system has between 1 and 12 measures)
    if (1..=12).contains(&barlines.len()) {
        barlines
    } else {
        Vec::new()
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

/// Piecewise vertical de-warping for wavy, drooping, or locally-sloped handwritten staves:
/// tracks each sub-staff's vertical center independently relative to its own median Y across
/// 16 horizontal strips (avoiding grand-staff centroid jumps when one staff has fewer mask pixels!),
/// smooths out jitter, and shifts each column vertically via bilinear interpolation.
#[allow(clippy::too_many_arguments)]
fn straighten_curved_system(
    crop: &GrayImage,
    staff_mask: &[u8],
    page_w: usize,
    page_h: usize,
    cx0: usize,
    cy0: usize,
    sub_bands: &[(usize, usize)],
    refined_unit: f32,
) -> GrayImage {
    let (cw, ch) = crop.dimensions();
    let wi = cw as usize;
    let hi = ch as usize;
    if wi < 120 || hi < 24 || sub_bands.is_empty() {
        return crop.clone();
    }

    const STRIPS: usize = 16;
    let strip_w = (wi / STRIPS).max(1);
    let pad = (refined_unit * 0.9).round() as usize;

    // Compute relative offset curve for each sub-staff independently, then average
    let mut sum_off = vec![0.0f32; STRIPS];
    let mut cnt_off = vec![0u32; STRIPS];
    let max_shift = (refined_unit * 1.6).clamp(8.0, 42.0);

    for &(sb_top, sb_bot) in sub_bands {
        let band_y0 = sb_top.saturating_sub(pad).max(cy0);
        let band_y1 = (sb_bot + pad).min(cy0 + hi).min(page_h);
        if band_y1 <= band_y0 + 6 {
            continue;
        }
        let mut centers: Vec<Option<f32>> = vec![None; STRIPS];
        for s in 0..STRIPS {
            let sx0 = cx0 + s * strip_w;
            let sx1 = (if s + 1 == STRIPS {
                cx0 + wi
            } else {
                sx0 + strip_w
            })
            .min(page_w);
            let mut y_sum = 0.0f64;
            let mut cnt = 0u64;
            for y in band_y0..band_y1 {
                let row = y * page_w;
                for x in sx0..sx1 {
                    if staff_mask[row + x] != 0 {
                        y_sum += y as f64;
                        cnt += 1;
                    }
                }
            }
            if cnt >= 18 {
                centers[s] = Some((y_sum / cnt as f64) as f32);
            }
        }
        let valid_vals: Vec<f32> = centers.iter().filter_map(|&v| v).collect();
        if valid_vals.len() < 6 {
            continue;
        }
        let mut sorted = valid_vals;
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let median_y = sorted[sorted.len() / 2];

        for s in 0..STRIPS {
            let raw_y = if let Some(v) = centers[s] {
                v
            } else {
                let left = (0..s).rev().find_map(|i| centers[i].map(|v| (i, v)));
                let right = ((s + 1)..STRIPS).find_map(|i| centers[i].map(|v| (i, v)));
                match (left, right) {
                    (Some((li, lv)), Some((ri, rv))) => {
                        let t = (s - li) as f32 / (ri - li) as f32;
                        lv + t * (rv - lv)
                    }
                    (Some((_, lv)), None) => lv,
                    (None, Some((_, rv)),) => rv,
                    (None, None) => median_y,
                }
            };
            let delta = (raw_y - median_y).clamp(-max_shift, max_shift);
            sum_off[s] += delta;
            cnt_off[s] += 1;
        }
    }

    if cnt_off.iter().all(|&c| c == 0) {
        return crop.clone();
    }
    let mut offsets: Vec<f32> = (0..STRIPS)
        .map(|s| {
            if cnt_off[s] > 0 {
                sum_off[s] / cnt_off[s] as f32
            } else {
                0.0
            }
        })
        .collect();

    // 2 passes of 3-tap smoothing so curvature correction is silky-smooth with zero stair-stepping
    for _ in 0..2 {
        let prev = offsets.clone();
        for s in 0..STRIPS {
            let l = prev[s.saturating_sub(1)];
            let c = prev[s];
            let r = prev[(s + 1).min(STRIPS - 1)];
            offsets[s] = 0.25 * l + 0.50 * c + 0.25 * r;
        }
    }

    let min_off = offsets.iter().copied().fold(f32::INFINITY, f32::min);
    let max_off = offsets.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    // Skip warping if the staff is already straight (< 3.0px total sag)
    if (max_off - min_off) < 3.0 {
        return crop.clone();
    }

    let mut dst = GrayImage::from_pixel(cw, ch, Luma([255u8]));
    for x in 0..wi {
        // Linear interpolation between strip centers
        let pos = ((x as f32 + 0.5) / strip_w as f32) - 0.5;
        let s0 = pos.floor().clamp(0.0, (STRIPS - 1) as f32) as usize;
        let s1 = (s0 + 1).min(STRIPS - 1);
        let frac = (pos - s0 as f32).clamp(0.0, 1.0);
        let dy = offsets[s0] * (1.0 - frac) + offsets[s1] * frac;

        for y in 0..hi {
            let sy = y as f32 + dy;
            if sy >= 0.0 && sy < (hi - 1) as f32 {
                let y0 = sy.floor() as u32;
                let fy = sy - y0 as f32;
                let p0 = crop.get_pixel(x as u32, y0)[0] as f32;
                let p1 = crop.get_pixel(x as u32, y0 + 1)[0] as f32;
                let v = (p0 * (1.0 - fy) + p1 * fy).round().clamp(0.0, 255.0) as u8;
                dst.put_pixel(x as u32, y as u32, Luma([v]));
            }
        }
    }
    dst
}

/// Cleans outer horizontal margins (dark photo edges/sleeves/book spines) and disconnected
/// non-music title/lyric bands in the outer vertical padding of a handwritten system crop
/// using Segnet's own pixel masks, while preserving every ledger-line note and stem.
#[allow(clippy::too_many_arguments)]
fn clean_handwriting_crop_margins(
    crop: &mut GrayImage,
    staff_mask: &[u8],
    notehead_mask: &[u8],
    clefs_mask: &[u8],
    conn_mask: &[u8],
    page_w: usize,
    cx0: usize,
    cy0: usize,
    x_min: usize,
    x_max: usize,
    y_top: usize,
    y_bot: usize,
    refined_unit: f32,
    tight_vocal_lyrics: bool,
) {
    let (cw, ch) = crop.dimensions();
    let wi = cw as usize;
    let hi = ch as usize;
    if wi < 40 || hi < 20 {
        return;
    }

    // 1. Clean right/left outer margin artifacts strictly beyond [x_min - 0.9u .. x_max + 0.8u]
    //    when those columns have no Segnet music masks (erases dark table/sleeve/book edges and
    //    cursive margin labels like "Piano" / "chant" without touching actual music!).
    let safe_l = x_min.saturating_sub((refined_unit * 0.9).round() as usize).saturating_sub(cx0);
    let safe_r = (x_max + (refined_unit * 0.8).round() as usize).saturating_sub(cx0).min(wi);

    for x in 0..safe_l.min(wi) {
        let px = cx0 + x;
        let mut music_px = 0usize;
        for y in 0..hi {
            let idx = (cy0 + y) * page_w + px;
            if staff_mask[idx] != 0 || notehead_mask[idx] != 0 || clefs_mask[idx] != 0 {
                music_px += 1;
            }
        }
        if music_px < 3 {
            for y in 0..hi {
                crop.put_pixel(x as u32, y as u32, Luma([255]));
            }
        }
    }
    for x in safe_r..wi {
        let px = cx0 + x;
        let mut music_px = 0usize;
        for y in 0..hi {
            let idx = (cy0 + y) * page_w + px;
            if staff_mask[idx] != 0 || notehead_mask[idx] != 0 || clefs_mask[idx] != 0 {
                music_px += 1;
            }
        }
        if music_px < 3 {
            for y in 0..hi {
                crop.put_pixel(x as u32, y as u32, Luma([255]));
            }
        }
    }

    // 2. Clean disconnected title / lyric rows in the outer top (> 1.45*unit above y_top)
    //    and outer bottom (> 1.45*unit below y_bot) padding zones whenever Segnet sees no noteheads
    //    or clefs there and the row sits beyond a clean gap from the staff.
    let top_staff_rel = y_top.saturating_sub(cy0);
    let bot_staff_rel = y_bot.saturating_sub(cy0).min(hi.saturating_sub(1));
    let safe_pad = (refined_unit * 1.45).round().max(10.0) as usize;

    // Top outer zone: erase clipped cursive titles ("Silver crown...", "Spring") at very top of crop
    if top_staff_rel > safe_pad {
        let outer_top = top_staff_rel - safe_pad;
        for y in 0..outer_top {
            let py = cy0 + y;
            let row = py * page_w;
            let mut seg_music = 0usize;
            for x in 0..wi {
                let idx = row + cx0 + x;
                if notehead_mask[idx] != 0 || clefs_mask[idx] != 0 {
                    seg_music += 1;
                }
            }
            if seg_music <= 4 {
                // Only erase pixels that are NOT part of a Segnet stem/symbol
                for x in 0..wi {
                    let idx = row + cx0 + x;
                    if conn_mask[idx] == 0 && notehead_mask[idx] == 0 && clefs_mask[idx] == 0 {
                        crop.put_pixel(x as u32, y as u32, Luma([255]));
                    }
                }
            }
        }
    }

    // Bottom outer zone: erase lyrics lines below bottom staff line if Segnet sees no noteheads.
    // On Vocal+Piano scores (`tight_vocal_lyrics`), lyrics sit right under the vocal staff
    // (~0.65 * unit below line 1) and must be cleaned so cursive words don't become fake low notes!
    let bot_safe_pad = if tight_vocal_lyrics {
        (refined_unit * 0.65).round().max(5.0) as usize
    } else {
        safe_pad
    };
    if bot_staff_rel + bot_safe_pad < hi {
        let outer_bot = bot_staff_rel + bot_safe_pad;
        for y in outer_bot..hi {
            let py = cy0 + y;
            let row = py * page_w;
            let mut seg_music = 0usize;
            for x in 0..wi {
                let idx = row + cx0 + x;
                if notehead_mask[idx] != 0 || clefs_mask[idx] != 0 {
                    seg_music += 1;
                }
            }
            if seg_music <= 4 || tight_vocal_lyrics {
                for x in 0..wi {
                    let idx = row + cx0 + x;
                    if conn_mask[idx] == 0 && notehead_mask[idx] == 0 && clefs_mask[idx] == 0 {
                        crop.put_pixel(x as u32, y as u32, Luma([255]));
                    }
                }
            }
        }
    }
}

/// Detects whether Segnet sees a drawn clef/key signature near the left of a staff crop
/// (stopping before any real noteheads!) and returns `(has_left_clef, header_end_x)`.
#[allow(clippy::too_many_arguments)]
fn detect_left_clef_header(
    clefs_mask: &[u8],
    notehead_mask: &[u8],
    page_w: usize,
    cx0: usize,
    cy0: usize,
    crop_w: usize,
    sy0_rel: usize,
    sy1_rel: usize,
    refined_unit: f32,
) -> (bool, usize) {
    let search_max_x = ((crop_w * 16) / 100).min(crop_w);
    let mut clef_start_x: Option<usize> = None;
    let mut clef_end_x = 0usize;
    let mut clef_hits = 0usize;
    let mut note_hits_seen = 0usize;
    for x in 0..search_max_x {
        let px = cx0 + x;
        let mut col_clef = 0usize;
        let mut col_note = 0usize;
        for y in sy0_rel..=sy1_rel {
            let idx = (cy0 + y) * page_w + px;
            if clefs_mask.get(idx).copied().unwrap_or(0) != 0 {
                col_clef += 1;
            }
            if notehead_mask.get(idx).copied().unwrap_or(0) != 0 {
                col_note += 1;
            }
        }
        // Stop scanning once actual notes begin (so we never treat a mid-line accidental as a clef!)
        if col_note >= 4 {
            note_hits_seen += col_note;
            if note_hits_seen >= 24 {
                break;
            }
        }
        if col_clef >= 2 {
            if clef_start_x.is_none() {
                clef_start_x = Some(x);
            }
            clef_hits += col_clef;
            clef_end_x = x;
        }
    }
    let start_x = clef_start_x.unwrap_or(0);
    let span = clef_end_x.saturating_sub(start_x);
    let has_clef = clef_hits >= 18 && span >= (refined_unit * 0.9) as usize;
    let header_end = if has_clef {
        (clef_end_x + (refined_unit * 0.7).round() as usize).min(search_max_x)
    } else {
        0
    };
    (has_clef, header_end)
}

/// Detects interior vertical barlines on a single staff and returns normalized x coordinates.
fn detect_visual_single_staff_barlines(
    gray: &GrayImage,
    conn_mask: &[u8],
    y_top: usize,
    y_bot: usize,
    x_min: usize,
    x_max: usize,
) -> Vec<f32> {
    let (w, h) = gray.dimensions();
    let wi = w as usize;
    let hi = h as usize;
    let y0 = y_top.min(hi.saturating_sub(1));
    let y1 = y_bot.min(hi.saturating_sub(1));
    let x0 = x_min.min(wi.saturating_sub(1));
    let x1 = (x_max + 4).min(wi.saturating_sub(1));
    if y1 <= y0 + 16 || x1 <= x0 + 80 {
        return Vec::new();
    }
    let span_w = x1 - x0;
    let staff_h = y1 - y0;
    let win = 3usize;
    let start_dx = (span_w * 8) / 100;
    let mut hits: Vec<usize> = Vec::new();

    for dx in start_dx..span_w {
        let cx = x0 + dx;
        let lx = cx.saturating_sub(win).max(x0);
        let rx = (cx + win).min(x1);
        let mut covered = 0usize;
        let mut total = 0usize;
        for y in y0..=y1 {
            total += 1;
            let row = y * wi;
            let mut dark = false;
            for x in lx..=rx {
                if conn_mask.get(row + x).copied().unwrap_or(0) != 0
                    || gray.get_pixel(x as u32, y as u32)[0] < 165
                {
                    dark = true;
                    break;
                }
            }
            if dark {
                covered += 1;
            }
        }
        // Require full 5-line vertical coverage AND ensure it's not a wide chord/notehead cluster
        if total > 0 && covered * 100 >= total * 88 {
            let mid_y = (y0 + y1) / 2;
            let mut wide = 0usize;
            for x in cx.saturating_sub(6).max(x0)..=(cx + 6).min(x1) {
                if gray.get_pixel(x as u32, mid_y as u32)[0] < 165 {
                    wide += 1;
                }
            }
            if wide <= 5 && staff_h >= 18 {
                hits.push(dx);
            }
        }
    }

    let min_gap = (span_w / 26).max(24);
    let wf = w.max(1) as f32;
    let mut barlines: Vec<f32> = Vec::new();
    let mut last_x: Option<usize> = None;
    let mut cur_sum = 0usize;
    let mut cur_cnt = 0usize;
    for dx in hits {
        if last_x.map(|lx| dx > lx + min_gap).unwrap_or(false) && cur_cnt > 0 {
            let center_x = x0 + (cur_sum / cur_cnt);
            barlines.push((center_x as f32 / wf).clamp(0.0, 1.0));
            cur_sum = 0;
            cur_cnt = 0;
        }
        cur_sum += dx;
        cur_cnt += 1;
        last_x = Some(dx);
    }
    if cur_cnt > 0 {
        let center_x = x0 + (cur_sum / cur_cnt);
        barlines.push((center_x as f32 / wf).clamp(0.0, 1.0));
    }
    if (1..=18).contains(&barlines.len()) {
        barlines
    } else {
        Vec::new()
    }
}
