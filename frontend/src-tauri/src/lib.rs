pub mod omr;

use omr::{NativeCapabilities, NativeRecognizeResult};
use tauri::{AppHandle, Manager};

#[tauri::command]
fn get_native_capabilities(app: AppHandle) -> NativeCapabilities {
    let data_dir = app
        .path()
        .app_data_dir()
        .or_else(|_| app.path().app_cache_dir())
        .ok();
    omr::detect_capabilities_with_dir(data_dir.as_deref())
}

#[tauri::command]
async fn recognize_native_image(
    app: AppHandle,
    image_base64: String,
    engine: String,
) -> Result<NativeRecognizeResult, String> {
    // Run CPU-intensive preprocessing & ONNX OMR off the main UI thread
    tauri::async_runtime::spawn_blocking(move || {
        omr::recognize_image_native(&app, &image_base64, &engine)
    })
    .await
    .map_err(|e| format!("Interner Thread-Fehler: {e}"))?
}

#[tauri::command]
fn get_native_model_status(app: AppHandle) -> Result<omr::models::NativeModelStatus, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .or_else(|_| app.path().app_cache_dir())
        .map_err(|e| format!("App-Speicherordner nicht verfügbar: {e}"))?;
    Ok(omr::models::inspect_model_status(&data_dir))
}

#[tauri::command]
async fn download_native_models(
    app: AppHandle,
    mode: String,
) -> Result<omr::models::NativeModelStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Emitter;
        let data_dir = app
            .path()
            .app_data_dir()
            .or_else(|_| app.path().app_cache_dir())
            .map_err(|e| format!("App-Speicherordner nicht verfügbar: {e}"))?;
        let emit_cb = |pct: u8, msg: String| {
            let _ = app.emit("omr-progress", omr::OmrProgressPayload::simple(pct, msg));
        };
        if mode == "handwriting" {
            omr::models::download_handwriting_v6_strict(&data_dir, emit_cb)?;
        } else {
            omr::models::ensure_models_downloaded(&data_dir, emit_cb)?;
        }
        Ok(omr::models::inspect_model_status(&data_dir))
    })
    .await
    .map_err(|e| format!("Interner Thread-Fehler: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_native_capabilities,
            recognize_native_image,
            get_native_model_status,
            download_native_models
        ])
        .run(tauri::generate_context!())
        .expect("Fehler beim Starten von MusiScan (Tauri 2.0)");
}
