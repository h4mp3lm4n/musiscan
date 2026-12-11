use image::{DynamicImage, GenericImageView, GrayImage, Luma};
use std::path::Path;

pub struct PreprocessTelemetry {
    pub width: u32,
    pub height: u32,
    pub shadow_normalized: bool,
}

/// Pure-Rust cross-platform sheet music preprocessing (runs natively on Windows, Android & iOS):
/// - Caps oversized camera photos cleanly to <= 2800x4000 while preserving crisp staff lines
/// - Detects uneven smartphone lighting / shadows via fast integral-image box blur
/// - Divides out uneven background illumination so black notes pop cleanly against white paper
pub fn preprocess_sheet_to_gray(
    raw_bytes: &[u8],
) -> Result<(GrayImage, PreprocessTelemetry), String> {
    preprocess_sheet_to_gray_with_mode(raw_bytes, false)
}

/// Mode-aware sheet music preprocessing.
/// When `handwriting == true`:
/// - Uses chroma-aware ink extraction (`min(luma, min(R,G,B)+10)`) so blue/red ballpoint pen pops dark
/// - Always normalizes background illumination + boosts faint gray pencil strokes with adaptive S-curve
/// - Suppresses pale paper grain / back-page bleed-through to pure white
/// - Repairs 1px pen-skip micro-breaks along stems & hand-drawn staff lines
pub fn preprocess_sheet_to_gray_with_mode(
    raw_bytes: &[u8],
    handwriting: bool,
) -> Result<(GrayImage, PreprocessTelemetry), String> {
    let mut img = image::load_from_memory(raw_bytes)
        .map_err(|e| format!("Bild konnte nicht dekodiert werden: {e}"))?;

    // Only cap truly oversized smartphone photos (> 2800px wide or > 4000px tall)
    // so standard 300 DPI portrait A4 scans (2481x3508) are NOT downscaled below 1920px wide!
    let (w, h) = img.dimensions();
    if w > 2800 || h > 4000 {
        img = img.resize(2800, 4000, image::imageops::FilterType::Lanczos3);
    }

    let gray: GrayImage = if handwriting {
        // Chroma-aware ink extraction: blue/red/purple ballpoint pen becomes crisp dark ink!
        let rgb = img.to_rgb8();
        let (rw, rh) = rgb.dimensions();
        let mut out = GrayImage::new(rw, rh);
        for (x, y, px) in rgb.enumerate_pixels() {
            let r = px[0] as u16;
            let g = px[1] as u16;
            let b = px[2] as u16;
            let luma = (77 * r + 150 * g + 29 * b) >> 8;
            let min_ch = r.min(g).min(b);
            let ink = luma.min(min_ch + 10).min(255) as u8;
            out.put_pixel(x, y, Luma([ink]));
        }
        out
    } else {
        img.to_luma8()
    };
    let (gw, gh) = gray.dimensions();

    // Estimate PURE paper background illumination via morphological dilation (local max)
    // followed by smooth box blur: removes black notes/beams/text completely so dense
    // passages never falsely trigger shadow normalization or create halos around barlines!
    let dilate_r = ((gw.min(gh) / 80) as i32).clamp(10, 22);
    let paper_max = max_filter_gray(&gray, dilate_r);
    let blur_r = ((gw.min(gh) / 30) as i32).clamp(18, 48);
    let bg = box_blur_gray(&paper_max, blur_r);

    // Sample interior (skipping 3% border framing) to measure genuine lighting unevenness
    let mx = (gw / 32).max(1);
    let my = (gh / 32).max(1);
    let mut min_bg = 255u8;
    let mut max_bg = 0u8;
    for y in my..(gh.saturating_sub(my).max(my + 1)) {
        for x in mx..(gw.saturating_sub(mx).max(mx + 1)) {
            let v = bg.get_pixel(x, y)[0];
            if v < min_bg {
                min_bg = v;
            }
            if v > max_bg {
                max_bg = v;
            }
        }
    }
    let uneven = (max_bg.saturating_sub(min_bg)) > 20 || max_bg < 238;

    let final_gray: GrayImage = if handwriting {
        // Compute normalized ratios and measure ink darkness distribution so faint pencil
        // (e.g. gray 150 on paper 230) is boosted to crisp dark ink without amplifying paper noise!
        // Skip dark outer scanner borders / dark desks (bg < 95) when calibrating dark_anchor,
        // and neutralize solid black scanner/table borders (bg < 68 && paper_max < 85) to white
        // so dark frames never fool staff-spacing estimation or left-system-line grouping!
        let mut norm_buf = vec![255u8; (gw * gh) as usize];
        let mut hist = [0u32; 256];
        for y in 0..gh {
            let row = (y * gw) as usize;
            for x in 0..gw {
                let b_u8 = bg.get_pixel(x, y)[0];
                let pmax_u8 = paper_max.get_pixel(x, y)[0];
                if b_u8 < 68 && pmax_u8 < 85 {
                    norm_buf[row + x as usize] = 255;
                    continue;
                }
                let fg = gray.get_pixel(x, y)[0] as f32;
                let b = (b_u8 as f32).max(20.0);
                let norm = ((fg / b) * 255.0).round().clamp(0.0, 255.0) as u8;
                norm_buf[row + x as usize] = norm;
                if b_u8 >= 95
                    && x >= mx
                    && x < gw.saturating_sub(mx)
                    && y >= my
                    && y < gh.saturating_sub(my)
                {
                    hist[norm as usize] += 1;
                }
            }
        }

        // Find the dark-ink quantile (1.5% darkest pixels) to calibrate pencil vs heavy black ink
        let total_interior: u32 = hist.iter().sum();
        let target_dark = (total_interior / 65).max(1);
        let mut acc = 0u32;
        let mut dark_anchor = 20.0f32;
        for (v, &c) in hist.iter().enumerate() {
            acc += c;
            if acc >= target_dark {
                dark_anchor = v as f32;
                break;
            }
        }
        // Only apply aggressive pencil boost when ink is genuinely faint (dark_anchor > 55);
        // keep clean black ink (dark_anchor <= 35) crisp and natural without over-thickening!
        let black_pt = (dark_anchor * 0.72).clamp(14.0, 145.0);
        let white_pt = if dark_anchor > 55.0 { 234.0f32 } else { 242.0f32 };
        let inv_span = 255.0 / (white_pt - black_pt).max(32.0);
        let gamma = if dark_anchor > 60.0 { 1.45f32 } else { 1.12f32 };

        let mut out = GrayImage::new(gw, gh);
        for y in 0..gh {
            let row = (y * gw) as usize;
            for x in 0..gw {
                let n = norm_buf[row + x as usize] as f32;
                let lin = ((n - black_pt) * inv_span / 255.0).clamp(0.0, 1.0);
                // S-curve / gamma darkens faint pencil strokes while keeping paper pure white
                let boosted = (lin.powf(gamma) * 255.0).round().clamp(0.0, 255.0) as u8;
                out.put_pixel(x, y, Luma([boosted]));
            }
        }
        // Repair 1px pen-skip micro-breaks only if image looks like faint pencil / noisy scan
        let mut cleaned = if dark_anchor > 45.0 || uneven {
            repair_broken_ink_strokes(&out)
        } else {
            out
        };
        whiten_dark_page_borders(&mut cleaned, &bg);
        cleaned
    } else if uneven {
        let mut out = GrayImage::new(gw, gh);
        for y in 0..gh {
            for x in 0..gw {
                let fg = gray.get_pixel(x, y)[0] as f32;
                let b = (bg.get_pixel(x, y)[0] as f32).max(16.0);
                // Match 7e7443e's crisp ink-vs-paper contrast for smartphone photos
                let norm = ((fg / b) * 255.0).clamp(0.0, 255.0);
                let stretched = ((norm - 16.0) * (255.0 / 228.0)).clamp(0.0, 255.0) as u8;
                out.put_pixel(x, y, Luma([stretched]));
            }
        }
        out
    } else {
        gray
    };

    Ok((
        final_gray,
        PreprocessTelemetry {
            width: gw,
            height: gh,
            shadow_normalized: uneven || handwriting,
        },
    ))
}

/// Reconnects 1px micro-breaks in faint pencil or skipping ballpoint pen strokes
/// (horizontal staff lines, vertical stems, diagonal beams) without bloating clean notes.
fn repair_broken_ink_strokes(src: &GrayImage) -> GrayImage {
    let (w, h) = src.dimensions();
    if w < 3 || h < 3 {
        return src.clone();
    }
    let mut dst = src.clone();
    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let c = src.get_pixel(x, y)[0];
            if c < 135 {
                continue;
            }
            let l = src.get_pixel(x - 1, y)[0];
            let r = src.get_pixel(x + 1, y)[0];
            let u = src.get_pixel(x, y - 1)[0];
            let d = src.get_pixel(x, y + 1)[0];
            // Bridge only if opposite neighbors are BOTH strong dark ink (1px break in a stroke)
            let horiz_bridge = l < 115 && r < 115;
            let vert_bridge = u < 115 && d < 115;
            if horiz_bridge || vert_bridge {
                let fill = if horiz_bridge && vert_bridge {
                    ((l as u16 + r as u16 + u as u16 + d as u16) / 4) as u8
                } else if horiz_bridge {
                    ((l as u16 + r as u16) / 2) as u8
                } else {
                    ((u as u16 + d as u16) / 2) as u8
                };
                dst.put_pixel(x, y, Luma([fill.min(c)]));
            }
        }
    }
    dst
}

/// Produces a slightly crisper, mildly stroke-reinforced variant of a 1280x256 system canvas
/// for selective Pass-2 handwriting consensus when Pass-1 output looks uncertain.
pub fn reinforce_handwriting_canvas(canvas: &GrayImage) -> GrayImage {
    let (w, h) = canvas.dimensions();
    if w < 3 || h < 3 {
        return canvas.clone();
    }
    let mut out = GrayImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let c = canvas.get_pixel(x, y)[0];
            // Gentle 3x3 weighted erosion for thin strokes + clean white floor
            let mut min_nb = c;
            if x > 0 && x + 1 < w && y > 0 && y + 1 < h {
                min_nb = min_nb
                    .min(canvas.get_pixel(x - 1, y)[0])
                    .min(canvas.get_pixel(x + 1, y)[0])
                    .min(canvas.get_pixel(x, y - 1)[0])
                    .min(canvas.get_pixel(x, y + 1)[0]);
            }
            // Blend 65% original + 35% min_nb when near a dark stroke, keeping bright paper pure white
            let val = if min_nb < 140 && c < 235 {
                let blended = (c as f32 * 0.62 + min_nb as f32 * 0.38).clamp(0.0, 255.0);
                // Crisp contrast punch
                (((blended - 20.0) * (255.0 / 215.0)).clamp(0.0, 255.0)) as u8
            } else if c > 235 {
                255
            } else {
                c
            };
            out.put_pixel(x, y, Luma([val]));
        }
    }
    out
}

/// Complementary handwriting canvas variant for Pass-2/3 TTA on heavy/bleeding quill ink
/// or noisy yellowed scans: cleans pale smudges/bleed-through to pure white and applies a
/// gentle morphological opening/thinning so dense 16th-note beams & noteheads stay distinct.
pub fn crispen_handwriting_canvas(canvas: &GrayImage) -> GrayImage {
    let (w, h) = canvas.dimensions();
    if w < 3 || h < 3 {
        return canvas.clone();
    }
    let mut out = GrayImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let c = canvas.get_pixel(x, y)[0];
            if c >= 210 {
                out.put_pixel(x, y, Luma([255]));
                continue;
            }
            let mut max_nb = c;
            if x > 0 && x + 1 < w && y > 0 && y + 1 < h {
                // Use 2nd-brightest 4-neighbor so thin 1px staff lines survive while bloated blobs crisp up
                let mut nbs = [
                    canvas.get_pixel(x - 1, y)[0],
                    canvas.get_pixel(x + 1, y)[0],
                    canvas.get_pixel(x, y - 1)[0],
                    canvas.get_pixel(x, y + 1)[0],
                ];
                nbs.sort_unstable();
                max_nb = nbs[2];
            }
            let blended = (c as f32 * 0.78 + max_nb as f32 * 0.22).clamp(0.0, 255.0);
            let val = (((blended - 8.0) * (255.0 / 212.0)).clamp(0.0, 255.0)) as u8;
            out.put_pixel(x, y, Luma([val]));
        }
    }
    out
}

/// Scans inward from all 4 image edges and whitens dark scanner beds, table edges, or book-edge
/// shadows (`bg < 135`) before they reach Segnet, stopping cleanly as soon as genuine bright paper
/// is reached.
fn whiten_dark_page_borders(img: &mut GrayImage, bg: &GrayImage) {
    let (w, h) = img.dimensions();
    if w < 64 || h < 64 {
        return;
    }
    let max_x_border = (w / 10).max(8);
    let max_y_border = (h / 10).max(8);
    let paper_thresh: u8 = 140;
    let confirm_run: u32 = 10;

    // Left & right edges per row
    for y in 0..h {
        // Left inward
        let mut bright_run = 0u32;
        let mut end_x = 0u32;
        for x in 0..max_x_border {
            if bg.get_pixel(x, y)[0] >= paper_thresh {
                bright_run += 1;
                if bright_run >= confirm_run {
                    break;
                }
            } else {
                bright_run = 0;
                end_x = x + 1;
            }
        }
        if end_x > 0 {
            let pad = (end_x + 4).min(max_x_border);
            for x in 0..pad {
                img.put_pixel(x, y, Luma([255]));
            }
        }

        // Right inward
        let mut bright_run = 0u32;
        let mut start_x = w;
        for step in 0..max_x_border {
            let x = w - 1 - step;
            if bg.get_pixel(x, y)[0] >= paper_thresh {
                bright_run += 1;
                if bright_run >= confirm_run {
                    break;
                }
            } else {
                bright_run = 0;
                start_x = x;
            }
        }
        if start_x < w {
            let pad_start = start_x.saturating_sub(4).max(w - max_x_border);
            for x in pad_start..w {
                img.put_pixel(x, y, Luma([255]));
            }
        }
    }

    // Top & bottom edges per column
    for x in 0..w {
        let mut bright_run = 0u32;
        let mut end_y = 0u32;
        for y in 0..max_y_border {
            if bg.get_pixel(x, y)[0] >= paper_thresh {
                bright_run += 1;
                if bright_run >= confirm_run {
                    break;
                }
            } else {
                bright_run = 0;
                end_y = y + 1;
            }
        }
        if end_y > 0 {
            let pad = (end_y + 4).min(max_y_border);
            for y in 0..pad {
                img.put_pixel(x, y, Luma([255]));
            }
        }

        let mut bright_run = 0u32;
        let mut start_y = h;
        for step in 0..max_y_border {
            let y = h - 1 - step;
            if bg.get_pixel(x, y)[0] >= paper_thresh {
                bright_run += 1;
                if bright_run >= confirm_run {
                    break;
                }
            } else {
                bright_run = 0;
                start_y = y;
            }
        }
        if start_y < h {
            let pad_start = start_y.saturating_sub(4).max(h - max_y_border);
            for y in pad_start..h {
                img.put_pixel(x, y, Luma([255]));
            }
        }
    }
}

/// Fast separable O(W*H) local-maximum filter (morphological dilation) to erase dark ink
/// and isolate the underlying paper brightness surface.
fn max_filter_gray(src: &GrayImage, radius: i32) -> GrayImage {
    let (w, h) = src.dimensions();
    let wi = w as usize;
    let hi = h as usize;
    if wi == 0 || hi == 0 {
        return src.clone();
    }
    let r = radius.max(0) as usize;

    // Horizontal pass using a monotonic deque (O(W) per row)
    let mut horiz = vec![0u8; wi * hi];
    let mut deque: Vec<(usize, u8)> = Vec::with_capacity(wi);

    for y in 0..hi {
        deque.clear();
        let mut head = 0usize;
        let row_off = y * wi;
        // Pre-fill [0..min(r, wi-1)]
        let init_end = r.min(wi.saturating_sub(1));
        for x in 0..=init_end {
            let v = src.get_pixel(x as u32, y as u32)[0];
            while deque.len() > head && deque.last().unwrap().1 <= v {
                deque.pop();
            }
            deque.push((x, v));
        }
        for x in 0..wi {
            let add_x = x + r;
            if add_x < wi && add_x > init_end {
                let v = src.get_pixel(add_x as u32, y as u32)[0];
                while deque.len() > head && deque.last().unwrap().1 <= v {
                    deque.pop();
                }
                deque.push((add_x, v));
            }
            if x > r {
                let expire = x - r - 1;
                while head < deque.len() && deque[head].0 <= expire {
                    head += 1;
                }
            }
            horiz[row_off + x] = deque[head].1;
        }
    }

    // Vertical pass using a monotonic deque (O(H) per column)
    let mut dst = GrayImage::new(w, h);
    let mut vdeque: Vec<(usize, u8)> = Vec::with_capacity(hi);

    for x in 0..wi {
        vdeque.clear();
        let mut head = 0usize;
        let init_end = r.min(hi.saturating_sub(1));
        for y in 0..=init_end {
            let v = horiz[y * wi + x];
            while vdeque.len() > head && vdeque.last().unwrap().1 <= v {
                vdeque.pop();
            }
            vdeque.push((y, v));
        }
        for y in 0..hi {
            let add_y = y + r;
            if add_y < hi && add_y > init_end {
                let v = horiz[add_y * wi + x];
                while vdeque.len() > head && vdeque.last().unwrap().1 <= v {
                    vdeque.pop();
                }
                vdeque.push((add_y, v));
            }
            if y > r {
                let expire = y - r - 1;
                while head < vdeque.len() && vdeque[head].0 <= expire {
                    head += 1;
                }
            }
            dst.put_pixel(x as u32, y as u32, Luma([vdeque[head].1]));
        }
    }
    dst
}

pub fn preprocess_sheet_bytes(
    raw_bytes: &[u8],
    out_png_path: &Path,
) -> Result<PreprocessTelemetry, String> {
    let (final_gray, tele) = preprocess_sheet_to_gray(raw_bytes)?;
    DynamicImage::ImageLuma8(final_gray)
        .to_rgb8()
        .save(out_png_path)
        .map_err(|e| format!("Vorverarbeitetes Bild konnte nicht gespeichert werden: {e}"))?;
    Ok(tele)
}

fn box_blur_gray(src: &GrayImage, radius: i32) -> GrayImage {
    let (w, h) = src.dimensions();
    let wi = w as usize;
    let hi = h as usize;
    let mut integral = vec![0u64; (wi + 1) * (hi + 1)];

    for y in 0..hi {
        let mut row_sum = 0u64;
        for x in 0..wi {
            row_sum += src.get_pixel(x as u32, y as u32)[0] as u64;
            let idx = (y + 1) * (wi + 1) + (x + 1);
            integral[idx] = integral[y * (wi + 1) + (x + 1)] + row_sum;
        }
    }

    let mut dst = GrayImage::new(w, h);
    let r = radius as isize;
    for y in 0..hi as isize {
        let y0 = (y - r).max(0) as usize;
        let y1 = (y + r + 1).min(hi as isize) as usize;
        for x in 0..wi as isize {
            let x0 = (x - r).max(0) as usize;
            let x1 = (x + r + 1).min(wi as isize) as usize;
            let area = ((x1 - x0) * (y1 - y0)) as u64;
            let sum = integral[y1 * (wi + 1) + x1]
                + integral[y0 * (wi + 1) + x0]
                - integral[y0 * (wi + 1) + x1]
                - integral[y1 * (wi + 1) + x0];
            dst.put_pixel(x as u32, y as u32, Luma([(sum / area.max(1)) as u8]));
        }
    }
    dst
}
