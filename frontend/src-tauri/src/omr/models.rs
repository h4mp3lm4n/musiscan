use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

const BASE_URL: &str = "https://github.com/liebharc/homr/releases/download/onnx_checkpoints/";

pub const SEGNET_STEM: &str = "segnet_308-3296ccd40960f90ca6ab9c035cca945675d30a0f";
pub const ENCODER_STEM: &str = "encoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31";
pub const DECODER_STEM: &str = "decoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31";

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

/// Ensures all 3 homr ONNX models are downloaded and cached locally.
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

    let dir = cache_dir.join("homr_models");
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Modell-Ordner konnte nicht erstellt werden: {e}"))?;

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
        let zip_url = format!("{BASE_URL}{stem}.zip");
        let zip_tmp = dir.join(format!("{stem}.zip.part"));

        on_progress(
            5 + ((done_count * 25) / total_missing.max(1)) as u8,
            format!(
                "Erkennungspaket wird einmalig geladen ({idx}/3: {label})… Danach 100 % offline nutzbar."
            ),
        );

        let resp = ureq::get(&zip_url)
            .call()
            .map_err(|e| {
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
            let n = reader
                .read(&mut buf)
                .map_err(|e| format!("Download unterbrochen ({label}): {e}"))?;
            if n == 0 {
                break;
            }
            out_file
                .write_all(&buf[..n])
                .map_err(|e| format!("Schreibfehler beim Speichern ({label}): {e}"))?;
            downloaded += n as u64;

            let file_pct = ((downloaded * 100) / content_len.max(1)).min(100);
            if file_pct >= last_reported_pct + 5 {
                last_reported_pct = file_pct;
                let overall = 5 + ((done_count * 100 + file_pct as usize) * 25)
                    / (total_missing.max(1) * 100);
                on_progress(
                    overall.min(30) as u8,
                    format!(
                        "Erkennungspaket wird einmalig geladen ({idx}/3: {label} – {file_pct} %)…"
                    ),
                );
            }
        }
        drop(out_file);

        on_progress(
            (5 + ((done_count + 1) * 25) / total_missing.max(1)).min(30) as u8,
            format!("Erkennungspaket wird entpackt ({idx}/3: {label})…"),
        );

        extract_onnx_from_zip(&zip_tmp, target_onnx)?;
        let _ = fs::remove_file(&zip_tmp);

        if !is_valid_onnx(target_onnx) {
            return Err(format!("Entpacktes Modell ({label}) ist unvollständig."));
        }
        done_count += 1;
    }

    Ok(paths)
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
