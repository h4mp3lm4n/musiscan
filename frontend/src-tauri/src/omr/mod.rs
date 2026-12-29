pub mod chord_ocr;
pub mod drums;
pub mod ep;
pub mod models;
pub mod musicxml;
pub mod preprocess;
pub mod segnet;
pub mod tablature;
pub mod tempo;
pub mod tempo_templates;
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NativeCapabilities {
    pub platform: String,
    pub recommended_engine: String,
    pub engines: Vec<NativeEngineInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CvSystemBox {
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    pub is_grandstaff: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct OmrProgressPayload {
    pub percent: u8,
    pub step: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub systems: Option<Vec<CvSystemBox>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_system: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completed_systems: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub symbols_found: Option<usize>,
}

impl OmrProgressPayload {
    pub fn simple(percent: u8, step: impl Into<String>) -> Self {
        Self {
            percent,
            step: step.into(),
            stage: None,
            preview_data_url: None,
            systems: None,
            active_system: None,
            completed_systems: None,
            symbols_found: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MeasureBox {
    pub measure: usize,
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeRecognizeResult {
    pub musicxml: String,
    pub engine_used: String,
    pub shadow_normalized: bool,
    #[serde(default)]
    pub measure_boxes: Vec<MeasureBox>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_variant: Option<String>,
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

fn find_precision_omr_exe() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("MUSISCAN_PRECISION_OMR_BIN") {
        let trimmed = env_path.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.exists() {
                return Some(p);
            }
        }
    }
    None
}

pub fn detect_capabilities() -> NativeCapabilities {
    detect_capabilities_with_dir(None)
}

pub fn detect_capabilities_with_dir(data_dir: Option<&Path>) -> NativeCapabilities {
    let has_precision = find_precision_omr_exe().is_some();
    let has_hw_v7 = data_dir.map(models::has_handwriting_v7_weights).unwrap_or(false);
    let has_seg_hw2 = data_dir.map(models::has_segnet_hw_v2_weight).unwrap_or(false);
    let os_name = std::env::consts::OS;

    let mut engines = vec![
        NativeEngineInfo {
            id: "hybrid".into(),
            name: "Gedruckte Noten (Standard)".into(),
            short_label: "Drucknoten".into(),
            description: "Standard-homr-Modell, optimiert für gedruckte Noten, PDFs, Chorsätze & Smartphone-Fotos.".into(),
            available: true,
            recommended_for: "Gedruckte Noten, PDFs, Gesang+Klavier & Chorsätze".into(),
            status_message: Some(format!("Standard-homr bereit ({os_name})")),
        },
        NativeEngineInfo {
            id: "handwriting".into(),
            name: "Handschrift-Modus (v7)".into(),
            short_label: "Handschrift".into(),
            description: "Trainiertes Handschrift-Modell v7 (+ SegNet-HW v2 Notenlinien-Erkennung, JAZZMUS + MUSCIMA++ + MusiCorpus + Grand-Staff, Schatten- & Crop-Robustheit).".into(),
            available: true,
            recommended_for: "Handgeschriebene Notenblätter, Leadsheets, Bleistift-Skizzen & Kugelschreiber-Notizen".into(),
            status_message: Some(if has_hw_v7 && has_seg_hw2 {
                format!("Handschrift v7 + SegNet-HW v2 lokal bereit ({os_name})")
            } else if has_hw_v7 {
                format!("Handschrift v7 lokal bereit ({os_name})")
            } else {
                format!("Handschrift v7 bereit zum Download / Fallback ({os_name})")
            }),
        },
    ];

    if has_precision {
        engines.push(NativeEngineInfo {
            id: "precision".into(),
            name: "Optische Präzision (Desktop)".into(),
            short_label: "Präzision".into(),
            description: "Klassische Hochpräzisions-OMR für komplexe mehrstimmige Druck-Partituren & Chornoten.".into(),
            available: true,
            recommended_for: "Mehrstimmige Druck-Partituren & Chornoten".into(),
            status_message: Some(format!("Präzision bereit ({os_name})")),
        });
    }

    NativeCapabilities {
        platform: os_name.to_string(),
        recommended_engine: "hybrid".into(),
        engines,
    }
}

fn emit_progress(app: &AppHandle, percent: u8, step: &str) {
    let _ = app.emit("omr-progress", OmrProgressPayload::simple(percent, step));
}

fn emit_cv_progress(app: &AppHandle, payload: OmrProgressPayload) {
    let _ = app.emit("omr-progress", payload);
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

    // Optional Desktop precision engine path
    if engine == "precision" {
        return run_precision_cli(app, &raw_bytes);
    }

    // Native Pure-Rust + ONNX Runtime (homr) Pipeline (Windows, Android, iOS)
    ensure_ort_initialized()?;

    let data_dir = app
        .path()
        .app_data_dir()
        .or_else(|_| app.path().app_cache_dir())
        .map_err(|e| format!("App-Speicherordner nicht verfügbar: {e}"))?;

    let is_handwriting = engine == "handwriting";
    let (model_paths, using_v6) =
        models::ensure_models_downloaded_for_mode(&data_dir, is_handwriting, |pct, msg| {
            emit_progress(app, pct, &msg);
        })?;

    if is_handwriting {
        emit_progress(
            app,
            29,
            if using_v6 {
                "Handschrift-Modell v7 aktiv…"
            } else {
                "Handschrift-Fallback + Handschrift-Pipeline aktiv…"
            },
        );
    }

    let (musicxml, shadow_normalized, measure_boxes) =
        run_native_onnx_pipeline_with_boxes(&raw_bytes, &model_paths, is_handwriting, |payload| {
            emit_cv_progress(app, payload);
        })?;

    emit_cv_progress(
        app,
        OmrProgressPayload {
            percent: 100,
            step: "Notensatz fertig!".into(),
            stage: Some("done".into()),
            preview_data_url: None,
            systems: None,
            active_system: None,
            completed_systems: None,
            symbols_found: None,
        },
    );
    Ok(NativeRecognizeResult {
        musicxml,
        engine_used: if is_handwriting {
            "handwriting".into()
        } else {
            "hybrid".into()
        },
        shadow_normalized,
        measure_boxes,
        model_variant: Some(if is_handwriting {
            if using_v6 {
                "hw-v7".into()
            } else {
                "hw-fallback".into()
            }
        } else {
            "homr-std".into()
        }),
    })
}

/// Core pure-Rust + ONNX homr pipeline (printed-music default).
pub fn run_native_onnx_pipeline<F>(
    raw_bytes: &[u8],
    model_paths: &models::HomrModelPaths,
    on_progress: F,
) -> Result<(String, bool), String>
where
    F: FnMut(OmrProgressPayload),
{
    let (xml, shadow, _) = run_native_onnx_pipeline_with_boxes(raw_bytes, model_paths, false, on_progress)?;
    Ok((xml, shadow))
}

/// Mode-aware pure-Rust + ONNX pipeline supporting both Printed (`handwriting = false`)
/// and dedicated Handwriting (`handwriting = true`) recognition.
pub fn run_native_onnx_pipeline_with_mode<F>(
    raw_bytes: &[u8],
    model_paths: &models::HomrModelPaths,
    handwriting: bool,
    on_progress: F,
) -> Result<(String, bool), String>
where
    F: FnMut(OmrProgressPayload),
{
    let (xml, shadow, _) =
        run_native_onnx_pipeline_with_boxes(raw_bytes, model_paths, handwriting, on_progress)?;
    Ok((xml, shadow))
}

pub fn run_native_onnx_pipeline_with_boxes<F>(
    raw_bytes: &[u8],
    model_paths: &models::HomrModelPaths,
    handwriting: bool,
    mut on_progress: F,
) -> Result<(String, bool, Vec<MeasureBox>), String>
where
    F: FnMut(OmrProgressPayload),
{
    let threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 4))
        .unwrap_or(2);

    on_progress(OmrProgressPayload {
        percent: 30,
        step: if handwriting {
            "Handschrift-Kontrast & Tinten-Verstärkung…".into()
        } else {
            "Schattenkorrektur & Kontrastoptimierung…".into()
        },
        stage: Some("preprocess".into()),
        preview_data_url: None,
        systems: None,
        active_system: None,
        completed_systems: None,
        symbols_found: None,
    });
    let (clean_gray, tele) = preprocess::preprocess_sheet_to_gray_with_mode(raw_bytes, handwriting)?;
    let mut scaled_gray = segnet::normalize_page_scale_for_mode(&clean_gray, handwriting);
    let clean_preview = segnet::render_gray_preview_data_url(&scaled_gray);

    on_progress(OmrProgressPayload {
        percent: 34,
        step: "Notenlinien & Symbole werden segmentiert…".into(),
        stage: Some("segnet".into()),
        preview_data_url: clean_preview,
        systems: None,
        active_system: None,
        completed_systems: None,
        symbols_found: None,
    });

    let mut masks = segnet::run_segnet(&model_paths.segnet, &scaled_gray, threads, |done, total| {
        let pct = 35 + ((done * 23) / total.max(1)) as u8;
        on_progress(OmrProgressPayload {
            percent: pct.min(58),
            step: format!("Notenlinien & Köpfe erkennen ({done}/{total})…"),
            stage: Some("segnet".into()),
            preview_data_url: None,
            systems: None,
            active_system: None,
            completed_systems: None,
            symbols_found: None,
        });
    })?;

    on_progress(OmrProgressPayload {
        percent: 60,
        step: if handwriting {
            "Handgeschriebene Zeilen werden geglättet & ausgerichtet…".into()
        } else {
            "Notensysteme werden ausgerichtet & zugeschnitten…".into()
        },
        stage: Some("systems".into()),
        preview_data_url: None,
        systems: None,
        active_system: None,
        completed_systems: None,
        symbols_found: None,
    });
    let extracted = match segnet::extract_systems_from_segnet_with_mode(&scaled_gray, &masks, handwriting) {
        Ok(ex) => ex,
        Err(first_err) if handwriting => {
            // Handwriting-only rescue pass: if the auto-estimated scale missed faint/unusual staves,
            // retry Segnet once at canonical 1920px (or 2400px if already ~1920px)!
            let fallback_w: u32 = if scaled_gray.width().abs_diff(1920) > 220 {
                1920
            } else {
                2400
            };
            let (cw, ch) = clean_gray.dimensions();
            let fallback_h = ((ch as f64) * (fallback_w as f64) / (cw.max(1) as f64))
                .round()
                .max(1.0) as u32;
            on_progress(OmrProgressPayload {
                percent: 45,
                step: "Zweiter Durchlauf mit angepasster Auflösung für Handschrift…".into(),
                stage: Some("segnet".into()),
                preview_data_url: None,
                systems: None,
                active_system: None,
                completed_systems: None,
                symbols_found: None,
            });
            scaled_gray = image::imageops::resize(
                &clean_gray,
                fallback_w,
                fallback_h,
                image::imageops::FilterType::Triangle,
            );
            masks = segnet::run_segnet(&model_paths.segnet, &scaled_gray, threads, |_, _| {})?;
            segnet::extract_systems_from_segnet_with_mode(&scaled_gray, &masks, true)
                .map_err(|_| first_err)?
        }
        Err(err) => {
            // TAB-only fallback when Segnet found zero 5-line systems (6-line Guitar / 4-line Bass TAB)
            let mut tab_pairs: Vec<(tablature::TabStaffInfo, Vec<tablature::TabEvent>)> =
                tablature::detect_tab_staves(&scaled_gray, &[])
                    .into_iter()
                    .map(|s| {
                        let evs = tablature::extract_tab_events(&scaled_gray, &s);
                        (s, evs)
                    })
                    .filter(|(s, evs)| s.num_strings == 6 || !evs.is_empty())
                    .collect();
            if !tab_pairs.is_empty() {
                let (tab_staves, tab_events): (Vec<_>, Vec<_>) = tab_pairs.drain(..).unzip();
                let xml = tablature::generate_tab_only_musicxml(
                    &tab_staves,
                    &tab_events,
                    "MusiScan TAB",
                );
                let tab_bboxes: Vec<[f32; 4]> = tab_staves.iter().map(|s| s.bbox).collect();
                let tab_bars: Vec<usize> = tab_events
                    .iter()
                    .map(|evs| evs.iter().map(|e| e.measure_idx + 1).max().unwrap_or(1))
                    .collect();
                let measure_boxes = compute_measure_boxes(&xml, &tab_bboxes, &tab_bars, &[], &[]);
                return Ok((xml, tele.shadow_normalized, measure_boxes));
            }
            return Err(err);
        }
    };
    let mut systems = extracted.systems;
    let detected_tempo = extracted.detected_tempo;

    // Detect 6-line Guitar & 4-line Bass TAB staves (require actual fret events for 4-line candidates)
    let mut tab_pairs: Vec<(tablature::TabStaffInfo, Vec<tablature::TabEvent>)> =
        tablature::detect_tab_staves(&scaled_gray, &systems)
            .into_iter()
            .map(|s| {
                let evs = tablature::extract_tab_events(&scaled_gray, &s);
                (s, evs)
            })
            .filter(|(s, evs)| s.num_strings == 6 || !evs.is_empty())
            .collect();
    let (tab_staves, tab_events): (Vec<_>, Vec<_>) = tab_pairs.drain(..).unzip();

    // Remove false-positive 5-line detections overlapping genuine 6-line TAB staves
    if tab_staves.iter().any(|ts| ts.num_strings == 6) {
        systems.retain(|sys| {
            let mid_y = (sys.bbox[1] + sys.bbox[3]) * 0.5;
            !tab_staves
                .iter()
                .any(|ts| ts.num_strings == 6 && mid_y >= ts.bbox[1] && mid_y <= ts.bbox[3])
        });
        if systems.is_empty() && !tab_staves.is_empty() {
            let xml =
                tablature::generate_tab_only_musicxml(&tab_staves, &tab_events, "MusiScan TAB");
            let tab_bboxes: Vec<[f32; 4]> = tab_staves.iter().map(|s| s.bbox).collect();
            let tab_bars: Vec<usize> = tab_events
                .iter()
                .map(|evs| evs.iter().map(|e| e.measure_idx + 1).max().unwrap_or(1))
                .collect();
            let measure_boxes = compute_measure_boxes(&xml, &tab_bboxes, &tab_bars, &[], &[]);
            return Ok((xml, tele.shadow_normalized, measure_boxes));
        }
    }

    // Re-compact part_slot indices cleanly in case a TAB row occupied the bottom slot
    let mut unique_slots: Vec<usize> = systems.iter().map(|s| s.part_slot).collect();
    unique_slots.sort_unstable();
    unique_slots.dedup();
    for s in &mut systems {
        if let Some(pos) = unique_slots.iter().position(|&x| x == s.part_slot) {
            s.part_slot = pos;
        }
    }

    // Detect Drum/Percussion parts (parallel percussion clef `||`) per part_slot
    let mut drum_votes: std::collections::HashMap<usize, (usize, usize)> =
        std::collections::HashMap::new();
    for s in &systems {
        if !s.is_grandstaff && s.chunk_idx == 0 {
            let analysis = drums::analyze_drum_system(&scaled_gray, s.bbox);
            let entry = drum_votes.entry(s.part_slot).or_insert((0, 0));
            entry.1 += 1;
            if analysis.is_drum {
                entry.0 += 1;
            }
        }
    }
    let drum_part_ids: Vec<String> = drum_votes
        .iter()
        .filter(|&(_, &(hits, total))| hits > 0 && hits * 2 >= total)
        .map(|(&slot, _)| format!("P{}", slot + 1))
        .collect();

    let cv_boxes: Vec<CvSystemBox> = systems
        .iter()
        .map(|s| CvSystemBox {
            x0: s.bbox[0],
            y0: s.bbox[1],
            x1: s.bbox[2],
            y1: s.bbox[3],
            is_grandstaff: s.is_grandstaff,
        })
        .collect();
    // Release Segnet masks immediately to keep mobile RAM low before loading Transformer.
    // Keep `scaled_gray` only if optional `chord_ocr_v1.onnx` is present on disk.
    let chord_ocr_paths = model_paths
        .segnet
        .parent()
        .and_then(|p| p.parent())
        .map(models::expected_chord_ocr_paths)
        .filter(|cp| cp.model.exists())
        .or_else(|| {
            model_paths
                .segnet
                .parent()
                .and_then(|p| p.parent())
                .and_then(|p| p.parent())
                .map(models::expected_chord_ocr_paths)
                .filter(|cp| cp.model.exists())
        });
    drop(masks);
    let chord_gray = if chord_ocr_paths.is_some() {
        Some(scaled_gray)
    } else {
        drop(scaled_gray);
        None
    };

    let total_systems = systems.len();
    on_progress(OmrProgressPayload {
        percent: 62,
        step: format!(
            "{total_systems} Notensystem{} erkannt – Noten werden gelesen…",
            if total_systems == 1 { "" } else { "e" }
        ),
        stage: Some("decode".into()),
        preview_data_url: extracted.cv_overlay_data_url,
        systems: Some(cv_boxes.clone()),
        active_system: Some(0),
        completed_systems: Some(0),
        symbols_found: Some(0),
    });

    let num_parts = systems
        .iter()
        .map(|s| s.part_slot + 1)
        .max()
        .unwrap_or(1);
    let num_groups = systems
        .iter()
        .map(|s| s.system_group + 1)
        .max()
        .unwrap_or(1);

    // Aggregate visual bar counts, clef/key header end, and barline x positions per logical system
    let mut system_bar_counts: Vec<usize> = vec![0usize; num_groups];
    let mut group_bboxes: Vec<[f32; 4]> = vec![[1.0, 1.0, 0.0, 0.0]; num_groups];
    let mut group_barlines: Vec<Vec<f32>> = vec![Vec::new(); num_groups];
    let mut group_header_xs: Vec<f32> = vec![1.0f32; num_groups];
    for s in &systems {
        if s.system_group < num_groups {
            let gb = &mut group_bboxes[s.system_group];
            gb[0] = gb[0].min(s.bbox[0]);
            gb[1] = gb[1].min(s.bbox[1]);
            gb[2] = gb[2].max(s.bbox[2]);
            gb[3] = gb[3].max(s.bbox[3]);
            if s.chunk_idx == 0 && s.header_end_x > 0.0 {
                group_header_xs[s.system_group] =
                    group_header_xs[s.system_group].min(s.header_end_x);
            }
            if s.part_slot == 0 {
                group_barlines[s.system_group].extend(s.visual_barline_xs.iter().copied());
            }
            if num_parts == 1 {
                system_bar_counts[s.system_group] += s.visual_bar_count;
            }
        }
    }

    let mut all_symbols: Vec<EncodedSymbol> = Vec::new();
    let mut part_grand_flags: Vec<bool> = vec![false; num_parts];
    let mut part_grid: Vec<Vec<Option<musicxml::PartSystemSlice>>> = (0..num_parts)
        .map(|_| (0..num_groups).map(|_| None).collect())
        .collect();
    // Track established dominant clef per single-staff part_slot so clefless continuation lines
    // or right-hand split chunks stay locked to the true clef during autoregressive decoding!
    let mut active_part_clef: std::collections::HashMap<usize, String> =
        std::collections::HashMap::new();
    let mut group_decoded_bars: Vec<usize> = vec![0usize; num_groups];

    let mut note_sym_count: usize = 0;
    transformer::HomrTransformer::with_cached(
        &model_paths.encoder,
        &model_paths.decoder,
        threads,
        |tr| -> Result<(), String> {
            for (idx, sys) in systems.iter().enumerate() {
                let pct = 64 + ((idx * 30) / total_systems.max(1)) as u8;
                on_progress(OmrProgressPayload {
                    percent: pct.min(94),
                    step: if num_parts >= 2 {
                        format!(
                            "Zeile {}/{num_groups} · Stimme {}/{num_parts} ({note_sym_count} Symbole)…",
                            sys.system_group + 1,
                            sys.part_slot + 1
                        )
                    } else {
                        format!(
                            "System {}/{total_systems} wird gelesen ({note_sym_count} Symbole)…",
                            idx + 1
                        )
                    },
                    stage: Some("decode".into()),
                    preview_data_url: None,
                    systems: None,
                    active_system: Some(idx),
                    completed_systems: Some(idx),
                    symbols_found: Some(note_sym_count),
                });
                let clef_hint: Option<&str> = if handwriting && !sys.is_grandstaff {
                    active_part_clef.get(&sys.part_slot).map(|s| s.as_str())
                } else {
                    None
                };
                let force_clef = handwriting
                    && !sys.is_grandstaff
                    && clef_hint.is_some()
                    && !sys.has_left_clef;
                let (mut syms, mut best_conf) = if handwriting {
                    tr.predict_system_with_confidence(
                        &sys.canvas_gray,
                        sys.is_grandstaff,
                        clef_hint,
                        force_clef,
                    )?
                } else {
                    (tr.predict_system(&sys.canvas_gray, sys.is_grandstaff)?, 1.0)
                };
                if handwriting {
                    // Confidence-Guided Multi-Variant Handwriting TTA:
                    // Run Pass 1 first; when model confidence or musical coherence is weak, test
                    // stroke-reinforced (for faint pencil/sepia) and crisp/cleaned (for heavy quill/bleed)
                    // variants and pick the candidate maximizing combined confidence + musical coherence!
                    let (mut best_score, needs_retry) =
                        score_handwriting_system(&syms, sys.visual_bar_count, best_conf);
                    let pass1_broken = syms.iter().filter(|s| s.rhythm.starts_with("note")).count() < 5
                        || !syms.iter().any(|s| s.rhythm.starts_with("clef_"))
                        || syms
                            .iter()
                            .filter(|s| s.rhythm.starts_with("note_") && s.rhythm.contains('G'))
                            .count()
                            >= 4;
                    // Require a clear margin (+10) to override a healthy Pass 1 so noisy TTA passes
                    // never degrade clean handwritten systems (only override when clearly better!).
                    let override_margin = if pass1_broken { 1 } else { 10 };
                    if needs_retry {
                        let reinforced = preprocess::reinforce_handwriting_canvas(&sys.canvas_gray);
                        if let Ok((syms2, conf2)) = tr.predict_system_with_confidence(
                            &reinforced,
                            sys.is_grandstaff,
                            clef_hint,
                            force_clef,
                        ) {
                            let (score2, _) = score_handwriting_system(&syms2, sys.visual_bar_count, conf2);
                            if score2 >= best_score + override_margin {
                                syms = syms2;
                                best_score = score2;
                                best_conf = conf2;
                            }
                        }
                        if best_conf < 0.72 || pass1_broken {
                            let crisp = preprocess::crispen_handwriting_canvas(&sys.canvas_gray);
                            if let Ok((syms3, conf3)) = tr.predict_system_with_confidence(
                                &crisp,
                                sys.is_grandstaff,
                                clef_hint,
                                force_clef,
                            ) {
                                let (score3, _) =
                                    score_handwriting_system(&syms3, sys.visual_bar_count, conf3);
                                if score3 >= best_score + override_margin {
                                    syms = syms3;
                                }
                            }
                        }
                    }
                    // Remember the first strong single-staff clef (e.g. G2 / F4) established on this part
                    if !sys.is_grandstaff && !active_part_clef.contains_key(&sys.part_slot) {
                        if let Some(first_clef) = extract_initial_non_c_clef(&syms) {
                            active_part_clef.insert(sys.part_slot, first_clef);
                        }
                    }
                    musicxml::sanitize_handwriting_symbols(&mut syms);
                }

                // If a clefless continuation system (chunk 0) had System 0's clef+key strip prepended,
                // drop any duplicated initial timeSignature token (which belongs only to System 0!).
                if sys.chunk_idx == 0 && sys.has_prepended_header {
                    strip_leading_time_sig(&mut syms);
                }

                // If this is chunk 1+ of a horizontally split wide system, strip repeated leading
                // clef/key/time headers (which came from the prepended header strip) before stitching!
                if sys.chunk_idx > 0 {
                    strip_chunk_continuation_header(&mut syms);
                }

                if sys.part_slot == 0 && sys.system_group < num_groups {
                    let bars_in_sys = syms
                        .iter()
                        .filter(|s| s.rhythm == "barline" || s.rhythm == "repeatEnd")
                        .count();
                    group_decoded_bars[sys.system_group] += bars_in_sys.max(sys.visual_bar_count);
                }

                note_sym_count += syms.iter().filter(|s| s.is_note_or_rest()).count();
                if num_parts >= 2 {
                    if sys.is_grandstaff {
                        part_grand_flags[sys.part_slot] = true;
                    }
                    if sys.part_slot < num_parts && sys.system_group < num_groups {
                        if let Some(existing) = part_grid[sys.part_slot][sys.system_group].as_mut() {
                            ensure_chunk_join_barline(&mut existing.symbols, &syms);
                            existing.symbols.extend(syms);
                            existing.visual_bar_count += sys.visual_bar_count;
                        } else {
                            part_grid[sys.part_slot][sys.system_group] = Some(musicxml::PartSystemSlice {
                                symbols: syms,
                                visual_bar_count: sys.visual_bar_count,
                            });
                        }
                    }
                } else {
                    if sys.chunk_idx > 0 {
                        ensure_chunk_join_barline(&mut all_symbols, &syms);
                    } else if !all_symbols.is_empty() && !syms.is_empty() {
                        all_symbols.push(EncodedSymbol::control("newline"));
                    }
                    all_symbols.extend(syms);
                }
            }
            Ok(())
        },
    )?;

    if note_sym_count == 0 && all_symbols.is_empty() {
        return Err(
            "Es konnten keine Notensymbole aus den erkannten Systemen gelesen werden."
                .to_string(),
        );
    }

    on_progress(OmrProgressPayload {
        percent: 96,
        step: match &detected_tempo {
            Some(t) if num_parts >= 2 => format!(
                "Partitur ({num_parts} Stimmen) wird erstellt ({note_sym_count} Symbole · {} BPM)…",
                t.bpm
            ),
            Some(t) => format!(
                "MusicXML wird erstellt ({note_sym_count} Symbole · {} BPM)…",
                t.bpm
            ),
            None if num_parts >= 2 => {
                format!("Partitur ({num_parts} Stimmen) wird erstellt ({note_sym_count} Symbole)…")
            }
            None => format!("MusicXML-Notensatz wird erstellt ({note_sym_count} Symbole)…"),
        },
        stage: Some("musicxml".into()),
        preview_data_url: None,
        systems: None,
        active_system: None,
        completed_systems: Some(total_systems),
        symbols_found: Some(note_sym_count),
    });

    let mut xml = if num_parts >= 2 {
        let mp_inputs: Vec<musicxml::MultiPartInput> = part_grid
            .into_iter()
            .zip(part_grand_flags.into_iter())
            .map(|(sys_vec, is_grand)| musicxml::MultiPartInput {
                is_grandstaff: is_grand,
                systems: sys_vec,
            })
            .collect();
        musicxml::generate_multipart_musicxml_with_mode(
            &mp_inputs,
            "MusiScan",
            detected_tempo.as_ref(),
            handwriting,
        )
    } else {
        musicxml::generate_musicxml_with_mode(
            &all_symbols,
            "MusiScan",
            detected_tempo.as_ref(),
            &system_bar_counts,
            handwriting,
        )
    };
    if !drum_part_ids.is_empty() {
        xml = drums::convert_part_to_drum_musicxml(&xml, &drum_part_ids);
    }
    if !tab_staves.is_empty()
        && (tab_staves.iter().any(|s| s.num_strings == 6)
            || tab_events.iter().any(|evs| !evs.is_empty()))
    {
        xml = tablature::append_tab_part_to_musicxml(&xml, &tab_staves, &tab_events);
    }
    let measure_boxes = compute_measure_boxes(
        &xml,
        &group_bboxes,
        &group_decoded_bars,
        &group_header_xs,
        &group_barlines,
    );
    // Optional Real-Book chord-symbol OCR pass (only runs if `chord_ocr_v1.onnx` is cached)
    if let (Some(chord_paths), Some(gray_for_chords)) = (chord_ocr_paths, chord_gray.as_ref()) {
        if let Ok(with_chords) = chord_ocr::detect_and_inject_chords(
            gray_for_chords,
            &xml,
            &measure_boxes,
            &chord_paths.model,
            Some(&chord_paths.vocab),
            threads,
        ) {
            xml = with_chords;
        }
    }
    drop(chord_gray);
    Ok((xml, tele.shadow_normalized, measure_boxes))
}

fn compute_measure_boxes(
    xml: &str,
    group_bboxes: &[[f32; 4]],
    group_decoded_bars: &[usize],
    group_header_xs: &[f32],
    group_barlines: &[Vec<f32>],
) -> Vec<MeasureBox> {
    let xml_measures = xml
        .split("</part>")
        .next()
        .map(|p| p.matches("<measure ").count())
        .unwrap_or(0);
    let ng = group_bboxes.len();
    if xml_measures == 0 || ng == 0 {
        return Vec::new();
    }

    let weights: Vec<usize> = (0..ng)
        .map(|g| group_decoded_bars.get(g).copied().unwrap_or(1).max(1))
        .collect();
    let total_w: usize = weights.iter().sum::<usize>().max(1);
    let mut counts: Vec<usize> = weights
        .iter()
        .map(|&w| ((w * xml_measures) as f32 / total_w as f32).round().max(1.0) as usize)
        .collect();
    let mut assigned: usize = counts.iter().sum();
    let mut gi = 0usize;
    while assigned < xml_measures {
        counts[gi % ng] += 1;
        assigned += 1;
        gi += 1;
    }
    while assigned > xml_measures {
        if let Some(c) = counts.iter_mut().filter(|c| **c > 1).max() {
            *c -= 1;
            assigned -= 1;
        } else {
            break;
        }
    }

    let mut out = Vec::with_capacity(xml_measures);
    let mut m_num = 1usize;
    for g in 0..ng {
        let [gx0, gy0, gx1, gy1] = group_bboxes[g];
        let x0 = gx0.clamp(0.0, 0.98);
        let y0 = gy0.clamp(0.0, 0.98);
        let x1 = gx1.clamp(x0 + 0.02, 1.0);
        let y1 = gy1.clamp(y0 + 0.02, 1.0);
        let cnt = counts[g].max(1);
        let hdr_raw = group_header_xs.get(g).copied().unwrap_or(1.0);
        let left0 = if hdr_raw < x1 - 0.04 && hdr_raw > x0 {
            hdr_raw
        } else {
            (x0 + 0.035).min(x1 - 0.03)
        };

        let mut bars: Vec<f32> = group_barlines
            .get(g)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|&bx| bx > left0 + 0.025 && bx <= x1 + 0.01)
            .collect();
        bars.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let mut dedup: Vec<f32> = Vec::with_capacity(bars.len());
        for bx in bars {
            if dedup.last().map(|&lx| bx - lx >= 0.025).unwrap_or(true) {
                dedup.push(bx.min(x1));
            }
        }

        let mut cuts: Vec<f32> = Vec::with_capacity(cnt + 1);
        if dedup.len() == cnt {
            cuts.push(left0);
            cuts.extend_from_slice(&dedup);
        } else if dedup.len() + 1 == cnt {
            cuts.push(left0);
            cuts.extend_from_slice(&dedup);
            cuts.push(x1);
        } else {
            let step = (x1 - left0) / cnt as f32;
            for c in 0..=cnt {
                cuts.push(left0 + c as f32 * step);
            }
        }

        for c in 0..cnt {
            if m_num > xml_measures {
                break;
            }
            let mx0 = cuts[c];
            let mx1 = cuts[c + 1].max(mx0 + 0.01);
            out.push(MeasureBox {
                measure: m_num,
                x0: mx0,
                y0,
                x1: mx1,
                y1,
            });
            m_num += 1;
        }
    }
    out
}

/// Extracts the first non-C clef emitted before the first note/rest (e.g. `"clef_G2"` or `"clef_F4"`).
fn extract_initial_non_c_clef(syms: &[EncodedSymbol]) -> Option<String> {
    for s in syms {
        if s.is_note_or_rest() {
            break;
        }
        if s.rhythm.starts_with("clef_") && !s.rhythm.starts_with("clef_C") {
            return Some(s.rhythm.clone());
        }
    }
    None
}

/// Removes any duplicated initial `timeSignature/*` before the first note on a clefless
/// continuation staff that received System 0's visual clef+key header strip.
fn strip_leading_time_sig(syms: &mut Vec<EncodedSymbol>) {
    let mut remove_idx: Option<usize> = None;
    for (i, s) in syms.iter().enumerate() {
        if s.is_note_or_rest() {
            break;
        }
        if s.rhythm.starts_with("timeSignature/") {
            remove_idx = Some(i);
            break;
        }
    }
    if let Some(i) = remove_idx {
        syms.remove(i);
    }
}

/// Strips repeated leading clefs, key signatures, time signatures, and stray leading barlines
/// from chunk 1+ of a horizontally split wide handwritten system before stitching onto chunk 0.
fn strip_chunk_continuation_header(syms: &mut Vec<EncodedSymbol>) {
    let mut start = 0usize;
    while start < syms.len() {
        let r = syms[start].rhythm.as_str();
        if r.starts_with("clef_")
            || r.starts_with("keySignature_")
            || r.starts_with("timeSignature/")
            || r == "chord"
            || r == "barline"
        {
            start += 1;
        } else {
            break;
        }
    }
    if start > 0 {
        syms.drain(0..start);
    }
}

/// Ensures a clean single barline separates chunk 0 and chunk 1+ of a barline-split system.
fn ensure_chunk_join_barline(prev: &mut Vec<EncodedSymbol>, next: &[EncodedSymbol]) {
    if prev.is_empty() || next.is_empty() {
        return;
    }
    let prev_ends_bar = prev
        .last()
        .map(|s| s.is_barline_or_repeat())
        .unwrap_or(false);
    let next_starts_bar = next
        .first()
        .map(|s| s.is_barline_or_repeat())
        .unwrap_or(false);
    if !prev_ends_bar && !next_starts_bar {
        prev.push(EncodedSymbol::control("barline"));
    }
}

/// Evaluates Transformer confidence + musical coherence of a decoded handwritten system
/// to decide whether multi-variant TTA decoding should run (and which candidate wins).
fn score_handwriting_system(
    syms: &[EncodedSymbol],
    visual_bars: usize,
    mean_conf: f32,
) -> (i32, bool) {
    let pitched_notes = syms.iter().filter(|s| s.rhythm.starts_with("note")).count();
    let rests = syms.iter().filter(|s| s.rhythm.starts_with("rest")).count();
    let notes = pitched_notes + rests;
    let bars = syms
        .iter()
        .filter(|s| s.rhythm.contains("barline") || s.rhythm.starts_with("repeat"))
        .count();
    let has_clef = syms.iter().any(|s| s.rhythm.starts_with("clef_"));
    let micro_noise = syms
        .iter()
        .filter(|s| {
            s.rhythm.starts_with("note_64")
                || s.rhythm.starts_with("note_128")
                || s.rhythm.starts_with("rest_64")
                || s.rhythm.starts_with("rest_128")
        })
        .count();
    let grace_count = syms
        .iter()
        .filter(|s| s.rhythm.starts_with("note_") && s.rhythm.contains('G'))
        .count();

    // Cap note count reward at 20 so TTA passes that hallucinate bloated chord stacks
    // NEVER outscore a cleaner, higher-confidence Pass 1!
    let mut score: i32 = (mean_conf.clamp(0.0, 1.0) * 180.0).round() as i32;
    score += (pitched_notes.min(20) as i32) * 2;
    score += (rests.min(8) as i32) / 2;
    score += (bars.min(10) as i32) * 10;
    if has_clef {
        score += 24;
    }
    score -= (micro_noise as i32) * 14;
    // Heavily penalize spurious grace-note explosions (handwritten small noteheads misread as grace)
    if grace_count >= 2 {
        score -= (grace_count as i32) * 18;
    }
    if visual_bars >= 2 && bars > 0 {
        let diff = (bars as isize - visual_bars as isize).unsigned_abs() as i32;
        score -= diff * 10;
    }

    let needs_retry = mean_conf < 0.74
        || pitched_notes < 5
        || !has_clef
        || (bars == 0 && notes >= 8)
        || micro_noise >= 2
        || grace_count >= 4
        || (visual_bars >= 3 && bars + 2 <= visual_bars);
    (score, needs_retry)
}

fn run_precision_cli(
    app: &AppHandle,
    raw_bytes: &[u8],
) -> Result<NativeRecognizeResult, String> {
    let exe = find_precision_omr_exe()
        .ok_or("Die optionale Desktop-Präzisions-Engine ist auf diesem Gerät nicht konfiguriert.")?;
    let tmp_dir = tempfile::tempdir().map_err(|e| format!("Temp-Ordner Fehler: {e}"))?;
    let cleaned_path = tmp_dir.path().join("input.png");

    emit_progress(app, 20, "Schattenkorrektur & Kontrastoptimierung…");
    let tele = preprocess::preprocess_sheet_bytes(raw_bytes, &cleaned_path)?;

    let out_dir = tmp_dir.path().join("precision_out");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    emit_progress(app, 45, "Partitur wird mit Präzisions-Engine erkannt…");

    let status = Command::new(exe)
        .args([
            "-batch",
            "-export",
            "-output",
            out_dir.to_str().unwrap_or("."),
            cleaned_path.to_str().unwrap_or("input.png"),
        ])
        .output()
        .map_err(|e| format!("Präzisions-Engine Startfehler: {e}"))?;

    if !status.status.success() {
        return Err(format!(
            "Präzisions-Engine fehlgeschlagen: {}",
            String::from_utf8_lossy(&status.stderr)
        ));
    }

    let xml_text = find_first_xml_recursive(&out_dir)
        .ok_or("Die Präzisions-Engine hat keine MusicXML-Datei erzeugt.")?;
    emit_progress(app, 100, "Notensatz fertig!");
    Ok(NativeRecognizeResult {
        musicxml: xml_text,
        engine_used: "precision".into(),
        shadow_normalized: tele.shadow_normalized,
        measure_boxes: Vec::new(),
        model_variant: Some("precision-desktop".into()),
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

    #[test]
    fn renders_visual_tuplet_brackets_for_triplets() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "_".into(),
            articulation: "_".into(),
            slur: "_".into(),
            position: pos.into(),
        };
        // Genuine eighth-note triplet (3 x note_12 = 1/4) against quarter note (note_4 = 1/4)
        let syms = vec![
            mk("clef_G2", ".", "upper"),
            EncodedSymbol::control("chord"),
            mk("clef_F4", ".", "lower"),
            EncodedSymbol::control("timeSignature/4"),
            mk("note_12", "C5", "upper"),
            EncodedSymbol::control("chord"),
            mk("note_4", "C3", "lower"),
            mk("note_12", "D5", "upper"),
            mk("note_12", "E5", "upper"),
            mk("note_4", "F5", "upper"),
            EncodedSymbol::control("chord"),
            mk("note_4", "F3", "lower"),
            mk("note_2", "G5", "upper"),
            EncodedSymbol::control("chord"),
            mk("note_2", "G3", "lower"),
            EncodedSymbol::control("barline"),
        ];
        let xml = generate_musicxml(&syms, "Triplet Display");
        assert!(xml.contains("<actual-notes>3</actual-notes><normal-notes>2</normal-notes>"));
        assert!(xml.contains("<tuplet type=\"start\" bracket=\"yes\"/>"));
        assert!(xml.contains("<tuplet type=\"stop\"/>"));
    }

    #[test]
    fn fixes_spurious_triplet_sixteenths_against_half_notes_like_allegretto() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "_".into(),
            articulation: "_".into(),
            slur: "_".into(),
            position: pos.into(),
        };
        // Allegretto m.1 pattern: rest_24 + 7x note_24 (= 8 slots) against note_2, twice in 4/4
        let mut syms = vec![
            mk("clef_G2", ".", "upper"),
            EncodedSymbol::control("chord"),
            mk("clef_F4", ".", "lower"),
            EncodedSymbol::control("timeSignature/4"),
        ];
        for bass in ["C3", "C4"] {
            syms.push(mk("rest_24", "_", "upper"));
            syms.push(EncodedSymbol::control("chord"));
            syms.push(mk("note_2", bass, "lower"));
            for p in ["G4", "C5", "G4", "E5", "G4", "C5", "G4"] {
                syms.push(mk("note_24", p, "upper"));
            }
        }
        syms.push(EncodedSymbol::control("barline"));

        let xml = generate_musicxml(&syms, "Allegretto Fix");
        assert!(xml.contains("<beats>4</beats><beat-type>4</beat-type>"));
        assert!(xml.contains("<type>16th</type>"));
        assert!(
            !xml.contains("<time-modification>"),
            "spurious 16th-triplets over 8-slot 16th runs must become clean 16th notes"
        );
    }

    #[test]
    fn normalizes_spurious_system1_c_clef_on_grandstaff() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "_".into(),
            articulation: "_".into(),
            slur: "_".into(),
            position: pos.into(),
        };
        let syms = vec![
            // System 1: clipped left margin -> misread clef_C3 instead of clef_G2
            mk("clef_C3", ".", "upper"),
            EncodedSymbol::control("chord"),
            mk("clef_F4", ".", "lower"),
            EncodedSymbol::control("timeSignature/4"),
            mk("note_4", "E5", "upper"),
            EncodedSymbol::control("chord"),
            mk("note_4", "A3", "lower"),
            mk("note_4", "D5", "upper"),
            EncodedSymbol::control("chord"),
            mk("note_4", "A3", "lower"),
            EncodedSymbol::control("barline"),
            EncodedSymbol::control("newline"),
            // System 2: clean clef_G2 + clef_F4
            mk("clef_G2", ".", "upper"),
            EncodedSymbol::control("chord"),
            mk("clef_F4", ".", "lower"),
            mk("note_4", "C5", "upper"),
            EncodedSymbol::control("chord"),
            mk("note_4", "A3", "lower"),
            mk("note_4", "B4", "upper"),
            EncodedSymbol::control("chord"),
            mk("note_4", "A3", "lower"),
            EncodedSymbol::control("barline"),
            EncodedSymbol::control("newline"),
            // System 3: clean clef_G2 + clef_F4
            mk("clef_G2", ".", "upper"),
            EncodedSymbol::control("chord"),
            mk("clef_F4", ".", "lower"),
            mk("note_2", "A4", "upper"),
            EncodedSymbol::control("chord"),
            mk("note_2", "A3", "lower"),
            EncodedSymbol::control("barline"),
        ];
        let xml = generate_musicxml(&syms, "Ungarisch Clef Fix");
        assert!(xml.contains("<clef number=\"1\"><sign>G</sign><line>2</line></clef>"));
        assert!(!xml.contains("<sign>C</sign>"));
    }

    #[test]
    fn splits_double_length_measure_when_barline_missed() {
        let mk = |rhythm: &str, pitch: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "_".into(),
            articulation: "_".into(),
            slur: "_".into(),
            position: "upper".into(),
        };
        let syms = vec![
            mk("clef_G2", "."),
            EncodedSymbol::control("timeSignature/4"),
            // Clean 4/4 measure 1
            mk("note_4", "C4"),
            mk("note_4", "D4"),
            mk("note_4", "E4"),
            mk("note_4", "F4"),
            EncodedSymbol::control("barline"),
            // Clean 4/4 measure 2
            mk("note_4", "G4"),
            mk("note_4", "A4"),
            mk("note_4", "B4"),
            mk("note_4", "C5"),
            EncodedSymbol::control("barline"),
            // Missed barline: 8 quarter notes merged into one bar -> must split into measures 3 & 4!
            mk("note_4", "C5"),
            mk("note_4", "B4"),
            mk("note_4", "A4"),
            mk("note_4", "G4"),
            mk("note_4", "F4"),
            mk("note_4", "E4"),
            mk("note_4", "D4"),
            mk("note_4", "C4"),
            EncodedSymbol::control("barline"),
        ];
        let xml = generate_musicxml(&syms, "Missed Barline Split");
        assert!(xml.contains("<measure number=\"4\">"));
    }

    #[test]
    fn numbers_fur_elise_volta_endings_1_and_2_despite_trailing_volta_stop() {
        let mk = |rhythm: &str, pitch: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "_".into(),
            articulation: "_".into(),
            slur: "_".into(),
            position: "upper".into(),
        };
        // Exact token sequence emitted by homr on fur_elise.png System 1:
        // barline -> voltaStart -> notes -> repeatEnd -> trailing voltaStop -> barline -> voltaStart -> notes -> voltaStop -> repeatStart
        let syms = vec![
            mk("clef_G2", "."),
            EncodedSymbol::control("timeSignature/8"),
            mk("note_8", "E5"),
            mk("note_8", "D5"),
            mk("note_8", "E5"),
            EncodedSymbol::control("barline"),
            // Ending 1
            EncodedSymbol::control("voltaStart"),
            mk("note_4", "A4"),
            mk("note_8", "E5"),
            EncodedSymbol::control("repeatEnd"),
            EncodedSymbol::control("voltaStop"),
            EncodedSymbol::control("barline"),
            // Ending 2
            EncodedSymbol::control("voltaStart"),
            mk("note_4", "A4"),
            mk("note_8", "C5"),
            EncodedSymbol::control("voltaStop"),
            EncodedSymbol::control("repeatStart"),
            mk("note_4", "G4"),
            mk("note_8", "F4"),
            EncodedSymbol::control("repeatEnd"),
        ];
        let xml = generate_musicxml(&syms, "Fuer Elise Volta");
        assert!(xml.contains("<ending number=\"1\" type=\"start\"/>"));
        assert!(xml.contains("<ending number=\"1\" type=\"stop\"/>"));
        assert!(xml.contains("<ending number=\"2\" type=\"start\"/>"));
        assert!(xml.contains("<ending number=\"2\" type=\"stop\"/>"));
        assert_eq!(
            xml.matches("<ending number=\"1\" type=\"start\"/>").count(),
            1,
            "Ending 2 must be numbered 2, not 1!"
        );
    }

    #[test]
    fn splits_3_bar_system_without_interior_barlines_like_allegretto() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "_".into(),
            articulation: "_".into(),
            slur: "_".into(),
            position: pos.into(),
        };
        // 3 consecutive 4/4 measures with ZERO interior barlines (only 1 barline at end of system!)
        // and spurious note_24 sixteenths — must infer 4/4 (not 12/4!), fix rhythm, and restore all 3 bars!
        let mut syms = vec![
            mk("clef_G2", ".", "upper"),
            EncodedSymbol::control("chord"),
            mk("clef_F4", ".", "lower"),
            EncodedSymbol::control("timeSignature/4"),
        ];
        for _bar in 0..3 {
            for bass in ["C3", "C4"] {
                syms.push(mk("rest_24", "_", "upper"));
                syms.push(EncodedSymbol::control("chord"));
                syms.push(mk("note_2", bass, "lower"));
                for p in ["G4", "C5", "G4", "E5", "G4", "C5", "G4"] {
                    syms.push(mk("note_24", p, "upper"));
                }
            }
        }
        syms.push(EncodedSymbol::control("barline"));

        let xml = generate_musicxml(&syms, "Allegretto Missing Barlines");
        assert!(xml.contains("<beats>4</beats><beat-type>4</beat-type>"));
        assert!(!xml.contains("<time-modification>"));
        assert!(xml.contains("<measure number=\"1\">"));
        assert!(xml.contains("<measure number=\"2\">"));
        assert!(xml.contains("<measure number=\"3\">"));
        assert!(!xml.contains("<measure number=\"4\">"));
    }

    #[test]
    fn combines_visual_barlines_with_meter_and_embeds_tempo() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "_".into(),
            articulation: "_".into(),
            slur: "_".into(),
            position: pos.into(),
        };
        let mut syms = vec![
            mk("clef_G2", ".", "upper"),
            EncodedSymbol::control("chord"),
            mk("clef_F4", ".", "lower"),
            EncodedSymbol::control("timeSignature/4"),
        ];
        // 3 full 4/4 bars with ZERO homr barlines, guided by visual_bar_count = 3
        for _ in 0..3 {
            for bass in ["C3", "C4"] {
                syms.push(mk("note_4", "E5", "upper"));
                syms.push(EncodedSymbol::control("chord"));
                syms.push(mk("note_2", bass, "lower"));
                syms.push(mk("note_4", "G5", "upper"));
            }
        }
        let tempo = super::tempo::DetectedTempo {
            word: Some("Allegretto".into()),
            bpm: 140,
            beat_unit: "quarter",
            dotted: false,
            explicit_metronome: true,
        };
        let xml = super::musicxml::generate_musicxml_with_context(
            &syms,
            "Allegretto",
            Some(&tempo),
            &[3],
        );
        assert!(xml.contains("<beats>4</beats><beat-type>4</beat-type>"));
        assert!(xml.contains("<measure number=\"3\">"));
        assert!(xml.contains("<words font-weight=\"bold\">Allegretto</words>"));
        assert!(xml.contains("<per-minute>140</per-minute>"));
        assert!(xml.contains("<sound tempo=\"140\"/>"));
    }

    #[test]
    fn collapses_spurious_forward_gaps_on_missed_chord_like_takt11() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "empty".into(),
            articulation: "empty".into(),
            slur: "empty".into(),
            position: pos.into(),
        };
        // Reproduce Takt 10 (clean 4/4) + Takt 11 (missed `chord` tokens on Beat 3 & 4) + Takt 12 (clean 4/4):
        // In Takt 11, RH has 16 sixteenths (exact 4/4) and LH has half C3 + 8th D4 + 8th F4 + quarter G4 (exact 4/4),
        // yet missed `chord` tokens previously caused GroupClock to emit spurious `<forward>` gaps and halve G4!
        let mut syms = vec![
            mk("clef_G2", "nonote", "upper"),
            EncodedSymbol::control("chord"),
            mk("clef_F4", "nonote", "lower"),
            mk("timeSignature/4", "nonote", "upper"),
        ];
        // Measure 1 (Takt 10 - clean 4/4)
        syms.push(mk("note_2", "C5", "upper"));
        syms.push(EncodedSymbol::control("chord"));
        syms.push(mk("note_2", "C3", "lower"));
        syms.push(mk("note_2", "E5", "upper"));
        syms.push(EncodedSymbol::control("chord"));
        syms.push(mk("note_2", "C4", "lower"));
        syms.push(mk("barline", "nonote", "nonote"));
        // Measure 2 (Takt 11 - missed `chord` between D5/F4 and G5/G4)
        syms.extend([
            mk("rest_16", "nonote", "upper"),
            EncodedSymbol::control("chord"),
            mk("note_2", "C3", "lower"),
            mk("note_16", "B4", "upper"),
            mk("note_16", "D5", "upper"),
            mk("note_16", "B4", "upper"),
            mk("note_16", "G5", "upper"),
            mk("note_16", "B4", "upper"),
            mk("note_16", "D5", "upper"),
            mk("note_16", "B4", "upper"),
            mk("rest_16", "nonote", "upper"),
            EncodedSymbol::control("chord"),
            mk("note_8", "D4", "lower"),
            mk("note_16", "B4", "upper"),
            mk("note_16", "D5", "upper"),
            mk("note_8", "F4", "lower"), // <-- missed chord -> GroupClock advances +2!
            mk("note_16", "B4", "upper"),
            mk("note_16", "G5", "upper"),
            mk("note_4", "G4", "lower"), // <-- missed chord -> GroupClock advances +4!
            mk("note_16", "B4", "upper"),
            mk("note_16", "D5", "upper"),
            mk("note_16", "B4", "upper"),
            mk("barline", "nonote", "nonote"),
        ]);
        // Measure 3 (Takt 12 - clean 4/4)
        syms.push(mk("note_2", "C5", "upper"));
        syms.push(EncodedSymbol::control("chord"));
        syms.push(mk("note_2", "C3", "lower"));
        syms.push(mk("note_2", "G5", "upper"));
        syms.push(EncodedSymbol::control("chord"));
        syms.push(mk("note_2", "C4", "lower"));
        syms.push(mk("barline", "nonote", "nonote"));
        let xml = super::musicxml::generate_musicxml(&syms, "Takt 11 Test");
        assert!(
            !xml.contains("<forward>"),
            "Spurious <forward> gap should be collapsed when both hands fill 4/4:\n{xml}"
        );
        assert!(
            xml.contains("<backup><duration>16</duration></backup>"),
            "RH duration should pack cleanly to 16 ticks (4/4):\n{xml}"
        );
        assert!(
            xml.contains("<step>G</step><octave>4</octave></pitch><duration>4</duration><voice>5</voice><type>quarter</type>"),
            "Final bass G4 must remain a quarter note (not halved by spurious gap overflow):\n{xml}"
        );
    }

    #[test]
    fn grand_staff_bass_only_measure_emits_treble_rest_and_backup_first() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "empty".into(),
            articulation: "empty".into(),
            slur: "empty".into(),
            position: pos.into(),
        };
        let syms = vec![
            mk("clef_G2", "nonote", "upper"),
            mk("clef_F4", "nonote", "lower"),
            mk("time_4_4", "nonote", "upper"),
            mk("note_1", "C3", "lower"),
            mk("barline", "nonote", "nonote"),
        ];
        let xml = super::musicxml::generate_musicxml(&syms, "Bass Only Test");
        let rest_pos = xml
            .find("<rest measure=\"yes\"/>")
            .unwrap_or_else(|| panic!("Expected full-measure rest for empty treble staff:\n{xml}"));
        let backup_pos = xml
            .find("<backup><duration>4</duration></backup>")
            .unwrap_or_else(|| panic!("Expected <backup><duration>4</duration></backup> between treble rest and bass note:\n{xml}"));
        let bass_pos = xml
            .find("<step>C</step><octave>3</octave>")
            .unwrap_or_else(|| panic!("Expected bass C3 note in staff 2:\n{xml}"));
        assert!(
            rest_pos < backup_pos && backup_pos < bass_pos,
            "Expected Staff 1 rest -> <backup> -> Staff 2 note order:\n{xml}"
        );
    }

    #[test]
    fn pathetique_mvt2_measure3_polyphonic_rh_8ths_and_16ths_stay_synced() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "empty".into(),
            articulation: "empty".into(),
            slur: "empty".into(),
            position: pos.into(),
        };
        // 2/4 grand-staff measure (16 divisions => bar = 8 ticks)
        // RH Voice 1 (upper): dotted 8th + 16th + 8th + 8th = 1/2
        // RH Voice 2 (upper2): eight 16ths = 1/2 (with missed `chord` token on beat 2!)
        // LH (lower): two quarter notes = 1/2
        let syms = vec![
            mk("clef_G2", "nonote", "upper"),
            mk("clef_F4", "nonote", "lower"),
            mk("timeSignature/4", "nonote", "upper"),
            // Beat 1
            mk("note_8.", "C5", "upper"),
            mk("chord", "nonote", "nonote"),
            mk("note_16", "E4", "upper2"),
            mk("chord", "nonote", "nonote"),
            mk("note_4", "A3", "lower"),
            mk("note_16", "A4", "upper2"),
            mk("note_16", "E4", "upper2"),
            mk("note_16", "A4", "upper2"),
            mk("note_16", "B4", "upper"),
            // Beat 2 (missed `chord` token between upper note_8 and upper2 note_16!)
            mk("note_8", "C5", "upper"),
            mk("note_16", "E4", "upper2"),
            mk("chord", "nonote", "nonote"),
            mk("note_4", "E3", "lower"),
            mk("note_16", "A4", "upper2"),
            mk("note_8", "A4", "upper"),
            mk("note_16", "E4", "upper2"),
            mk("note_16", "A4", "upper2"),
            mk("barline", "nonote", "nonote"),
        ];
        let xml = super::musicxml::generate_musicxml(&syms, "Polyphonic RH Test");
        let measure_count = xml.matches("<measure number=").count();
        assert_eq!(
            measure_count, 1,
            "Polyphonic 2/4 bar with RH 8ths + 16ths must stay 1 measure (not split into {measure_count}):\n{xml}"
        );
        assert!(
            xml.contains("<backup>"),
            "Expected <backup> separating polyphonic voices/staves:\n{xml}"
        );
        assert!(
            xml.contains("<staff>1</staff>") && xml.contains("<staff>2</staff>"),
            "Expected both staves present in measure:\n{xml}"
        );
        // Verify Staff 1 Voice 1 contains the upper melody and Staff 1 Voice 2 contains 16th accompaniment
        assert!(
            xml.contains("<voice>1</voice>") && xml.contains("<voice>2</voice>"),
            "Expected Staff 1 separated into voice 1 and voice 2:\n{xml}"
        );
    }

    #[test]
    fn pathetique_mvt2_measure3_misread_quarters_over_16ths_repaired_to_single_bar_of_eighths() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "empty".into(),
            articulation: "empty".into(),
            slur: "empty".into(),
            position: pos.into(),
        };
        let mk_flat = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "flat".into(),
            articulation: "empty".into(),
            slur: "empty".into(),
            position: pos.into(),
        };
        // 2/4 grand-staff score (16 divisions => bar = 8 ticks)
        // Measure 1: clean 2/4 so meter inference selects 2/4
        // Measure 2: RH Voice 1 (upper) misread as 3 quarters + 1 eighth (14 ticks, excess = 6)
        //            RH Voice 2 (upper2) eight 16ths (8 ticks = exact 1 bar)
        //            LH (lower) half note (8 ticks = exact 1 bar)
        let syms = vec![
            mk("clef_G2", "nonote", "upper"),
            mk("clef_F4", "nonote", "lower"),
            mk("timeSignature/4", "nonote", "upper"),
            // Measure 1 (clean 2/4)
            mk("note_4", "C5", "upper"),
            mk("chord", "nonote", "nonote"),
            mk("note_2", "C3", "lower"),
            mk("note_4", "D5", "upper"),
            mk("barline", "nonote", "nonote"),
            // Measure 2 — Beat 1
            mk_flat("note_4", "E5", "upper"),
            mk("chord", "nonote", "nonote"),
            mk_flat("note_16", "A3", "upper2"),
            mk("chord", "nonote", "nonote"),
            mk_flat("note_2", "A2", "lower"),
            mk("note_16", "C4", "upper2"),
            mk("note_4", "D5", "upper"),
            mk("chord", "nonote", "nonote"),
            mk_flat("note_16", "E4", "upper2"),
            mk("note_16", "C4", "upper2"),
            // Measure 2 — Beat 2
            mk("note_4", "C5", "upper"),
            mk("chord", "nonote", "nonote"),
            mk_flat("note_16", "A3", "upper2"),
            mk("note_16", "C4", "upper2"),
            mk_flat("note_8", "B4", "upper"),
            mk("chord", "nonote", "nonote"),
            mk_flat("note_16", "E4", "upper2"),
            mk("note_16", "C4", "upper2"),
            mk("barline", "nonote", "nonote"),
        ];
        let xml = super::musicxml::generate_musicxml(&syms, "Polyphonic RH Multi-Note Halving");
        let measure_count = xml.matches("<measure number=").count();
        assert_eq!(
            measure_count, 2,
            "Measure with misread quarters over valid 1-bar concurrent voices must stay 1 measure (total 2, got {measure_count}):\n{xml}"
        );
        let m2 = xml
            .split("<measure number=\"2\">")
            .nth(1)
            .and_then(|s| s.split("</measure>").next())
            .unwrap_or("");
        assert!(
            !m2.contains("<type>quarter</type>"),
            "All 3 misread quarters in Measure 2 RH Voice 1 must be halved to eighths:\n{m2}"
        );
        assert_eq!(
            m2.matches("<type>eighth</type>").count(),
            4,
            "Expected 4 eighth notes in Measure 2 RH Voice 1:\n{m2}"
        );
        assert_eq!(
            m2.matches("<type>16th</type>").count(),
            8,
            "Expected 8 sixteenth notes in Measure 2 RH Voice 2:\n{m2}"
        );
        assert!(
            !m2.contains("<rest"),
            "No phantom rests should be emitted in Measure 2:\n{m2}"
        );
    }

    #[test]
    fn generates_synchronized_multipart_vocal_and_piano_musicxml() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "empty".into(),
            articulation: "empty".into(),
            slur: "empty".into(),
            position: pos.into(),
        };
        // Vocal part: System 0 omitted (Piano intro), System 1 has 2 measures of 4/4 melody
        let vocal_sys1 = vec![
            mk("clef_G2", "nonote", "upper"),
            mk("note_2", "E5", "upper"),
            mk("note_2", "F5", "upper"),
            mk("barline", "nonote", "nonote"),
            mk("note_1", "G5", "upper"),
            mk("barline", "nonote", "nonote"),
        ];
        // Piano part: System 0 has 1 measure of 4/4 intro, System 1 has 2 measures of 4/4 accompaniment
        let piano_sys0 = vec![
            mk("clef_G2", "nonote", "upper"),
            EncodedSymbol::control("chord"),
            mk("clef_F4", "nonote", "lower"),
            mk("timeSignature/4", "nonote", "upper"),
            mk("note_1", "C5", "upper"),
            EncodedSymbol::control("chord"),
            mk("note_1", "C3", "lower"),
            mk("barline", "nonote", "nonote"),
        ];
        let piano_sys1 = vec![
            mk("note_1", "E5", "upper"),
            EncodedSymbol::control("chord"),
            mk("note_1", "C3", "lower"),
            mk("barline", "nonote", "nonote"),
            mk("note_1", "G5", "upper"),
            EncodedSymbol::control("chord"),
            mk("note_1", "G2", "lower"),
            mk("barline", "nonote", "nonote"),
        ];
        let mp = vec![
            super::musicxml::MultiPartInput {
                is_grandstaff: false,
                systems: vec![
                    None,
                    Some(super::musicxml::PartSystemSlice {
                        symbols: vocal_sys1,
                        visual_bar_count: 2,
                    }),
                ],
            },
            super::musicxml::MultiPartInput {
                is_grandstaff: true,
                systems: vec![
                    Some(super::musicxml::PartSystemSlice {
                        symbols: piano_sys0,
                        visual_bar_count: 1,
                    }),
                    Some(super::musicxml::PartSystemSlice {
                        symbols: piano_sys1,
                        visual_bar_count: 2,
                    }),
                ],
            },
        ];
        let xml = super::musicxml::generate_multipart_musicxml(&mp, "Lied + Klavier", None);
        assert!(xml.contains("<part-name>Melodie</part-name>"), "Missing Melodie part:\n{xml}");
        assert!(xml.contains("<part-name>Klavier</part-name>"), "Missing Klavier part:\n{xml}");
        assert!(xml.contains("<part id=\"P1\">"), "Missing P1:\n{xml}");
        assert!(xml.contains("<part id=\"P2\">"), "Missing P2:\n{xml}");
        // Both parts must have identical measure counts (3 measures each: 1 intro rest + 2 bars)
        let p2_idx = xml.find("<part id=\"P2\">").unwrap();
        let p1_xml = &xml[..p2_idx];
        let p2_xml = &xml[p2_idx..];
        assert_eq!(p1_xml.matches("<measure ").count(), 3, "P1 should have 3 synced measures");
        assert_eq!(p2_xml.matches("<measure ").count(), 3, "P2 should have 3 synced measures");
        assert!(p1_xml.contains("<rest measure=\"yes\"/>"), "P1 Measure 1 should pad intro with whole-measure rest");
    }

    #[test]
    fn sanitizes_handwriting_micro_durations_and_2_2_meter() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "empty".into(),
            articulation: "empty".into(),
            slur: "empty".into(),
            position: pos.into(),
        };
        let mut syms = vec![
            mk("clef_G2", "nonote", "upper"),
            mk("timeSignature/2", "nonote", "upper"),
            mk("note_4", "E4", "upper"),
            mk("note_4", "E4", "upper"),
            mk("note_4", "F4", "upper"),
            mk("note_4", "G4", "upper"),
            mk("barline", "nonote", "nonote"),
            mk("note_4", "G4", "upper"),
            mk("note_4", "F4", "upper"),
            mk("note_64", "E4", "upper"),
            mk("note_128", "D4", "upper"),
            mk("barline", "nonote", "nonote"),
        ];
        super::musicxml::sanitize_handwriting_symbols(&mut syms);
        assert!(syms.iter().any(|s| s.rhythm == "timeSignature/4"));
        assert!(!syms.iter().any(|s| s.rhythm == "note_64" || s.rhythm == "note_128"));

        // Also ensure bogus handwritten /16 time-signature denominators snap cleanly to /4
        let mut syms16 = vec![mk("timeSignature/16", "nonote", "upper")];
        super::musicxml::sanitize_handwriting_symbols(&mut syms16);
        assert_eq!(syms16[0].rhythm, "timeSignature/4");
    }

    #[test]
    fn promotes_spurious_handwriting_grace_runs_and_quarter_graces() {
        let mk = |rhythm: &str, pitch: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "empty".into(),
            articulation: "empty".into(),
            slur: "empty".into(),
            position: "upper".into(),
        };
        let mut syms = vec![
            mk("note_4G", "F4"),  // impossible quarter grace -> promote to note_4
            mk("note_8G", "G4"),  // run of 2 consecutive graces -> promote to note_8
            mk("note_8G", "A4"),
            mk("note_4", "B4"),
            mk("note_16G", "C5"), // single genuine ornament grace -> keep!
            mk("note_4", "D5"),
        ];
        super::musicxml::sanitize_handwriting_symbols(&mut syms);
        assert_eq!(syms[0].rhythm, "note_4");
        assert_eq!(syms[1].rhythm, "note_8");
        assert_eq!(syms[2].rhythm, "note_8");
        assert_eq!(syms[4].rhythm, "note_16G");
    }

    #[test]
    fn handwriting_key_consensus_fixes_outlier_while_preserving_modulation() {
        let mk = |rhythm: &str, pitch: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "empty".into(),
            articulation: "empty".into(),
            slur: "empty".into(),
            position: "upper".into(),
        };
        // Systems 1-3: D major (+2), with System 1 misread as +1; Systems 4-5: genuine modulation to G major (+1)
        let syms = vec![
            mk("clef_G2", "."), mk("keySignature_1", "."), mk("timeSignature/4", "."),
            mk("note_4", "D4"), mk("note_4", "E4"), mk("note_4", "F#4"), mk("note_4", "G4"),
            EncodedSymbol::control("barline"), EncodedSymbol::control("newline"),
            mk("clef_G2", "."), mk("keySignature_2", "."),
            mk("note_4", "A4"), mk("note_4", "B4"), mk("note_4", "C#5"), mk("note_4", "D5"),
            EncodedSymbol::control("barline"), EncodedSymbol::control("newline"),
            mk("clef_G2", "."), mk("keySignature_2", "."),
            mk("note_4", "D5"), mk("note_4", "A4"), mk("note_4", "F#4"), mk("note_4", "D4"),
            EncodedSymbol::control("barline"), EncodedSymbol::control("newline"),
            mk("clef_G2", "."), mk("keySignature_1", "."), mk("timeSignature/4", "."),
            mk("note_4", "G4"), mk("note_4", "A4"), mk("note_4", "B4"), mk("note_4", "C5"),
            EncodedSymbol::control("barline"), EncodedSymbol::control("newline"),
            mk("clef_G2", "."), mk("keySignature_1", "."),
            mk("note_4", "D5"), mk("note_4", "C5"), mk("note_4", "B4"), mk("note_4", "G4"),
            EncodedSymbol::control("barline"),
        ];
        let xml = super::musicxml::generate_musicxml_with_mode(&syms, "Mod Test", None, &[], true);
        // System 1's outlier +1 should snap to +2, while Systems 4-5's modulation to +1 stays intact!
        let first_key = xml.find("<fifths>2</fifths>");
        let second_key = xml.find("<fifths>1</fifths>");
        assert!(first_key.is_some(), "System 1 outlier should be normalized to +2:\n{xml}");
        assert!(second_key.is_some(), "Systems 4-5 modulation to +1 must be preserved:\n{xml}");
        assert!(first_key.unwrap() < second_key.unwrap());
    }

    #[test]
    fn handwriting_suppresses_spurious_mid_system_clef_and_phantom_voltas() {
        let mk = |rhythm: &str, pitch: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "empty".into(),
            articulation: "empty".into(),
            slur: "empty".into(),
            position: "upper".into(),
        };
        let syms = vec![
            mk("clef_G2", "."),
            mk("timeSignature/4", "."),
            EncodedSymbol::control("voltaStart"), // phantom volta with zero repeats on page!
            mk("note_4", "C5"),
            mk("note_4", "B4"),
            mk("clef_F4", "."), // spurious mid-system bass clef flip!
            mk("note_4", "A4"),
            mk("note_4", "G4"),
            EncodedSymbol::control("barline"),
        ];
        let xml = super::musicxml::generate_musicxml_with_mode(&syms, "Clean Vocal", None, &[], true);
        assert!(!xml.contains("<sign>F</sign>"), "spurious mid-system F clef must be dropped");
        assert!(!xml.contains("<ending "), "phantom volta without repeats must be dropped");
    }

    #[test]
    fn converts_cross_barline_and_unclosed_same_pitch_slurs_to_ties() {
        let mk = |rhythm: &str, pitch: &str, slur: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "empty".into(),
            articulation: "empty".into(),
            slur: slur.into(),
            position: "upper".into(),
        };
        let syms = vec![
            mk("clef_G2", ".", "empty"),
            mk("timeSignature/4", ".", "empty"),
            mk("note_2", "C5", "empty"),
            // Priority 2: cross-barline tie where homr saw slurStart on note 1 but missed slurStop on note 2
            mk("note_2", "G4", "slurStart"),
            EncodedSymbol::control("barline"),
            mk("note_4", "G4", "empty"),
            mk("note_4", "E4", "empty"),
            // Priority 3: orphan slurStop between identical pitches E4 -> E4
            mk("note_4", "E4", "empty"),
            mk("note_4", "E4", "slurStop"),
            EncodedSymbol::control("barline"),
        ];
        let xml = super::musicxml::generate_musicxml_with_mode(&syms, "Tie Rescue", None, &[], false);
        let tie_starts = xml.matches("<tie type=\"start\"/>").count();
        let tie_stops = xml.matches("<tie type=\"stop\"/>").count();
        assert_eq!(tie_starts, 2, "Expected 2 rescued tie starts in XML:\n{xml}");
        assert_eq!(tie_stops, 2, "Expected 2 rescued tie stops in XML:\n{xml}");
    }

    #[test]
    fn preserves_initial_time_sig_before_mid_piece_meter_change_and_normalizes_common_time() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "empty".into(),
            articulation: "empty".into(),
            slur: "empty".into(),
            position: pos.into(),
        };
        let mut syms = vec![
            mk("clef_G2", ".", "upper"),
            mk("clef_F4", ".", "lower"),
            mk("timeSignature/c", ".", "upper"),
        ];
        // 2 bars of 4/4 eighth notes, no explicit bar1/bar2 meter change yet
        for _ in 0..8 {
            syms.push(mk("note_8", "B4", "upper"));
        }
        syms.push(EncodedSymbol::control("barline"));
        for _ in 0..8 {
            syms.push(mk("note_8", "A4", "upper"));
        }
        syms.push(EncodedSymbol::control("barline"));
        // Mid-piece meter change to 3/4
        syms.push(mk("timeSignature/4", ".", "upper"));
        syms.push(mk("note_4", "G4", "upper"));
        syms.push(mk("note_4", "E4", "upper"));
        syms.push(mk("note_4", "D4", "upper"));
        syms.push(EncodedSymbol::control("barline"));

        let xml = super::musicxml::generate_musicxml_with_mode(&syms, "Chopin C", None, &[], false);
        assert!(
            xml.contains("<measure number=\"1\">") && xml.contains("<beats>4</beats><beat-type>4</beat-type>"),
            "Expected initial 4/4 in measure 1:\n{xml}"
        );
        assert!(
            xml.contains("<beats>3</beats><beat-type>4</beat-type>"),
            "Expected mid-piece 3/4 change:\n{xml}"
        );
    }

    #[test]
    fn restores_missing_opening_time_sig_when_mid_piece_change_occurs() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "empty".into(),
            articulation: "empty".into(),
            slur: "empty".into(),
            position: pos.into(),
        };
        let syms = vec![
            mk("clef_G2", ".", "upper"),
            // Intentionally NO initial timeSignature token
            mk("note_4", "C5", "upper"),
            mk("note_4", "D5", "upper"),
            mk("note_4", "E5", "upper"),
            mk("note_4", "F5", "upper"),
            EncodedSymbol::control("barline"),
            mk("timeSignature/4", ".", "upper"),
            mk("note_4", "G5", "upper"),
            mk("note_4", "E5", "upper"),
            mk("note_4", "C5", "upper"),
            EncodedSymbol::control("barline"),
        ];
        let xml = super::musicxml::generate_musicxml_with_mode(&syms, "Missing Init TS", None, &[], false);
        let m1 = xml
            .split("<measure number=\"1\">")
            .nth(1)
            .and_then(|s| s.split("</measure>").next())
            .unwrap_or("");
        assert!(
            m1.contains("<time><beats>4</beats><beat-type>4</beat-type></time>"),
            "Measure 1 must keep opening 4/4 even with mid-piece 3/4 change:\n{m1}"
        );
    }

    #[test]
    fn fixes_spurious_grandstaff_bass_clef_variants_and_uses_visual_barlines() {
        let mk = |rhythm: &str, pitch: &str, pos: &str| EncodedSymbol {
            rhythm: rhythm.into(),
            pitch: pitch.into(),
            lift: "empty".into(),
            articulation: "empty".into(),
            slur: "empty".into(),
            position: pos.into(),
        };
        let syms = vec![
            mk("clef_G2", ".", "upper"),
            mk("clef_F3", ".", "lower"), // misread baritone F3 clef at start -> F4
            mk("timeSignature/4", ".", "upper"),
            mk("note_2", "E4", "upper"),
            mk("note_2", "E3", "lower"),
            EncodedSymbol::control("barline"),
            EncodedSymbol::control("newline"),
            mk("clef_G2", ".", "upper"),
            mk("clef_F5", ".", "lower"), // sub-bass F5 misread -> F4
            mk("note_2", "B4", "upper"),
            mk("clef_G2", ".", "lower"), // spurious mid-system bass flip before low E3 note
            mk("note_2", "E3", "lower"),
            EncodedSymbol::control("barline"),
        ];
        let xml = super::musicxml::generate_musicxml_with_mode(&syms, "Bass Recovery", None, &[], false);
        assert!(!xml.contains("<line>3</line>"), "clef_F3 must normalize to F4:\n{xml}");
        assert!(!xml.contains("<line>5</line>"), "clef_F5 must normalize to F4:\n{xml}");

        let boxes = super::compute_measure_boxes(
            &xml,
            &[[0.05, 0.1, 0.95, 0.4], [0.05, 0.5, 0.95, 0.8]],
            &[1, 1],
            &[0.18, 0.15],
            &[vec![0.92], vec![0.92]],
        );
        assert_eq!(boxes.len(), 2);
        assert!((boxes[0].x0 - 0.18).abs() < 1e-4, "Measure 1 should start after header_end_x");
        assert!((boxes[0].x1 - 0.92).abs() < 1e-4, "Measure 1 should end at visual barline x");
    }
}
