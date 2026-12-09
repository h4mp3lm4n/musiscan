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

    let (w, h) = img.dimensions();
    let max_dim = 2400u32;
    if w > max_dim || h > max_dim {
        img = img.resize(max_dim, max_dim, image::imageops::FilterType::Lanczos3);
    }

    let gray = img.to_luma8();
    let (gw, gh) = gray.dimensions();

    // Fast integral-image background illumination estimate (O(W*H), ~15ms in Rust!)
    let radius = ((gw.min(gh) / 28) as i32).max(18).min(64);
    let bg = box_blur_gray(&gray, radius);

    // Measure background unevenness
    let mut min_bg = 255u8;
    let mut max_bg = 0u8;
    for p in bg.pixels() {
        let v = p[0];
        if v < min_bg {
            min_bg = v;
        }
        if v > max_bg {
            max_bg = v;
        }
    }
    let uneven = (max_bg.saturating_sub(min_bg)) > 26 || max_bg < 230;

    let final_gray: GrayImage = if uneven {
        let mut out = GrayImage::new(gw, gh);
        for y in 0..gh {
            for x in 0..gw {
                let fg = gray.get_pixel(x, y)[0] as f32;
                let b = (bg.get_pixel(x, y)[0] as f32).max(1.0);
                let norm = ((fg / b) * 255.0).clamp(0.0, 255.0);
                // Gentle contrast stretch keeping anti-aliased staff lines intact
                let stretched = ((norm - 18.0) * (255.0 / 225.0)).clamp(0.0, 255.0) as u8;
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
