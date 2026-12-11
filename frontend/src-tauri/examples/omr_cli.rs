use musiscan_lib::omr::{self, models::HomrModelPaths};
use std::env;
use std::fs;
use std::path::PathBuf;
use std::time::Instant;

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 4 {
        eprintln!(
            "Usage: omr_cli <image_path> <out_xml_path> <mode: hybrid|handwriting> [debug_dir]"
        );
        std::process::exit(2);
    }
    let img_path = PathBuf::from(&args[1]);
    let out_xml = PathBuf::from(&args[2]);
    let handwriting = args[3] == "handwriting";
    let debug_dir = args.get(4).map(PathBuf::from);

    let base_homr = env::var("HOMR_MODELS_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../backend/.venv/Lib/site-packages/homr")
        });
    let model_paths = HomrModelPaths {
        segnet: base_homr
            .join("segmentation")
            .join(format!("{}.onnx", omr::models::SEGNET_STEM)),
        encoder: base_homr
            .join("transformer")
            .join(format!("{}.onnx", omr::models::ENCODER_STEM)),
        decoder: base_homr
            .join("transformer")
            .join(format!("{}.onnx", omr::models::DECODER_STEM)),
    };
    if !model_paths.all_exist() {
        eprintln!("Models not found: {:?}", model_paths);
        std::process::exit(1);
    }

    ort::init()
        .with_name("musiscan_cli")
        .commit()
        .expect("Failed to init ORT");

    let raw_bytes = fs::read(&img_path).expect("Failed to read image");

    if let Some(ref ddir) = debug_dir {
        let _ = fs::create_dir_all(ddir);
        if let Ok((clean, tele)) =
            omr::preprocess::preprocess_sheet_to_gray_with_mode(&raw_bytes, handwriting)
        {
            let _ = clean.save(ddir.join("01_preprocessed.png"));
            let scaled = omr::segnet::normalize_page_scale_for_mode(&clean, handwriting);
            eprintln!(
                "[DEBUG] preprocess: {}x{}, shadow_norm={}, scaled: {}x{}",
                tele.width,
                tele.height,
                tele.shadow_normalized,
                scaled.width(),
                scaled.height()
            );
            let _ = scaled.save(ddir.join("02_scaled.png"));
            if let Ok(masks) = omr::segnet::run_segnet(&model_paths.segnet, &scaled, 4, |_, _| {}) {
                if let Ok(ex) = omr::segnet::extract_systems_from_segnet_with_mode(
                    &scaled,
                    &masks,
                    handwriting,
                ) {
                    eprintln!("[DEBUG] extracted {} systems:", ex.systems.len());
                    for (i, sys) in ex.systems.iter().enumerate() {
                        eprintln!(
                            "  sys[{i}]: group={} slot={} grand={} vbars={} bbox={:?}",
                            sys.system_group,
                            sys.part_slot,
                            sys.is_grandstaff,
                            sys.visual_bar_count,
                            sys.bbox
                        );
                        let _ = sys
                            .canvas_gray
                            .save(ddir.join(format!("03_sys_{i:02}_g{}_s{}.png", sys.system_group, sys.part_slot)));
                    }
                }
            }
        }
    }

    let t0 = Instant::now();
    let res = omr::run_native_onnx_pipeline_with_mode(
        &raw_bytes,
        &model_paths,
        handwriting,
        |p| {
            if p.stage.as_deref() == Some("decode") && p.active_system == Some(0) {
                if let Some(ref syss) = p.systems {
                    eprintln!("[PIPELINE] {} systems detected", syss.len());
                }
            }
        },
    );
    let dt = t0.elapsed().as_secs_f32();
    match res {
        Ok((xml, shadow)) => {
            if let Some(parent) = out_xml.parent() {
                let _ = fs::create_dir_all(parent);
            }
            fs::write(&out_xml, &xml).expect("Failed to write MusicXML");
            println!("OK time={dt:.2}s shadow={shadow} bytes={}", xml.len());
        }
        Err(e) => {
            eprintln!("ERR time={dt:.2}s: {e}");
            std::process::exit(1);
        }
    }
}
