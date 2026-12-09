use image::{DynamicImage, GenericImageView, GrayImage, Luma};
use std::path::Path;

pub struct PreprocessTelemetry {
    pub width: u32,
    pub height: u32,
    pub shadow_normalized: bool,
}

/// Pure-Rust cross-platform sheet music preprocessing (runs natively on Windows, Android & iOS):
/// - Caps oversized camera photos cleanly to <= 2400px while preserving crisp staff lines
/// - Detects uneven smartphone lighting / shadows via fast integral-image box blur
/// - Divides out uneven background illumination so black notes pop cleanly against white paper
pub fn preprocess_sheet_to_gray(
    raw_bytes: &[u8],
) -> Result<(GrayImage, PreprocessTelemetry), String> {
    let mut img = image::load_from_memory(raw_bytes)
        .map_err(|e| format!("Bild konnte nicht dekodiert werden: {e}"))?;

    // Only cap truly oversized smartphone photos (> 2800px wide or > 4000px tall)
    // so standard 300 DPI portrait A4 scans (2481x3508) are NOT downscaled below 1920px wide!
    let (w, h) = img.dimensions();
    if w > 2800 || h > 4000 {
        img = img.resize(2800, 4000, image::imageops::FilterType::Lanczos3);
    }

    let gray = img.to_luma8();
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
    let uneven = (max_bg.saturating_sub(min_bg)) > 28 || max_bg < 225;

    let final_gray: GrayImage = if uneven {
        let mut out = GrayImage::new(gw, gh);
        for y in 0..gh {
            for x in 0..gw {
                let fg = gray.get_pixel(x, y)[0] as f32;
                let b = (bg.get_pixel(x, y)[0] as f32).max(16.0);
                // Divide out uneven lighting gently without clipping thin barlines or dots
                let norm = ((fg / b) * 255.0).clamp(0.0, 255.0);
                let stretched = ((norm - 8.0) * (255.0 / 242.0)).clamp(0.0, 255.0) as u8;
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
            shadow_normalized: uneven,
        },
    ))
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
