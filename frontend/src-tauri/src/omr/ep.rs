use ort::execution_providers::CPUExecutionProvider;
use ort::session::{builder::GraphOptimizationLevel, Session};
use std::path::Path;

#[cfg(target_vendor = "apple")]
use ort::execution_providers::coreml::{
    CoreMLComputeUnits, CoreMLExecutionProvider, CoreMLModelFormat,
};

#[cfg(not(target_vendor = "apple"))]
use ort::execution_providers::xnnpack::XNNPACKExecutionProvider;
#[cfg(not(target_vendor = "apple"))]
use std::num::NonZeroUsize;

/// Builds a hardware-accelerated ONNX Runtime session using zero-quality-loss
/// execution providers with automatic graceful fallback to CPU:
/// - Apple (iOS / macOS / Apple Silicon): CoreML (`MLProgram`, `All` compute units) -> CPU
/// - Android / Desktop (ARM64 / x86_64): XNNPACK (FP32 SIMD) -> CPU
pub fn build_accelerated_session(
    model_path: &Path,
    threads: usize,
    label: &str,
) -> Result<Session, String> {
    let eff_threads = threads.max(1);

    #[cfg(target_vendor = "apple")]
    {
        let sess = Session::builder()
            .map_err(|e| format!("{label} Session-Builder Fehler: {e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("{label} Optimierung Fehler: {e}"))?
            .with_intra_threads(eff_threads)
            .map_err(|e| format!("{label} Thread Fehler: {e}"))?
            .with_inter_threads(1)
            .map_err(|e| format!("{label} Inter-Thread Fehler: {e}"))?
            .with_execution_providers([
                CoreMLExecutionProvider::default()
                    .with_subgraphs(true)
                    .with_compute_units(CoreMLComputeUnits::All)
                    .with_model_format(CoreMLModelFormat::MLProgram)
                    .build(),
                CPUExecutionProvider::default().build(),
            ])
            .map_err(|e| format!("{label} Execution-Provider Fehler: {e}"))?
            .commit_from_file(model_path)
            .map_err(|e| format!("{label} Modell konnte nicht geladen werden: {e}"))?;
        Ok(sess)
    }

    #[cfg(not(target_vendor = "apple"))]
    {
        let ep_threads = NonZeroUsize::new(eff_threads).expect("eff_threads >= 1");
        let sess = Session::builder()
            .map_err(|e| format!("{label} Session-Builder Fehler: {e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("{label} Optimierung Fehler: {e}"))?
            .with_intra_op_spinning(false)
            .map_err(|e| format!("{label} Spinning Fehler: {e}"))?
            .with_intra_threads(eff_threads)
            .map_err(|e| format!("{label} Thread Fehler: {e}"))?
            .with_inter_threads(1)
            .map_err(|e| format!("{label} Inter-Thread Fehler: {e}"))?
            .with_execution_providers([
                XNNPACKExecutionProvider::default()
                    .with_intra_op_num_threads(ep_threads)
                    .build(),
                CPUExecutionProvider::default().build(),
            ])
            .map_err(|e| format!("{label} Execution-Provider Fehler: {e}"))?
            .commit_from_file(model_path)
            .map_err(|e| format!("{label} Modell konnte nicht geladen werden: {e}"))?;
        Ok(sess)
    }
}
