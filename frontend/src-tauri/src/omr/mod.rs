pub mod models;
pub mod musicxml;
pub mod preprocess;
pub mod segnet;
pub mod transformer;
pub mod vocab;

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter, Manager};

use self::vocab::EncodedSymbol;

static ORT_INIT: OnceLock<Result<(), String>> = OnceLock::new();

#[derive(Debug, Clone, Serialize)]
pub struct NativeEngineInfo {
    pub id: String,
    pub name: String,
    pub short_label: String,
    pub description: String,
    pub available: bool,
    pub recommended_for: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct NativeCapabilities {
    pub platform: String,
    pub recommended_engine: String,
    pub engines: Vec<NativeEngineInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OmrProgressPayload {
    pub percent: u8,
    pub step: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeRecognizeResult {
    pub musicxml: String,
    pub engine_used: String,
    pub shadow_normalized: bool,
}

fn ensure_ort_initialized() -> Result<(), String> {
    let res = ORT_INIT.get_or_init(|| {
        #[cfg(target_os = "android")]
        {
            ort::init_from("libonnxruntime.so")
                .with_name("musiscan")
                .commit()
                .map(|_| ())
                .map_err(|e| format!("ONNX Runtime (Android) konnte nicht geladen werden: {e}"))
        }
        #[cfg(not(target_os = "android"))]
        {
            ort::init()
                .with_name("musiscan")
                .commit()
                .map(|_| ())
                .map_err(|e| format!("ONNX Runtime konnte nicht initialisiert werden: {e}"))
        }
    });
    res.clone()
}

fn find_audiveris_exe() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let candidates = [
            PathBuf::from(r"C:\Program Files\Audiveris\Audiveris.exe"),
            PathBuf::from(r"C:\Program Files (x86)\Audiveris\Audiveris.exe"),
        ];
        for c in candidates {
            if c.exists() {
                return Some(c);
            }
        }
    }
    None
}

pub fn detect_capabilities() -> NativeCapabilities {
    let has_audiveris = find_audiveris_exe().is_some();

    let mut engines = vec![NativeEngineInfo {
        id: "hybrid".into(),
        name: "MusiScan Nativ (Rust + ONNX)".into(),
        short_label: "Nativ (ONNX)".into(),
        description: "Vollständig native Notenerkennung in Rust + ONNX Runtime (Segnet + TrOMR) mit automatischer Schatten- und Schiefstandkorrektur – 100 % offline nach einmaligem Modell-Download.".into(),
        available: true,
        recommended_for: "Gedruckte Noten, PDFs, Kamera-Fotos & saubere Handschrift".into(),
    }];

    if has_audiveris {
        engines.push(NativeEngineInfo {
            id: "audiveris".into(),
            name: "Audiveris Präzision (Desktop)".into(),
            short_label: "Audiveris".into(),
            description: "Klassische Hochpräzisions-OMR für komplexe mehrstimmige Druck-Partituren & Chornoten.".into(),
            available: true,
            recommended_for: "Mehrstimmige Druck-Partituren & Chornoten".into(),
        });
    }

    NativeCapabilities {
        platform: std::env::consts::OS.to_string(),
        recommended_engine: "hybrid".into(),
        engines,
    }
}

fn emit_progress(app: &AppHandle, percent: u8, step: &str) {
    let _ = app.emit(
        "omr-progress",
        OmrProgressPayload {
            percent,
            step: step.to_string(),
        },
    );
}

pub fn recognize_image_native(
    app: &AppHandle,
    image_base64: &str,
    engine: &str,
) -> Result<NativeRecognizeResult, String> {
    emit_progress(app, 3, "Bild wird geladen…");

    let clean_b64 = match image_base64.find(',') {
        Some(idx) => &image_base64[idx + 1..],
        None => image_base64,
    };
    let raw_bytes = B64
        .decode(clean_b64.trim())
        .map_err(|e| format!("Ungültige Bilddaten: {e}"))?;

    // Optional Desktop Audiveris path (Windows only)
    if engine == "audiveris" {
        return run_audiveris_cli(app, &raw_bytes);
    }

    // Native Pure-Rust + ONNX Runtime (homr) Pipeline (Windows, Android, iOS)
    ensure_ort_initialized()?;

    let data_dir = app
        .path()
        .app_data_dir()
        .or_else(|_| app.path().app_cache_dir())
        .map_err(|e| format!("App-Speicherordner nicht verfügbar: {e}"))?;

    let model_paths = models::ensure_models_downloaded(&data_dir, |pct, msg| {
        emit_progress(app, pct, &msg);
    })?;

    let (musicxml, shadow_normalized) =
        run_native_onnx_pipeline(&raw_bytes, &model_paths, |pct, msg| {
            emit_progress(app, pct, &msg);
        })?;

    emit_progress(app, 100, "Notensatz fertig!");
    Ok(NativeRecognizeResult {
        musicxml,
        engine_used: "hybrid".into(),
        shadow_normalized,
    })
}

/// Core pure-Rust + ONNX homr pipeline (can also be called directly in tests/CLI without Tauri).
pub fn run_native_onnx_pipeline<F>(
    raw_bytes: &[u8],
    model_paths: &models::HomrModelPaths,
    mut on_progress: F,
) -> Result<(String, bool), String>
where
    F: FnMut(u8, String),
{
    let threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 4))
        .unwrap_or(2);

    on_progress(
        32,
        "Schattenkorrektur & Kontrastoptimierung…".to_string(),
    );
    let (clean_gray, tele) = preprocess::preprocess_sheet_to_gray(raw_bytes)?;
    let scaled_gray = segnet::normalize_page_scale(&clean_gray);

    on_progress(35, "Notenlinien & Systeme werden gesucht…".to_string());
    let masks = segnet::run_segnet(&model_paths.segnet, &scaled_gray, threads, |done, total| {
        let pct = 35 + ((done * 23) / total.max(1)) as u8;
        on_progress(
            pct.min(58),
            format!("Notenlinien werden erkannt (Ausschnitt {done}/{total})…"),
        );
    })?;

    on_progress(
        60,
        "Notensysteme werden ausgerichtet & zugeschnitten…".to_string(),
    );
    let systems = segnet::extract_systems_from_segnet(&scaled_gray, &masks)?;
    // Release Segnet masks immediately to keep mobile RAM low before loading Transformer
    drop(masks);
    drop(scaled_gray);

    let total_systems = systems.len();
    on_progress(
        62,
        format!(
            "{total_systems} Notensystem{} gefunden – Symbole werden gelesen…",
            if total_systems == 1 { "" } else { "e" }
        ),
    );

    let mut tr = transformer::HomrTransformer::load(
        &model_paths.encoder,
        &model_paths.decoder,
        threads,
    )?;

    let mut all_symbols: Vec<EncodedSymbol> = Vec::new();
    for (idx, sys) in systems.iter().enumerate() {
        let pct = 64 + ((idx * 30) / total_systems.max(1)) as u8;
        on_progress(
            pct.min(94),
            format!(
                "Noten, Rhythmen & Tonhöhen werden gelesen (System {}/{total_systems})…",
                idx + 1
            ),
        );
        let syms = tr.predict_system(&sys.canvas_gray, sys.is_grandstaff)?;
        if !all_symbols.is_empty() && !syms.is_empty() {
            all_symbols.push(EncodedSymbol::control("newline"));
        }
        all_symbols.extend(syms);
    }

    if all_symbols.is_empty() {
        return Err(
            "Es konnten keine Notensymbole aus den erkannten Systemen gelesen werden."
                .to_string(),
        );
    }

    on_progress(96, "MusicXML-Notensatz wird erstellt…".to_string());
    let xml = musicxml::generate_musicxml(&all_symbols, "MusiScan");
    Ok((xml, tele.shadow_normalized))
}

fn run_audiveris_cli(
    app: &AppHandle,
    raw_bytes: &[u8],
) -> Result<NativeRecognizeResult, String> {
    let exe = find_audiveris_exe().ok_or("Audiveris ist auf diesem Gerät nicht installiert.")?;
    let tmp_dir = tempfile::tempdir().map_err(|e| format!("Temp-Ordner Fehler: {e}"))?;
    let cleaned_path = tmp_dir.path().join("input.png");

    emit_progress(app, 20, "Schattenkorrektur & Kontrastoptimierung…");
    let tele = preprocess::preprocess_sheet_bytes(raw_bytes, &cleaned_path)?;

    let out_dir = tmp_dir.path().join("aud_out");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    emit_progress(app, 45, "Partitur wird mit Audiveris erkannt…");

    let status = Command::new(exe)
        .args([
            "-batch",
            "-export",
            "-output",
            out_dir.to_str().unwrap_or("."),
            cleaned_path.to_str().unwrap_or("input.png"),
        ])
        .output()
        .map_err(|e| format!("Audiveris Startfehler: {e}"))?;

    if !status.status.success() {
        return Err(format!(
            "Audiveris fehlgeschlagen: {}",
            String::from_utf8_lossy(&status.stderr)
        ));
    }

    let xml_text = find_first_xml_recursive(&out_dir)
        .ok_or("Audiveris hat keine MusicXML-Datei erzeugt.")?;
    emit_progress(app, 100, "Notensatz fertig!");
    Ok(NativeRecognizeResult {
        musicxml: xml_text,
        engine_used: "audiveris".into(),
        shadow_normalized: tele.shadow_normalized,
    })
}

fn find_first_xml_recursive(dir: &Path) -> Option<String> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_first_xml_recursive(&path) {
                return Some(found);
            }
        } else if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
            if ext.eq_ignore_ascii_case("musicxml") || ext.eq_ignore_ascii_case("xml") {
                if let Ok(text) = std::fs::read_to_string(&path) {
                    return Some(text);
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::musicxml::generate_musicxml;
    use super::vocab::EncodedSymbol;

    #[test]
    fn generates_valid_musicxml_from_homr_symbols() {
        let syms = vec![
            EncodedSymbol {
                rhythm: "clef_G2".into(),
                pitch: ".".into(),
                lift: ".".into(),
                articulation: ".".into(),
                slur: ".".into(),
                position: "upper".into(),
            },
            EncodedSymbol {
                rhythm: "timeSignature/4".into(),
                pitch: ".".into(),
                lift: ".".into(),
                articulation: ".".into(),
                slur: ".".into(),
                position: ".".into(),
            },
            EncodedSymbol {
                rhythm: "note_4".into(),
                pitch: "C4".into(),
                lift: "_".into(),
                articulation: "_".into(),
                slur: "_".into(),
                position: "upper".into(),
            },
            EncodedSymbol {
                rhythm: "note_4".into(),
                pitch: "E4".into(),
                lift: "_".into(),
                articulation: "_".into(),
                slur: "_".into(),
                position: "upper".into(),
            },
            EncodedSymbol {
                rhythm: "note_2".into(),
                pitch: "G4".into(),
                lift: "_".into(),
                articulation: "_".into(),
                slur: "_".into(),
                position: "upper".into(),
            },
            EncodedSymbol::control("barline"),
        ];
        let xml = generate_musicxml(&syms, "Test");
        assert!(xml.contains("<score-partwise version=\"4.0\">"));
        assert!(xml.contains("<step>C</step>"));
        assert!(xml.contains("<step>E</step>"));
        assert!(xml.contains("<step>G</step>"));
        assert!(xml.contains("<beats>4</beats>"));
    }

    #[test]
    fn preserves_opening_backward_repeat_like_fur_elise() {
        let syms = vec![
            EncodedSymbol {
                rhythm: "clef_G2".into(),
                pitch: ".".into(),
                lift: ".".into(),
                articulation: ".".into(),
                slur: ".".into(),
                position: "upper".into(),
            },
            EncodedSymbol {
                rhythm: "note_4".into(),
                pitch: "E5".into(),
                lift: "_".into(),
                articulation: "_".into(),
                slur: "_".into(),
                position: "upper".into(),
            },
            EncodedSymbol::control("repeatEnd"),
        ];
        let xml = generate_musicxml(&syms, "Fuer Elise");
        assert!(xml.contains("<repeat direction=\"backward\"/>"));
    }

    #[test]
    fn beams_sixteenth_notes_and_cancels_runaway_slurs() {
        let mk_16th = |pitch: &str, slur: &str| EncodedSymbol {
            rhythm: "note_16".into(),
            pitch: pitch.into(),
            lift: "_".into(),
            articulation: "_".into(),
            slur: slur.into(),
            position: "upper".into(),
        };
        let syms = vec![
            EncodedSymbol {
                rhythm: "clef_G2".into(),
                pitch: ".".into(),
                lift: ".".into(),
                articulation: ".".into(),
                slur: ".".into(),
                position: "upper".into(),
            },
            EncodedSymbol {
                rhythm: "timeSignature/4".into(),
                pitch: ".".into(),
                lift: ".".into(),
                articulation: ".".into(),
                slur: ".".into(),
                position: ".".into(),
            },
            mk_16th("C5", "slurStart"), // unclosed runaway slur!
            mk_16th("D5", "_"),
            mk_16th("E5", "_"),
            mk_16th("F5", "_"),
            EncodedSymbol::control("barline"),
        ];
        let xml = generate_musicxml(&syms, "Beaming Test");
        assert!(xml.contains("<beam number=\"1\">begin</beam>"));
        assert!(xml.contains("<beam number=\"2\">continue</beam>"));
        assert!(xml.contains("<beam number=\"2\">end</beam>"));
        assert!(!xml.contains("<slur type=\"start\""), "unclosed slur must be removed");
    }

    #[test]
    fn repairs_overfull_measure_rhythm_at_barline() {
        let mk = |rhythm: &str, pitch: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "_".into(),
            articulation: "_".into(),
            slur: "_".into(),
            position: "upper".into(),
        };
        // 4/4 measure where last note was misread as half instead of quarter (5/4 total)
        let syms = vec![
            EncodedSymbol {
                rhythm: "clef_G2".into(),
                pitch: ".".into(),
                lift: ".".into(),
                articulation: ".".into(),
                slur: ".".into(),
                position: "upper".into(),
            },
            EncodedSymbol {
                rhythm: "timeSignature/4".into(),
                pitch: ".".into(),
                lift: ".".into(),
                articulation: ".".into(),
                slur: ".".into(),
                position: ".".into(),
            },
            // First measure clean 4/4 so nominator=1
            mk("note_4", "C4"),
            mk("note_4", "D4"),
            mk("note_4", "E4"),
            mk("note_4", "F4"),
            EncodedSymbol::control("barline"),
            // Second measure overfull 5/4 (quarter + quarter + quarter + half)
            mk("note_4", "G4"),
            mk("note_4", "A4"),
            mk("note_4", "B4"),
            mk("note_2", "C5"),
            EncodedSymbol::control("barline"),
        ];
        let xml = generate_musicxml(&syms, "Rhythm Repair");
        // The misread half note in measure 2 must be halved back to quarter
        assert!(!xml.contains("<type>half</type>"));
    }
}
