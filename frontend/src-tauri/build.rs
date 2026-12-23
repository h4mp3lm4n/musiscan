fn main() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "ios" {
        println!("cargo:rerun-if-env-changed=ORT_IOS_LIB_DIR");
        if let Ok(ort_lib_dir) = std::env::var("ORT_IOS_LIB_DIR") {
            if !ort_lib_dir.trim().is_empty() {
                println!("cargo:rustc-link-search=native={ort_lib_dir}");
                println!("cargo:rustc-link-lib=static:-bundle=onnxruntime");
            }
        }
        println!("cargo:rustc-link-lib=c++");
        println!("cargo:rustc-link-lib=z");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=Accelerate");
        println!("cargo:rustc-link-lib=framework=CoreML");
    }

    tauri_build::build()
}
