use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

const BASE_URL: &str = "https://github.com/liebharc/homr/releases/download/onnx_checkpoints/";
pub const HW_V6_BASE_URL: &str = "https://github.com/h4mp3lm4n/musiscan/releases/download/hw-v6/";
pub const HW_V6_SUBDIR: &str = "handwriting_v6";
pub const HW_V7_BASE_URL: &str = "https://github.com/h4mp3lm4n/musiscan/releases/download/hw-v7/";
pub const HW_V7_SUBDIR: &str = "handwriting_v7";

pub const SEGNET_STEM: &str = "segnet_308-3296ccd40960f90ca6ab9c035cca945675d30a0f";
pub const ENCODER_STEM: &str = "encoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31";
pub const DECODER_STEM: &str = "decoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31";

pub const HW_V6_ENCODER_STEM: &str = "encoder_handwriting_v6";
pub const HW_V6_DECODER_STEM: &str = "decoder_handwriting_v6";
pub const HW_V7_SEGNET_STEM: &str = "segnet_handwriting_v2";
pub const HW_V7_ENCODER_STEM: &str = "encoder_handwriting_v7";
pub const HW_V7_DECODER_STEM: &str = "decoder_handwriting_v7";
pub const CHORD_OCR_SUBDIR: &str = "chord_ocr";
pub const CHORD_OCR_STEM: &str = "chord_ocr_v1";
const HW_ENCODER_ALT: &str = "encoder_handwriting.onnx";
const HW_DECODER_ALT: &str = "decoder_handwriting.onnx";

#[derive(Debug, Clone)]
pub struct HomrModelPaths {
    pub segnet: PathBuf,
    pub encoder: PathBuf,
    pub decoder: PathBuf,
}

impl HomrModelPaths {
    pub fn all_exist(&self) -> bool {
        is_valid_onnx(&self.segnet) && is_valid_onnx(&self.encoder) && is_valid_onnx(&self.decoder)
    }
}

fn is_valid_onnx(path: &Path) -> bool {
    fs::metadata(path).map(|m| m.len() > 1_000_000).unwrap_or(false)
}

pub fn expected_model_paths(cache_dir: &Path) -> HomrModelPaths {
    let dir = cache_dir.join("homr_models");
    HomrModelPaths {
        segnet: dir.join(format!("{SEGNET_STEM}.onnx")),
        encoder: dir.join(format!("{ENCODER_STEM}.onnx")),
        decoder: dir.join(format!("{DECODER_STEM}.onnx")),
    }
}

fn resolve_hw_file(hw_dir: &Path, primary_stem: &str, alt_filename: &str) -> PathBuf {
    let primary = hw_dir.join(format!("{primary_stem}.onnx"));
    if is_valid_onnx(&primary) {
        return primary;
    }
    let alt = hw_dir.join(alt_filename);
    if is_valid_onnx(&alt) {
        return alt;
    }
    primary
}

/// Model paths for the dedicated `v6` real-handwriting model (FP32 ONNX).
/// Reuses standard `segnet` for staffline segmentation and stores `v6` encoder/decoder
/// separately under `homr_models/handwriting_v6/` (never overwrites printed `homr`).
pub fn expected_handwriting_v6_paths(cache_dir: &Path) -> HomrModelPaths {
    let std_dir = cache_dir.join("homr_models");
    let hw_dir = std_dir.join(HW_V6_SUBDIR);
    HomrModelPaths {
        segnet: std_dir.join(format!("{SEGNET_STEM}.onnx")),
        encoder: resolve_hw_file(&hw_dir, HW_V6_ENCODER_STEM, HW_ENCODER_ALT),
        decoder: resolve_hw_file(&hw_dir, HW_V6_DECODER_STEM, HW_DECODER_ALT),
    }
}

/// Model paths for the dedicated `v7` real-handwriting stack (FP32 ONNX):
/// `SegNet-HW v2` + `encoder_handwriting_v7` + `decoder_handwriting_v7` stored under
/// `homr_models/handwriting_v7/` (never overwrites printed `homr`).
/// Falls back to standard `segnet_308` if `segnet_handwriting_v2.onnx` is not yet cached.
pub fn expected_handwriting_v7_paths(cache_dir: &Path) -> HomrModelPaths {
    let std_dir = cache_dir.join("homr_models");
    let hw_dir = std_dir.join(HW_V7_SUBDIR);
    let hw_segnet = hw_dir.join(format!("{HW_V7_SEGNET_STEM}.onnx"));
    let std_segnet = std_dir.join(format!("{SEGNET_STEM}.onnx"));
    HomrModelPaths {
        segnet: if is_valid_onnx(&hw_segnet) { hw_segnet } else { std_segnet },
        encoder: resolve_hw_file(&hw_dir, HW_V7_ENCODER_STEM, HW_ENCODER_ALT),
        decoder: resolve_hw_file(&hw_dir, HW_V7_DECODER_STEM, HW_DECODER_ALT),
    }
}

pub fn has_handwriting_v6_weights(cache_dir: &Path) -> bool {
    let hw = expected_handwriting_v6_paths(cache_dir);
    is_valid_onnx(&hw.encoder) && is_valid_onnx(&hw.decoder)
}

pub fn has_handwriting_v7_weights(cache_dir: &Path) -> bool {
    let hw = expected_handwriting_v7_paths(cache_dir);
    is_valid_onnx(&hw.encoder) && is_valid_onnx(&hw.decoder)
}

pub fn has_segnet_hw_v2_weight(cache_dir: &Path) -> bool {
    let hw_seg = cache_dir
        .join("homr_models")
        .join(HW_V7_SUBDIR)
        .join(format!("{HW_V7_SEGNET_STEM}.onnx"));
    is_valid_onnx(&hw_seg)
}

#[derive(Debug, Clone)]
pub struct ChordOcrPaths {
    pub model: PathBuf,
    pub vocab: PathBuf,
}

/// Optional paths for `chord_ocr_v1.onnx` (+ vocab json) under `homr_models/chord_ocr/`.
pub fn expected_chord_ocr_paths(cache_dir: &Path) -> ChordOcrPaths {
    let dir = cache_dir.join("homr_models").join(CHORD_OCR_SUBDIR);
    ChordOcrPaths {
        model: dir.join(format!("{CHORD_OCR_STEM}.onnx")),
        vocab: dir.join("chord_ocr_vocab.json"),
    }
}

pub fn has_chord_ocr_model(cache_dir: &Path) -> bool {
    let p = expected_chord_ocr_paths(cache_dir);
    is_valid_onnx(&p.model)
}

fn download_and_extract_onnx<F>(
    base_url: &str,
    stem: &str,
    target_onnx: &Path,
    label: &str,
    idx: usize,
    total_specs: usize,
    done_count: usize,
    total_missing: usize,
    on_progress: &mut F,
) -> Result<(), String>
where
    F: FnMut(u8, String),
{
    let parent = target_onnx
        .parent()
        .ok_or_else(|| "Ungültiger Modell-Pfad.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Modell-Ordner konnte nicht erstellt werden: {e}"))?;

    let zip_url = format!("{base_url}{stem}.zip");
    let zip_tmp = parent.join(format!("{stem}.zip.part"));

    on_progress(
        5 + ((done_count * 25) / total_missing.max(1)) as u8,
        format!("Erkennungspaket wird geladen ({idx}/{total_specs}: {label})…"),
    );

    let resp = ureq::get(&zip_url).call().map_err(|e| {
        format!(
            "Download fehlgeschlagen ({label}). Für den ersten Scan wird einmalig eine Internetverbindung benötigt: {e}"
        )
    })?;

    let content_len: u64 = resp
        .header("Content-Length")
        .and_then(|s| s.parse().ok())
        .unwrap_or(50_000_000);

    let mut reader = resp.into_reader();
    let mut out_file = File::create(&zip_tmp)
        .map_err(|e| format!("Temporäre Datei konnte nicht geschrieben werden: {e}"))?;

    let mut buf = vec![0u8; 64 * 1024];
    let mut downloaded: u64 = 0;
    let mut last_reported_pct: u64 = 0;

    loop {
        let n = match reader.read(&mut buf) {
            Ok(n) => n,
            Err(e) => {
                let _ = fs::remove_file(&zip_tmp);
                return Err(format!("Download unterbrochen ({label}): {e}"));
            }
        };
        if n == 0 {
            break;
        }
        if let Err(e) = out_file.write_all(&buf[..n]) {
            let _ = fs::remove_file(&zip_tmp);
            return Err(format!("Schreibfehler beim Speichern ({label}): {e}"));
        }
        downloaded += n as u64;

        let file_pct = ((downloaded * 100) / content_len.max(1)).min(100);
        if file_pct >= last_reported_pct + 5 {
            last_reported_pct = file_pct;
            let overall = 5 + ((done_count * 100 + file_pct as usize) * 25)
                / (total_missing.max(1) * 100);
            on_progress(
                overall.min(30) as u8,
                format!(
                    "Erkennungspaket wird einmalig geladen ({idx}/{total_specs}: {label} – {file_pct} %)…"
                ),
            );
        }
    }
    drop(out_file);

    on_progress(
        (5 + ((done_count + 1) * 25) / total_missing.max(1)).min(30) as u8,
        format!("Erkennungspaket wird entpackt ({idx}/{total_specs}: {label})…"),
    );

    let extract_res = extract_onnx_from_zip(&zip_tmp, target_onnx);
    let _ = fs::remove_file(&zip_tmp);
    extract_res?;

    if !is_valid_onnx(target_onnx) {
        return Err(format!("Entpacktes Modell ({label}) ist unvollständig."));
    }
    Ok(())
}

/// Ensures all 3 standard `homr` ONNX models (for printed scores) are downloaded and cached locally.
/// After the first download, everything runs 100% offline.
pub fn ensure_models_downloaded<F>(
    cache_dir: &Path,
    mut on_progress: F,
) -> Result<HomrModelPaths, String>
where
    F: FnMut(u8, String),
{
    let paths = expected_model_paths(cache_dir);
    if paths.all_exist() {
        return Ok(paths);
    }

    let specs = [
        (SEGNET_STEM, &paths.segnet, "Notenlinien-Erkennung", 1usize),
        (ENCODER_STEM, &paths.encoder, "Symbol-Analyse", 2usize),
        (DECODER_STEM, &paths.decoder, "Notensatz-Übersetzer", 3usize),
    ];

    let total_missing = specs.iter().filter(|(_, p, _, _)| !is_valid_onnx(p)).count();
    let mut done_count = 0usize;

    for (stem, target_onnx, label, idx) in specs {
        if is_valid_onnx(target_onnx) {
            continue;
        }
        download_and_extract_onnx(
            BASE_URL,
            stem,
            target_onnx,
            label,
            idx,
            3,
            done_count,
            total_missing,
            &mut on_progress,
        )?;
        done_count += 1;
    }

    Ok(paths)
}

/// Mode-aware model loader:
/// - `handwriting == false`: standard official `homr` models (for printed scores).
/// - `handwriting == true`: dedicated `hw-v7` stack (`segnet_handwriting_v2` +
///   `encoder_handwriting_v7` + `decoder_handwriting_v7`) under `homr_models/handwriting_v7/`.
///   If `hw-v7` is not yet cached and download fails (e.g. offline or Release `hw-v7` not yet
///   published), falls back cleanly to cached `v6`, then standard `homr`, returning `using_hw_v7`.
pub fn ensure_models_downloaded_for_mode<F>(
    cache_dir: &Path,
    handwriting: bool,
    mut on_progress: F,
) -> Result<(HomrModelPaths, bool), String>
where
    F: FnMut(u8, String),
{
    if !handwriting {
        let paths = ensure_models_downloaded(cache_dir, on_progress)?;
        return Ok((paths, false));
    }

    let v7_dir = cache_dir.join("homr_models").join(HW_V7_SUBDIR);
    let v7_target = HomrModelPaths {
        segnet: v7_dir.join(format!("{HW_V7_SEGNET_STEM}.onnx")),
        encoder: resolve_hw_file(&v7_dir, HW_V7_ENCODER_STEM, HW_ENCODER_ALT),
        decoder: resolve_hw_file(&v7_dir, HW_V7_DECODER_STEM, HW_DECODER_ALT),
    };

    if v7_target.all_exist() {
        return Ok((v7_target, true));
    }

    let v7_specs = [
        (HW_V7_BASE_URL, HW_V7_SEGNET_STEM, &v7_target.segnet, "Handschrift SegNet-HW v2", 1usize),
        (HW_V7_BASE_URL, HW_V7_ENCODER_STEM, &v7_target.encoder, "Handschrift v7 Encoder", 2usize),
        (HW_V7_BASE_URL, HW_V7_DECODER_STEM, &v7_target.decoder, "Handschrift v7 Decoder", 3usize),
    ];
    let missing_v7 = v7_specs.iter().filter(|(_, _, p, _, _)| !is_valid_onnx(p)).count();
    let mut done_v7 = 0usize;
    let mut v7_ok = true;

    for (base_url, stem, target_onnx, label, idx) in v7_specs {
        if is_valid_onnx(target_onnx) {
            continue;
        }
        if let Err(err) = download_and_extract_onnx(
            base_url,
            stem,
            target_onnx,
            label,
            idx,
            3,
            done_v7,
            missing_v7,
            &mut on_progress,
        ) {
            on_progress(
                28,
                format!("Handschrift-Paket v7 noch nicht erreichbar – prüfe Fallback ({err})"),
            );
            v7_ok = false;
            break;
        }
        done_v7 += 1;
    }

    if v7_ok && v7_target.all_exist() {
        return Ok((v7_target, true));
    }

    // If v7 encoder+decoder are present, reuse standard segnet_308 cleanly
    if is_valid_onnx(&v7_target.encoder) && is_valid_onnx(&v7_target.decoder) {
        let std_p = expected_model_paths(cache_dir);
        if !is_valid_onnx(&std_p.segnet) {
            let _ = download_and_extract_onnx(
                BASE_URL,
                SEGNET_STEM,
                &std_p.segnet,
                "Notenlinien-Erkennung",
                1,
                3,
                0,
                1,
                &mut on_progress,
            );
        }
        if is_valid_onnx(&std_p.segnet) {
            return Ok((
                HomrModelPaths {
                    segnet: std_p.segnet,
                    encoder: v7_target.encoder,
                    decoder: v7_target.decoder,
                },
                true,
            ));
        }
    }

    // Fallback to cached v6 if available
    let v6_paths = expected_handwriting_v6_paths(cache_dir);
    if has_handwriting_v6_weights(cache_dir) && is_valid_onnx(&v6_paths.segnet) {
        return Ok((v6_paths, false));
    }

    let std_paths = ensure_models_downloaded(cache_dir, on_progress)?;
    Ok((std_paths, false))
}

fn extract_onnx_from_zip(zip_path: &Path, target_onnx: &Path) -> Result<(), String> {
    let file = File::open(zip_path)
        .map_err(|e| format!("ZIP konnte nicht geöffnet werden: {e}"))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| format!("ZIP-Archiv beschädigt: {e}"))?;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("ZIP-Eintrag Fehler: {e}"))?;
        let name = entry.name().to_string();
        if name.ends_with(".onnx") {
            let tmp_out = target_onnx.with_extension("onnx.part");
            let mut out = File::create(&tmp_out)
                .map_err(|e| format!("ONNX-Datei konnte nicht angelegt werden: {e}"))?;
            std::io::copy(&mut entry, &mut out)
                .map_err(|e| format!("Entpacken fehlgeschlagen: {e}"))?;
            drop(out);
            fs::rename(&tmp_out, target_onnx)
                .map_err(|e| format!("Modell-Datei konnte nicht verschoben werden: {e}"))?;
            return Ok(());
        }
    }

    Err("ZIP-Archiv enthielt keine .onnx-Datei.".to_string())
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct NativeModelStatus {
    pub standard_installed: bool,
    pub standard_size_mb: f32,
    pub handwriting_v7_installed: bool,
    pub handwriting_v7_size_mb: f32,
    pub segnet_hw_v2_installed: bool,
    pub models_dir: String,
    pub hw_v7_release_url: String,
}

fn file_size_bytes(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

pub fn inspect_model_status(cache_dir: &Path) -> NativeModelStatus {
    let std_paths = expected_model_paths(cache_dir);
    let v7_dir = cache_dir.join("homr_models").join(HW_V7_SUBDIR);
    let v7_seg = v7_dir.join(format!("{HW_V7_SEGNET_STEM}.onnx"));
    let v7_enc = resolve_hw_file(&v7_dir, HW_V7_ENCODER_STEM, HW_ENCODER_ALT);
    let v7_dec = resolve_hw_file(&v7_dir, HW_V7_DECODER_STEM, HW_DECODER_ALT);

    let std_bytes = file_size_bytes(&std_paths.segnet)
        + file_size_bytes(&std_paths.encoder)
        + file_size_bytes(&std_paths.decoder);
    let v7_bytes = file_size_bytes(&v7_seg) + file_size_bytes(&v7_enc) + file_size_bytes(&v7_dec);

    NativeModelStatus {
        standard_installed: std_paths.all_exist(),
        standard_size_mb: ((std_bytes as f64) / (1024.0 * 1024.0) * 10.0).round() as f32 / 10.0,
        handwriting_v7_installed: is_valid_onnx(&v7_enc) && is_valid_onnx(&v7_dec),
        handwriting_v7_size_mb: ((v7_bytes as f64) / (1024.0 * 1024.0) * 10.0).round() as f32 / 10.0,
        segnet_hw_v2_installed: is_valid_onnx(&v7_seg),
        models_dir: cache_dir.join("homr_models").to_string_lossy().to_string(),
        hw_v7_release_url: HW_V7_BASE_URL.to_string(),
    }
}

/// Explicitly downloads the `hw-v7` handwriting package (`segnet_handwriting_v2` +
/// `encoder_handwriting_v7` + `decoder_handwriting_v7`) and returns the exact HTTP/IO error.
pub fn download_handwriting_v7_strict<F>(cache_dir: &Path, mut on_progress: F) -> Result<(), String>
where
    F: FnMut(u8, String),
{
    let v7_dir = cache_dir.join("homr_models").join(HW_V7_SUBDIR);
    let v7_seg = v7_dir.join(format!("{HW_V7_SEGNET_STEM}.onnx"));
    let v7_enc = resolve_hw_file(&v7_dir, HW_V7_ENCODER_STEM, HW_ENCODER_ALT);
    let v7_dec = resolve_hw_file(&v7_dir, HW_V7_DECODER_STEM, HW_DECODER_ALT);
    let specs = [
        (HW_V7_BASE_URL, HW_V7_SEGNET_STEM, &v7_seg, "Handschrift SegNet-HW v2", 1usize),
        (HW_V7_BASE_URL, HW_V7_ENCODER_STEM, &v7_enc, "Handschrift v7 Encoder", 2usize),
        (HW_V7_BASE_URL, HW_V7_DECODER_STEM, &v7_dec, "Handschrift v7 Decoder", 3usize),
    ];
    let total_missing = specs.iter().filter(|(_, _, p, _, _)| !is_valid_onnx(p)).count();
    if total_missing == 0 {
        on_progress(100, "Handschrift-Paket v7 ist bereits vollständig installiert.".into());
        return Ok(());
    }

    let mut done_count = 0usize;
    for (base_url, stem, target_onnx, label, idx) in specs {
        if is_valid_onnx(target_onnx) {
            continue;
        }
        download_and_extract_onnx(
            base_url,
            stem,
            target_onnx,
            label,
            idx,
            3,
            done_count,
            total_missing,
            &mut on_progress,
        )?;
        done_count += 1;
    }

    on_progress(100, "Handschrift-Paket v7 erfolgreich installiert!".into());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_dummy_onnx(path: &Path) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let mut f = File::create(path).unwrap();
        f.write_all(&vec![0u8; 1_000_005]).unwrap();
    }

    #[test]
    fn handwriting_v6_paths_reuse_segnet_and_stay_separate_from_standard_homr() {
        let tmp = tempfile::tempdir().unwrap();
        let std_p = expected_model_paths(tmp.path());
        let hw_p = expected_handwriting_v6_paths(tmp.path());

        assert_eq!(std_p.segnet, hw_p.segnet);
        assert_ne!(std_p.encoder, hw_p.encoder);
        assert_ne!(std_p.decoder, hw_p.decoder);
        assert!(hw_p.encoder.to_string_lossy().contains(HW_V6_SUBDIR));
        assert!(hw_p.decoder.to_string_lossy().contains(HW_V6_SUBDIR));
    }

    #[test]
    fn handwriting_v7_uses_segnet_hw_v2_when_present_and_stays_separate_from_standard() {
        let tmp = tempfile::tempdir().unwrap();
        let std_p = expected_model_paths(tmp.path());
        let v7_dir = tmp.path().join("homr_models").join(HW_V7_SUBDIR);

        // Falls back to std segnet before segnet_handwriting_v2 is downloaded
        let v7_before = expected_handwriting_v7_paths(tmp.path());
        assert_eq!(v7_before.segnet, std_p.segnet);
        assert!(v7_before.encoder.to_string_lossy().contains(HW_V7_SUBDIR));
        assert!(v7_before.decoder.to_string_lossy().contains(HW_V7_SUBDIR));

        let v7_seg = v7_dir.join(format!("{HW_V7_SEGNET_STEM}.onnx"));
        write_dummy_onnx(&v7_seg);
        let v7_after = expected_handwriting_v7_paths(tmp.path());
        assert_eq!(v7_after.segnet, v7_seg);
        assert!(has_segnet_hw_v2_weight(tmp.path()));
    }

    #[test]
    fn handwriting_v6_accepts_sideloaded_alt_filenames_only_when_both_valid() {
        let tmp = tempfile::tempdir().unwrap();
        let hw_dir = tmp.path().join("homr_models").join(HW_V6_SUBDIR);

        assert!(!has_handwriting_v6_weights(tmp.path()));

        let enc_alt = hw_dir.join(HW_ENCODER_ALT);
        write_dummy_onnx(&enc_alt);
        assert!(!has_handwriting_v6_weights(tmp.path()));

        let dec_alt = hw_dir.join(HW_DECODER_ALT);
        write_dummy_onnx(&dec_alt);
        assert!(has_handwriting_v6_weights(tmp.path()));

        let resolved = expected_handwriting_v6_paths(tmp.path());
        assert_eq!(resolved.encoder, enc_alt);
        assert_eq!(resolved.decoder, dec_alt);
    }
}
