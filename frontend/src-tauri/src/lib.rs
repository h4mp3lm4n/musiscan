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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_native_capabilities,
            recognize_native_image
        ])
        .run(tauri::generate_context!())
        .expect("Fehler beim Starten von MusiScan (Tauri 2.0)");
}
