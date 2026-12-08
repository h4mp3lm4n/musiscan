pub mod preprocess;

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Command;
use tauri::{AppHandle, Emitter};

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

fn find_homr_exe() -> Option<PathBuf> {
    // 1. Check bundled / workspace venv on Desktop
    let mut candidates: Vec<PathBuf> = vec![
        PathBuf::from(r"..\backend\.venv\Scripts\homr.exe"),
        PathBuf::from(r"..\..\backend\.venv\Scripts\homr.exe"),
        PathBuf::from(r"backend\.venv\Scripts\homr.exe"),
    ];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("homr.exe"));
            candidates.push(dir.join("homr"));
        }
    }
    for c in candidates {
        if c.exists() {
            return Some(c);
        }
    }
    // 2. Fallback to PATH
    if Command::new("homr").arg("--help").output().is_ok() {
        return Some(PathBuf::from("homr"));
    }
    None
}

fn find_audiveris_exe() -> Option<PathBuf> {
    let candidates = [
        PathBuf::from(r"C:\Program Files\Audiveris\Audiveris.exe"),
        PathBuf::from(r"C:\Program Files (x86)\Audiveris\Audiveris.exe"),
    ];
    for c in candidates {
        if c.exists() {
            return Some(c);
        }
    }
    None
}

pub fn detect_capabilities() -> NativeCapabilities {
    let has_homr = find_homr_exe().is_some();
    let has_audiveris = find_audiveris_exe().is_some();

    let mut engines = Vec::new();
    engines.push(NativeEngineInfo {
        id: "hybrid".into(),
        name: "MusiScan Nativ (Rust + ONNX)".into(),
        short_label: "Nativ (ONNX)".into(),
        description: "Schnelle native Bild-Vorverarbeitung in Rust (Schattenkorrektur & Optimierung) + ONNX-Notenerkennung direkt auf dem Gerät – 100 % offline.".into(),
        available: has_homr,
        recommended_for: "Gedruckte Noten, PDFs & Kamera-Fotos (höchste Qualität)".into(),
    });
    if has_audiveris {
        engines.push(NativeEngineInfo {
            id: "audiveris".into(),
            name: "Audiveris Präzision (Nativ)".into(),
            short_label: "Audiveris".into(),
            description: "Klassische Hochpräzisions-OMR für komplexe mehrstimmige Partituren & Chornoten.".into(),
            available: true,
            recommended_for: "Mehrstimmige Druck-Partituren & Chornoten".into(),
        });
    }

    let recommended = if has_homr {
        "hybrid".into()
    } else if has_audiveris {
        "audiveris".into()
    } else {
        "wasm".into()
    };

    NativeCapabilities {
        platform: std::env::consts::OS.to_string(),
        recommended_engine: recommended,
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
    emit_progress(app, 8, "Schritt 1/4: Bild wird nativ dekodiert & vorbereitet…");

    // Strip optional data URL prefix
    let clean_b64 = match image_base64.find(',') {
        Some(idx) => &image_base64[idx + 1..],
        None => image_base64,
    };
    let raw_bytes = B64
        .decode(clean_b64.trim())
        .map_err(|e| format!("Ungültige Base64-Bilddaten: {e}"))?;

    let tmp_dir = tempfile::tempdir().map_err(|e| format!("Temp-Ordner Fehler: {e}"))?;
    let cleaned_path = tmp_dir.path().join("input.png");

    emit_progress(app, 20, "Schritt 2/4: Schattenkorrektur & Kontrastoptimierung (Rust)…");
    let tele = preprocess::preprocess_sheet_bytes(&raw_bytes, &cleaned_path)?;

    if engine == "audiveris" {
        let exe = find_audiveris_exe().ok_or("Audiveris ist auf diesem Gerät nicht installiert.")?;
        let out_dir = tmp_dir.path().join("aud_out");
        std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
        emit_progress(app, 40, "Schritt 3/4: Partitur wird mit Audiveris erkannt…");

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

        // Locate generated .xml or .musicxml
        let xml_text = find_first_xml_recursive(&out_dir)
            .ok_or("Audiveris hat keine MusicXML-Datei erzeugt.")?;
        emit_progress(app, 100, "Schritt 4/4: Notensatz fertig!");
        return Ok(NativeRecognizeResult {
            musicxml: xml_text,
            engine_used: "audiveris".into(),
            shadow_normalized: tele.shadow_normalized,
        });
    }

    // Default: Native homr ONNX engine
    let homr_exe = find_homr_exe().ok_or(
        "Lokale ONNX-OMR-Engine (homr) auf diesem Gerät nicht gefunden – bitte Browser-Modus oder Backend nutzen.",
    )?;

    emit_progress(app, 38, "Schritt 3/4: Notenlinien, Schlüssel & Tonhöhen werden erkannt (ONNX)…");
    let output = Command::new(homr_exe)
        .arg(&cleaned_path)
        .current_dir(tmp_dir.path())
        .output()
        .map_err(|e| format!("ONNX-OMR Startfehler: {e}"))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        let out = String::from_utf8_lossy(&output.stdout);
        return Err(format!("ONNX-OMR fehlgeschlagen: {err} {out}"));
    }

    emit_progress(app, 90, "Schritt 4/4: MusicXML wird finalisiert…");
    let xml_path = tmp_dir.path().join("input.musicxml");
    let xml_text = std::fs::read_to_string(&xml_path)
        .map_err(|_| "ONNX-OMR hat keine MusicXML-Datei erzeugt.".to_string())?;

    emit_progress(app, 100, "Erkennung abgeschlossen!");
    Ok(NativeRecognizeResult {
        musicxml: xml_text,
        engine_used: "hybrid".into(),
        shadow_normalized: tele.shadow_normalized,
    })
}

fn find_first_xml_recursive(dir: &PathBuf) -> Option<String> {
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
