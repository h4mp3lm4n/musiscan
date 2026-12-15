use image::GrayImage;
use ndarray::{Array1, Array2, Array3, Array4};
use ort::session::{builder::GraphOptimizationLevel, Session, SessionInputValue, SessionInputs};
use ort::value::{DynValue, Tensor};
use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use super::segnet::{TR_OMR_HEIGHT, TR_OMR_WIDTH};
use super::vocab::{is_lower_position, EncodedSymbol, Vocabulary};

static TRANSFORMER_CACHE: OnceLock<Mutex<Option<(PathBuf, PathBuf, HomrTransformer)>>> =
    OnceLock::new();

const MAX_SEQ_LEN: usize = 608;
const BOS_TOKEN: i64 = 1;
const EOS_TOKEN: i64 = 2;
const NONOTE_TOKEN: i64 = 0;
const NUM_KV_CACHES: usize = 32;

const NORM_MEAN: f32 = 0.7931;
const NORM_STD: f32 = 0.1738;

pub struct HomrTransformer {
    encoder: Session,
    decoder: Session,
    vocab: Vocabulary,
}

impl HomrTransformer {
    pub fn load(encoder_path: &Path, decoder_path: &Path, threads: usize) -> Result<Self, String> {
        let encoder = Session::builder()
            .map_err(|e| format!("Encoder Session-Builder Fehler: {e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("Encoder Optimierung Fehler: {e}"))?
            .with_intra_threads(threads)
            .map_err(|e| format!("Encoder Thread Fehler: {e}"))?
            .with_inter_threads(1)
            .map_err(|e| format!("Encoder Inter-Thread Fehler: {e}"))?
            .commit_from_file(encoder_path)
            .map_err(|e| format!("Encoder Modell konnte nicht geladen werden: {e}"))?;

        let decoder = Session::builder()
            .map_err(|e| format!("Decoder Session-Builder Fehler: {e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("Decoder Optimierung Fehler: {e}"))?
            .with_intra_threads(threads)
            .map_err(|e| format!("Decoder Thread Fehler: {e}"))?
            .with_inter_threads(1)
            .map_err(|e| format!("Decoder Inter-Thread Fehler: {e}"))?
            .commit_from_file(decoder_path)
            .map_err(|e| format!("Decoder Modell konnte nicht geladen werden: {e}"))?;

        Ok(Self {
            encoder,
            decoder,
            vocab: Vocabulary::build(),
        })
    }

    pub fn with_cached<T, F>(
        encoder_path: &Path,
        decoder_path: &Path,
        threads: usize,
        f: F,
    ) -> Result<T, String>
    where
        F: FnOnce(&mut HomrTransformer) -> Result<T, String>,
    {
        let cache = TRANSFORMER_CACHE.get_or_init(|| Mutex::new(None));
        let mut guard = cache
            .lock()
            .map_err(|_| "Transformer Session-Cache Lock Fehler".to_string())?;
        let need_load = match guard.as_ref() {
            Some((ep, dp, _)) => ep.as_path() != encoder_path || dp.as_path() != decoder_path,
            None => true,
        };
        if need_load {
            let loaded = Self::load(encoder_path, decoder_path, threads)?;
            *guard = Some((encoder_path.to_path_buf(), decoder_path.to_path_buf(), loaded));
        }
        let tr = &mut guard.as_mut().expect("transformer cached").2;
        f(tr)
    }

    /// Runs homr Encoder + KV-cached Autoregressive Decoder on a 1280x256 grayscale system canvas.
    pub fn predict_system(
        &mut self,
        canvas: &GrayImage,
        is_grandstaff: bool,
    ) -> Result<Vec<EncodedSymbol>, String> {
        let (syms, _conf) =
            self.predict_system_with_confidence(canvas, is_grandstaff, None, false)?;
        Ok(syms)
    }

    /// Confidence-aware & clef-guided variant of `predict_system`:
    /// - Returns `(decoded_symbols, mean_token_confidence)` in `0.0..=1.0` directly from the
    ///   decoder logits (zero extra ONNX runs!).
    /// - When `clef_hint` is `Some(target_clef)` on a single-staff system (e.g. `"clef_G2"` for
    ///   a clefless continuation line or right half of a split wide system), guides step 0 to
    ///   `target_clef` (unconditionally when `force_clef == true`, or when `r_prob < 0.92` otherwise)
    ///   so the autoregressive KV-cache decodes all subsequent pitches in the true clef!
    pub fn predict_system_with_confidence(
        &mut self,
        canvas: &GrayImage,
        is_grandstaff: bool,
        clef_hint: Option<&str>,
        force_clef: bool,
    ) -> Result<(Vec<EncodedSymbol>, f32), String> {
        let hint_r_id: Option<usize> = if !is_grandstaff {
            clef_hint.and_then(|c| self.vocab.rhythm.iter().position(|r| r == c))
        } else {
            None
        };
        let h = TR_OMR_HEIGHT as usize;
        let w = TR_OMR_WIDTH as usize;

        // 1. Normalize grayscale image exactly like homr/transformer/staff2score.py:
        //    (pixel / 255.0 - 0.7931) / 0.1738
        let mut enc_in = Array4::<f32>::zeros((1, 1, h, w));
        for y in 0..h {
            for x in 0..w {
                let px = canvas.get_pixel(x as u32, y as u32)[0] as f32 / 255.0;
                enc_in[[0, 0, y, x]] = (px - NORM_MEAN) / NORM_STD;
            }
        }

        // 2. Run Encoder -> context [1, 1280, 512]
        let enc_tensor = Tensor::from_array(enc_in)
            .map_err(|e| format!("Encoder Input-Tensor Fehler: {e}"))?;
        let enc_out = self
            .encoder
            .run(ort::inputs!["input" => enc_tensor])
            .map_err(|e| format!("Encoder Inferenz fehlgeschlagen: {e}"))?;

        let ctx_view = enc_out[0]
            .try_extract_array::<f32>()
            .map_err(|e| format!("Encoder Context-Extraktion fehlgeschlagen: {e}"))?;
        let ctx_shape = ctx_view.shape().to_vec();
        let seq_enc = ctx_shape.get(1).copied().unwrap_or(1280);
        let dim_enc = ctx_shape.get(2).copied().unwrap_or(512);

        // Full context for step 0 ([1, 1280, 512]), and 1-token dummy context for step > 0 ([1, 1, 512])
        let full_context_data: Vec<f32> = ctx_view.iter().copied().collect();
        let tiny_context_data: Vec<f32> = full_context_data
            .iter()
            .take(dim_enc)
            .copied()
            .collect();
        let full_context = Array3::from_shape_vec((1, seq_enc, dim_enc), full_context_data)
            .map_err(|e| format!("Context Shape Fehler: {e}"))?;
        let tiny_context = Array3::from_shape_vec((1, 1, dim_enc), tiny_context_data)
            .map_err(|e| format!("Tiny Context Shape Fehler: {e}"))?;
        drop(enc_out);

        // 3. Autoregressive KV-cached Decoder loop
        let mut cur_rhythm: i64 = BOS_TOKEN;
        let mut cur_pitch: i64 = NONOTE_TOKEN;
        let mut cur_lift: i64 = NONOTE_TOKEN;
        let mut cur_articulation: i64 = NONOTE_TOKEN;
        let mut cur_slur: i64 = NONOTE_TOKEN;

        // Initial empty KV caches: [1, 8, 0, 64] f32
        // Note: Must use ndarray::Array4::zeros (not raw (Vec, Vec)) because ort's ToShape
        // rejects 0-sized dimensions whereas OwnedTensorArrayData for ndarray::Array allows 0!
        let mut caches: Vec<DynValue> = Vec::with_capacity(NUM_KV_CACHES);
        for _ in 0..NUM_KV_CACHES {
            let empty_cache = Tensor::from_array(Array4::<f32>::zeros((1, 8, 0, 64)))
                .map_err(|e| format!("KV-Cache Init Fehler: {e}"))?;
            caches.push(empty_cache.into_dyn());
        }

        let mut decoded: Vec<EncodedSymbol> = Vec::new();
        let mut token_sigs: Vec<(usize, usize, usize)> = Vec::new();
        let mut prob_sum: f64 = 0.0;
        let mut prob_cnt: usize = 0;

        for step in 0..MAX_SEQ_LEN {
            let mut feed: Vec<(Cow<'static, str>, SessionInputValue<'_>)> =
                Vec::with_capacity(7 + NUM_KV_CACHES);

            let t_rhythms = Tensor::from_array(
                Array2::from_shape_vec((1, 1), vec![cur_rhythm]).unwrap(),
            )
            .map_err(|e| format!("Decoder rhythms Tensor Fehler: {e}"))?;
            let t_pitchs = Tensor::from_array(
                Array2::from_shape_vec((1, 1), vec![cur_pitch]).unwrap(),
            )
            .map_err(|e| format!("Decoder pitchs Tensor Fehler: {e}"))?;
            let t_lifts =
                Tensor::from_array(Array2::from_shape_vec((1, 1), vec![cur_lift]).unwrap())
                    .map_err(|e| format!("Decoder lifts Tensor Fehler: {e}"))?;
            let t_art = Tensor::from_array(
                Array2::from_shape_vec((1, 1), vec![cur_articulation]).unwrap(),
            )
            .map_err(|e| format!("Decoder articulations Tensor Fehler: {e}"))?;
            let t_slurs =
                Tensor::from_array(Array2::from_shape_vec((1, 1), vec![cur_slur]).unwrap())
                    .map_err(|e| format!("Decoder slurs Tensor Fehler: {e}"))?;
            let t_cache_len = Tensor::from_array(Array1::from_vec(vec![step as i64]))
                .map_err(|e| format!("Decoder cache_len Tensor Fehler: {e}"))?;

            let t_context = if step == 0 {
                Tensor::from_array(full_context.clone())
                    .map_err(|e| format!("Decoder context Tensor Fehler: {e}"))?
            } else {
                Tensor::from_array(tiny_context.clone())
                    .map_err(|e| format!("Decoder tiny context Tensor Fehler: {e}"))?
            };

            feed.push((Cow::Borrowed("rhythms"), t_rhythms.into()));
            feed.push((Cow::Borrowed("pitchs"), t_pitchs.into()));
            feed.push((Cow::Borrowed("lifts"), t_lifts.into()));
            feed.push((Cow::Borrowed("articulations"), t_art.into()));
            feed.push((Cow::Borrowed("slurs"), t_slurs.into()));
            feed.push((Cow::Borrowed("context"), t_context.into()));
            feed.push((Cow::Borrowed("cache_len"), t_cache_len.into()));

            for (ci, cache_val) in caches.iter().enumerate() {
                feed.push((Cow::Owned(format!("cache_in{ci}")), cache_val.into()));
            }

            let mut outputs = self
                .decoder
                .run(SessionInputs::from(feed))
                .map_err(|e| format!("Decoder Schritt {step} fehlgeschlagen: {e}"))?;

            let (mut r_id, r_prob) = argmax_and_prob_last_dim(&outputs, "out_rhythms")?;
            if step == 0 {
                if let Some(target_r) = hint_r_id {
                    let pred_is_clef = self
                        .vocab
                        .rhythm
                        .get(r_id)
                        .map(|s| s.starts_with("clef_"))
                        .unwrap_or(false);
                    // Guide step 0 to the page's established clef unconditionally on clefless
                    // continuation lines (`force_clef`), or when prediction is uncertain!
                    if r_id != target_r && (force_clef || !pred_is_clef || r_prob < 0.92) {
                        r_id = target_r;
                    }
                }
            }
            if r_id as i64 == EOS_TOKEN {
                break;
            }
            let (p_id, p_prob) = argmax_and_prob_last_dim(&outputs, "out_pitchs")?;
            let l_id = argmax_last_dim(&outputs, "out_lifts")?;
            let pos_id = argmax_last_dim(&outputs, "out_positions")?;
            let a_id = argmax_last_dim(&outputs, "out_articulations")?;
            let s_id = argmax_last_dim(&outputs, "out_slurs")?;

            // Move cache_out0..31 to become cache_in0..31 for next step
            let mut next_caches: Vec<DynValue> = Vec::with_capacity(NUM_KV_CACHES);
            for ci in 0..NUM_KV_CACHES {
                let name = format!("cache_out{ci}");
                let val = outputs
                    .remove(&name)
                    .ok_or_else(|| format!("Decoder Output {name} fehlt"))?;
                next_caches.push(val);
            }
            caches = next_caches;

            cur_rhythm = r_id as i64;
            cur_pitch = p_id as i64;
            cur_lift = l_id as i64;
            cur_articulation = a_id as i64;
            cur_slur = s_id as i64;

            let sym = self.vocab.decode(r_id, p_id, l_id, pos_id, a_id, s_id);
            if sym.rhythm != "PAD" && sym.rhythm != "BOS" && sym.rhythm != "EOS" {
                let step_prob = if sym.rhythm.starts_with("note") {
                    (r_prob as f64) * 0.55 + (p_prob as f64) * 0.45
                } else {
                    r_prob as f64
                };
                prob_sum += step_prob;
                prob_cnt += 1;
                decoded.push(sym);
                token_sigs.push((r_id, p_id, pos_id));

                // Repetition-loop breaker (critical for noisy handwritten ink smudges):
                // if the exact same 1..=4 token motif repeats >= 12 consecutive times,
                // trim the runaway hallucinated tail cleanly and stop early!
                if let Some(trim_len) = detect_runaway_loop(&token_sigs) {
                    decoded.truncate(decoded.len().saturating_sub(trim_len));
                    break;
                }
            }
        }

        // Exact homr behavior: for single-staff systems, discard spurious lower-staff predictions
        if !is_grandstaff {
            decoded.retain(|s| !is_lower_position(&s.position));
        }

        let mean_conf = if prob_cnt > 0 {
            (prob_sum / prob_cnt as f64) as f32
        } else {
            0.0
        };
        Ok((decoded, mean_conf))
    }
}

fn argmax_and_prob_last_dim(
    outputs: &ort::session::SessionOutputs<'_>,
    name: &str,
) -> Result<(usize, f32), String> {
    let val = outputs
        .get(name)
        .ok_or_else(|| format!("Decoder Output '{name}' fehlt"))?;
    let arr = val
        .try_extract_array::<f32>()
        .map_err(|e| format!("Output '{name}' Extraktion fehlgeschlagen: {e}"))?;
    let mut best_idx = 0usize;
    let mut best_val = f32::NEG_INFINITY;
    for (idx, &v) in arr.iter().enumerate() {
        if v > best_val {
            best_val = v;
            best_idx = idx;
        }
    }
    let mut exp_sum = 0.0f64;
    for &v in arr.iter() {
        exp_sum += ((v - best_val) as f64).exp();
    }
    let prob = if exp_sum > 0.0 {
        (1.0 / exp_sum) as f32
    } else {
        0.0
    };
    Ok((best_idx, prob))
}

fn argmax_last_dim(outputs: &ort::session::SessionOutputs<'_>, name: &str) -> Result<usize, String> {
    let val = outputs
        .get(name)
        .ok_or_else(|| format!("Decoder Output '{name}' fehlt"))?;
    let arr = val
        .try_extract_array::<f32>()
        .map_err(|e| format!("Output '{name}' Extraktion fehlgeschlagen: {e}"))?;
    let mut best_idx = 0usize;
    let mut best_val = f32::NEG_INFINITY;
    for (idx, &v) in arr.iter().enumerate() {
        if v > best_val {
            best_val = v;
            best_idx = idx;
        }
    }
    Ok(best_idx)
}

/// Detects autoregressive repetition loops (period 1..=4 repeating >= 12 times in a row)
/// and returns how many trailing hallucinated tokens to trim back (keeping the first 2 motifs).
fn detect_runaway_loop(sigs: &[(usize, usize, usize)]) -> Option<usize> {
    let n = sigs.len();
    for period in 1..=4usize {
        let min_reps = if period == 1 { 14 } else { 12 };
        let needed = period * min_reps;
        if n < needed {
            continue;
        }
        let tail = &sigs[n - needed..];
        let motif = &tail[0..period];
        let mut all_match = true;
        for r in 1..min_reps {
            if &tail[r * period..(r + 1) * period] != motif {
                all_match = false;
                break;
            }
        }
        if all_match {
            return Some(period * (min_reps - 2));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_kv_cache_tensor_accepts_zero_seq_len() {
        let t = Tensor::from_array(Array4::<f32>::zeros((1, 8, 0, 64)))
            .expect("empty KV cache tensor with dim=0 must succeed");
        let _dyn = t.into_dyn();
    }
}
