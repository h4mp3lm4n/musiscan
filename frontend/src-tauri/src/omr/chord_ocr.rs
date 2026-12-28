use image::{imageops::FilterType, GrayImage};
use ndarray::Array4;
use ort::session::Session;
use ort::value::Tensor;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use super::MeasureBox;

static CHORD_OCR_CACHE: OnceLock<Mutex<Option<(PathBuf, ChordOcrRecognizer)>>> = OnceLock::new();

const DEFAULT_TARGET_H: u32 = 64;
const DEFAULT_CHARS: &[&str] = &[
    "<blank>", " ", "A", "B", "C", "D", "E", "F", "G", "#", "b", "m", "a", "j", "i", "n", "u", "g",
    "d", "s", "o", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "/", "+", "-", "(", ")",
    "Δ", "°", "ø", "♯", "♭",
];

#[derive(Debug, Clone, Deserialize)]
struct ChordVocabFile {
    i2c: Vec<String>,
    #[serde(default = "default_target_h")]
    target_h: u32,
}

fn default_target_h() -> u32 {
    DEFAULT_TARGET_H
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ParsedRustChord {
    pub root_step: char,
    pub root_alter: i8,
    pub kind: &'static str,
    pub kind_text: String,
    pub bass_step: Option<char>,
    pub bass_alter: i8,
    pub degrees: Vec<(i8, i8, &'static str)>, // (value, alter, type: "add"|"alter"|"subtract")
    pub raw_display: String,
}

#[derive(Debug, Clone)]
pub struct DetectedChord {
    pub measure_number: usize,
    pub beat_offset: f32,
    pub chord: ParsedRustChord,
}

pub struct ChordOcrRecognizer {
    session: Session,
    i2c: Vec<String>,
    target_h: u32,
}

impl ChordOcrRecognizer {
    pub fn load(model_path: &Path, vocab_path: Option<&Path>, threads: usize) -> Result<Self, String> {
        let session = super::ep::build_accelerated_session(model_path, threads, "ChordOCR")?;
        let (i2c, target_h) = match vocab_path.filter(|p| p.exists()) {
            Some(vp) => {
                let raw = fs::read_to_string(vp)
                    .map_err(|e| format!("ChordOCR Vocab konnte nicht gelesen werden: {e}"))?;
                let parsed: ChordVocabFile = serde_json::from_str(&raw)
                    .map_err(|e| format!("ChordOCR Vocab JSON Fehler: {e}"))?;
                (parsed.i2c, parsed.target_h.clamp(32, 128))
            }
            None => (
                DEFAULT_CHARS.iter().map(|s| (*s).to_string()).collect(),
                DEFAULT_TARGET_H,
            ),
        };
        Ok(Self {
            session,
            i2c,
            target_h,
        })
    }

    pub fn with_cached<T, F>(
        model_path: &Path,
        vocab_path: Option<&Path>,
        threads: usize,
        f: F,
    ) -> Result<T, String>
    where
        F: FnOnce(&mut ChordOcrRecognizer) -> Result<T, String>,
    {
        let cache = CHORD_OCR_CACHE.get_or_init(|| Mutex::new(None));
        let mut guard = cache
            .lock()
            .map_err(|_| "ChordOCR Session-Cache Lock Fehler".to_string())?;
        let need_load = match guard.as_ref() {
            Some((p, _)) => p.as_path() != model_path,
            None => true,
        };
        if need_load {
            let rec = Self::load(model_path, vocab_path, threads)?;
            *guard = Some((model_path.to_path_buf(), rec));
        }
        let rec = &mut guard.as_mut().expect("chord_ocr cached").1;
        f(rec)
    }

    pub fn recognize_crop(&mut self, crop: &GrayImage) -> Result<String, String> {
        if crop.width() < 6 || crop.height() < 6 {
            return Ok(String::new());
        }
        let th = self.target_h;
        let aspect = crop.width() as f32 / crop.height().max(1) as f32;
        let scaled_w = ((aspect * th as f32).round() as u32).clamp(32, 1024);
        let padded_w = (((scaled_w + 7) / 4) * 4).clamp(32, 1024);

        let resized = image::imageops::resize(crop, scaled_w, th, FilterType::Triangle);
        let mut input = Array4::<f32>::zeros((1, 1, th as usize, padded_w as usize));
        for y in 0..th {
            for x in 0..scaled_w {
                let px = resized.get_pixel(x, y)[0] as f32;
                input[[0, 0, y as usize, x as usize]] = (255.0 - px) / 255.0;
            }
        }

        let input_tensor = Tensor::from_array(input)
            .map_err(|e| format!("ChordOCR Input-Tensor Fehler: {e}"))?;
        let outputs = self
            .session
            .run(ort::inputs!["input" => input_tensor])
            .map_err(|e| format!("ChordOCR Inferenz Fehler: {e}"))?;
        let (_shape, data) = outputs["logits"]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("ChordOCR Output-Tensor Fehler: {e}"))?;
        let shape = outputs["logits"].shape();
        let time_steps = shape.first().copied().unwrap_or(0) as usize;
        let vocab_size = shape.get(2).copied().unwrap_or(self.i2c.len() as i64) as usize;
        Ok(ctc_greedy_decode(data, time_steps, vocab_size, &self.i2c))
    }
}

/// Collapses repeated indices and drops blank index `0` from flattened `[T, 1, V]` logits.
pub fn ctc_greedy_decode(logits: &[f32], time_steps: usize, vocab_size: usize, i2c: &[String]) -> String {
    if time_steps == 0 || vocab_size == 0 || logits.len() < time_steps * vocab_size {
        return String::new();
    }
    let mut out = String::new();
    let mut prev_idx: Option<usize> = None;
    for t in 0..time_steps {
        let base = t * vocab_size;
        let mut best_i = 0usize;
        let mut best_v = f32::NEG_INFINITY;
        for v in 0..vocab_size {
            let val = logits[base + v];
            if val > best_v {
                best_v = val;
                best_i = v;
            }
        }
        if best_i != 0 && prev_idx != Some(best_i) {
            if let Some(tok) = i2c.get(best_i) {
                if tok != "<blank>" {
                    out.push_str(tok);
                }
            }
        }
        prev_idx = Some(best_i);
    }
    out.trim().to_string()
}

/// Strict chord symbol parser that accepts standard lead-sheet / jazz chord notation
/// (e.g. `C`, `Cmaj7`, `F#m7b5`, `Bb13/D`, `G7alt`, `Dø7`, `E°7`) and rejects non-chords
/// such as tempo words (`Allegro`), page numbers, or arbitrary text.
pub fn parse_chord_symbol_rust(raw: &str) -> Option<ParsedRustChord> {
    let cleaned = raw
        .trim()
        .replace('♯', "#")
        .replace('♭', "b")
        .replace('Δ', "maj")
        .replace('△', "maj")
        .replace('ø', "m7b5")
        .replace('°', "dim");
    if cleaned.is_empty() || cleaned.len() > 20 || cleaned.contains(' ') {
        return None;
    }

    let (main_part, bass_part) = match cleaned.split_once('/') {
        Some((l, r)) => (l, Some(r)),
        None => (cleaned.as_str(), None),
    };
    if main_part.is_empty() {
        return None;
    }

    let mut chars = main_part.chars();
    let root_step = chars.next()?;
    if !matches!(root_step, 'A'..='G') {
        return None;
    }
    let rest_after_root: String = chars.collect();
    let (root_alter, quality_raw) = if let Some(s) = rest_after_root.strip_prefix('#') {
        (1i8, s)
    } else if let Some(s) = rest_after_root.strip_prefix('b') {
        (-1i8, s)
    } else {
        (0i8, rest_after_root.as_str())
    };

    let (bass_step, bass_alter) = match bass_part {
        Some(bp) if !bp.is_empty() => {
            let mut bchars = bp.chars();
            let bs = bchars.next()?;
            if !matches!(bs, 'A'..='G') {
                return None;
            }
            let brest: String = bchars.collect();
            let ba = match brest.as_str() {
                "" => 0,
                "#" => 1,
                "b" => -1,
                _ => return None,
            };
            (Some(bs), ba)
        }
        Some(_) => return None,
        None => (None, 0),
    };

    let q = quality_raw.replace('(', "").replace(')', "");
    let q_low = q.to_lowercase();

    let (kind, mut kind_text): (&'static str, String) = match q_low.as_str() {
        "" | "maj" | "major" => ("major", String::new()),
        "m" | "min" | "minor" | "-" => ("minor", "m".into()),
        "7" | "dom7" => ("dominant", "7".into()),
        "maj7" | "ma7" | "m7+" => ("major-seventh", "maj7".into()),
        "m7" | "min7" | "-7" => ("minor-seventh", "m7".into()),
        "dim" => ("diminished", "dim".into()),
        "dim7" => ("diminished-seventh", "dim7".into()),
        "m7b5" | "min7b5" | "-7b5" => ("half-diminished", "m7b5".into()),
        "aug" | "+" => ("augmented", "aug".into()),
        "aug7" | "+7" | "7#5" => ("augmented-seventh", "aug7".into()),
        "sus4" | "sus" => ("suspended-fourth", "sus4".into()),
        "sus2" => ("suspended-second", "sus2".into()),
        "7sus4" => ("dominant", "7sus4".into()),
        "6" => ("major-sixth", "6".into()),
        "m6" | "min6" | "-6" => ("minor-sixth", "m6".into()),
        "69" => ("major-sixth", "6/9".into()),
        "9" => ("dominant-ninth", "9".into()),
        "maj9" => ("major-ninth", "maj9".into()),
        "m9" | "min9" | "-9" => ("minor-ninth", "m9".into()),
        "add9" => ("major", "add9".into()),
        "11" => ("dominant-11th", "11".into()),
        "m11" | "min11" | "-11" => ("minor-11th", "m11".into()),
        "13" => ("dominant-13th", "13".into()),
        "maj13" => ("major-13th", "maj13".into()),
        "m13" | "min13" | "-13" => ("minor-13th", "m13".into()),
        "5" => ("power", "5".into()),
        _ => {
            // Check simple altered dominants like 7b9, 7#9, 7#11, 7b13, 7b5, 9#11
            let allowed = [
                "7b9", "7#9", "7#11", "7b13", "7b5", "7alt", "9b5", "9#5", "9#11", "maj7#11",
                "m7b9", "m9b5", "mmaj7", "m(maj7)",
            ];
            if !allowed.contains(&q_low.as_str()) {
                return None;
            }
            if q_low.starts_with("maj") {
                ("major-seventh", q.clone())
            } else if q_low.starts_with('m') {
                ("minor-seventh", q.clone())
            } else {
                ("dominant", q.clone())
            }
        }
    };

    // Preserve exact capitalization for canonical maj7 / m7 display
    if q == "maj7" {
        kind_text = "maj7".into();
    } else if q == "maj9" {
        kind_text = "maj9".into();
    } else if q == "maj13" {
        kind_text = "maj13".into();
    }

    let mut degrees = Vec::new();
    if q_low == "add9" {
        degrees.push((9, 0, "add"));
    }
    if q_low.contains("b9") {
        degrees.push((9, -1, "alter"));
    }
    if q_low.contains("#9") {
        degrees.push((9, 1, "alter"));
    }
    if q_low.contains("#11") {
        degrees.push((11, 1, "alter"));
    }
    if q_low.contains("b13") {
        degrees.push((13, -1, "alter"));
    }
    if q_low.contains("b5") && kind != "half-diminished" {
        degrees.push((5, -1, "alter"));
    }
    if q_low.contains("#5") && kind != "augmented-seventh" {
        degrees.push((5, 1, "alter"));
    }

    let root_acc = match root_alter {
        1 => "#",
        -1 => "b",
        _ => "",
    };
    let bass_disp = match bass_step {
        Some(bs) => format!(
            "/{bs}{}",
            match bass_alter {
                1 => "#",
                -1 => "b",
                _ => "",
            }
        ),
        None => String::new(),
    };
    let raw_display = format!("{root_step}{root_acc}{kind_text}{bass_disp}");

    Some(ParsedRustChord {
        root_step,
        root_alter,
        kind,
        kind_text,
        bass_step,
        bass_alter,
        degrees,
        raw_display,
    })
}

pub fn format_harmony_xml(chord: &ParsedRustChord) -> String {
    let mut s = String::from("      <harmony placement=\"above\">\n");
    s.push_str("        <root>\n");
    s.push_str(&format!("          <root-step>{}</root-step>\n", chord.root_step));
    if chord.root_alter != 0 {
        s.push_str(&format!("          <root-alter>{}</root-alter>\n", chord.root_alter));
    }
    s.push_str("        </root>\n");
    if chord.kind_text.is_empty() {
        s.push_str(&format!("        <kind>{}</kind>\n", chord.kind));
    } else {
        s.push_str(&format!(
            "        <kind text=\"{}\">{}</kind>\n",
            xml_escape(&chord.kind_text),
            chord.kind
        ));
    }
    if let Some(bs) = chord.bass_step {
        s.push_str("        <bass>\n");
        s.push_str(&format!("          <bass-step>{bs}</bass-step>\n"));
        if chord.bass_alter != 0 {
            s.push_str(&format!("          <bass-alter>{}</bass-alter>\n", chord.bass_alter));
        }
        s.push_str("        </bass>\n");
    }
    for (val, alt, typ) in &chord.degrees {
        s.push_str("        <degree>\n");
        s.push_str(&format!("          <degree-value>{val}</degree-value>\n"));
        s.push_str(&format!("          <degree-alter>{alt}</degree-alter>\n"));
        s.push_str(&format!("          <degree-type>{typ}</degree-type>\n"));
        s.push_str("        </degree>\n");
    }
    s.push_str("      </harmony>\n");
    s
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Runs the optional `chord_ocr_v1.onnx` model on the whitespace band above every detected
/// measure box in the first part, returning canonical `<harmony>` tags injected into `xml`.
pub fn detect_and_inject_chords(
    gray: &GrayImage,
    xml: &str,
    measure_boxes: &[MeasureBox],
    model_path: &Path,
    vocab_path: Option<&Path>,
    threads: usize,
) -> Result<String, String> {
    if measure_boxes.is_empty() {
        return Ok(xml.to_string());
    }
    let w = gray.width() as f32;
    let h = gray.height() as f32;
    if w < 64.0 || h < 64.0 {
        return Ok(xml.to_string());
    }

    let mut detected: Vec<DetectedChord> = Vec::new();
    ChordOcrRecognizer::with_cached(model_path, vocab_path, threads, |rec| {
        for mb in measure_boxes {
            let x0 = (mb.x0 * w).clamp(0.0, w - 1.0) as u32;
            let x1 = (mb.x1 * w).clamp(x0 as f32 + 12.0, w) as u32;
            let box_y0 = (mb.y0 * h).clamp(0.0, h - 1.0);
            let box_h = ((mb.y1 - mb.y0).max(0.02) * h).clamp(24.0, 260.0);

            // Band immediately above the measure box where lead-sheet chord symbols live
            let band_y0 = (box_y0 - box_h * 0.65).max(0.0) as u32;
            let band_y1 = (box_y0 + box_h * 0.08).clamp(band_y0 as f32 + 10.0, h) as u32;
            let band_h = band_y1.saturating_sub(band_y0);
            let band_w = x1.saturating_sub(x0);
            if band_h < 12 || band_w < 16 {
                continue;
            }

            let segs = find_chord_x_segments(gray, x0, band_y0, band_w, band_h);
            for (sx0, sx1) in segs {
                let pad_x = 4u32;
                let cx0 = sx0.saturating_sub(pad_x);
                let cx1 = (sx1 + pad_x).min(gray.width());
                let cw = cx1.saturating_sub(cx0);
                if cw < 8 {
                    continue;
                }
                let crop = image::imageops::crop_imm(gray, cx0, band_y0, cw, band_h).to_image();
                let txt = rec.recognize_crop(&crop)?;
                if let Some(chord) = parse_chord_symbol_rust(&txt) {
                    let rel_x = ((((cx0 + cx1) as f32 * 0.5) - x0 as f32) / band_w.max(1) as f32)
                        .clamp(0.0, 0.99);
                    let beat_offset = (rel_x * 4.0 * 2.0).round() / 2.0; // snap to half-beat
                    detected.push(DetectedChord {
                        measure_number: mb.measure,
                        beat_offset,
                        chord,
                    });
                }
            }
        }
        Ok(())
    })?;

    if detected.is_empty() {
        return Ok(xml.to_string());
    }
    Ok(inject_harmonies_into_musicxml(xml, &detected))
}

fn find_chord_x_segments(
    gray: &GrayImage,
    ox: u32,
    oy: u32,
    bw: u32,
    bh: u32,
) -> Vec<(u32, u32)> {
    let mut col_ink = vec![0u32; bw as usize];
    for x in 0..bw {
        let mut dark = 0u32;
        for y in 0..bh {
            if gray.get_pixel(ox + x, oy + y)[0] < 165 {
                dark += 1;
            }
        }
        col_ink[x as usize] = dark;
    }

    let min_col = 1u32;
    let merge_gap = (bh / 3).max(6) as usize;
    let mut segs: Vec<(u32, u32)> = Vec::new();
    let mut in_seg = false;
    let mut start = 0usize;
    let mut gap = 0usize;

    for (i, &c) in col_ink.iter().enumerate() {
        if c >= min_col {
            if !in_seg {
                in_seg = true;
                start = i;
            }
            gap = 0;
        } else if in_seg {
            gap += 1;
            if gap > merge_gap {
                let end = i.saturating_sub(gap);
                if end > start + 6 && end - start < (bw as usize * 3) / 4 {
                    segs.push((ox + start as u32, ox + end as u32));
                }
                in_seg = false;
                gap = 0;
            }
        }
    }
    if in_seg {
        let end = (bw as usize).saturating_sub(gap);
        if end > start + 6 && end - start < (bw as usize * 3) / 4 {
            segs.push((ox + start as u32, ox + end as u32));
        }
    }
    segs
}

/// Inserts `<harmony>` elements cleanly into the first `<part>` of a MusicXML string
/// right after `<attributes>` / `<direction>` at the start of each matching measure.
pub fn inject_harmonies_into_musicxml(xml: &str, chords: &[DetectedChord]) -> String {
    if chords.is_empty() {
        return xml.to_string();
    }
    let mut by_measure: std::collections::BTreeMap<usize, Vec<&DetectedChord>> =
        std::collections::BTreeMap::new();
    for ch in chords {
        by_measure.entry(ch.measure_number).or_default().push(ch);
    }
    for list in by_measure.values_mut() {
        list.sort_by(|a, b| a.beat_offset.partial_cmp(&b.beat_offset).unwrap_or(std::cmp::Ordering::Equal));
    }

    let mut out = xml.to_string();
    for (m_num, list) in by_measure {
        let marker = format!("<measure number=\"{m_num}\">");
        let Some(m_start) = out.find(&marker) else {
            continue;
        };
        let content_start = m_start + marker.len();
        let Some(rel_end) = out[content_start..].find("</measure>") else {
            continue;
        };
        let m_body = &out[content_start..content_start + rel_end];

        // Skip if measure already carries <harmony> tags to avoid duplicates
        if m_body.contains("<harmony") {
            continue;
        }
        let insert_rel = m_body.find("<note").unwrap_or(0);
        let mut block = String::new();
        for ch in list {
            block.push_str(&format_harmony_xml(&ch.chord));
        }
        let abs_pos = content_start + insert_rel;
        out.insert_str(abs_pos, &block);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_jazz_and_pop_chords_and_rejects_noise() {
        let c = parse_chord_symbol_rust("Cmaj7").unwrap();
        assert_eq!(c.root_step, 'C');
        assert_eq!(c.root_alter, 0);
        assert_eq!(c.kind, "major-seventh");
        assert_eq!(c.raw_display, "Cmaj7");

        let fs = parse_chord_symbol_rust("F#m7b5").unwrap();
        assert_eq!(fs.root_step, 'F');
        assert_eq!(fs.root_alter, 1);
        assert_eq!(fs.kind, "half-diminished");

        let bb = parse_chord_symbol_rust("Bb13/D").unwrap();
        assert_eq!(bb.root_step, 'B');
        assert_eq!(bb.root_alter, -1);
        assert_eq!(bb.bass_step, Some('D'));
        assert_eq!(bb.kind, "dominant-13th");

        assert!(parse_chord_symbol_rust("Allegro").is_none());
        assert!(parse_chord_symbol_rust("123").is_none());
        assert!(parse_chord_symbol_rust("").is_none());
    }

    #[test]
    fn ctc_greedy_decode_collapses_repeats_and_skips_blank() {
        let vocab: Vec<String> = vec!["<blank>", "C", "m", "7", "a", "j"]
            .into_iter()
            .map(String::from)
            .collect();
        // Sequence: [0, 1, 1, 0, 2, 3, 3] => "Cm7"
        let idxs = [0usize, 1, 1, 0, 2, 3, 3];
        let v = vocab.len();
        let mut logits = vec![-5.0f32; idxs.len() * v];
        for (t, &idx) in idxs.iter().enumerate() {
            logits[t * v + idx] = 5.0;
        }
        assert_eq!(ctc_greedy_decode(&logits, idxs.len(), v, &vocab), "Cm7");
    }

    #[test]
    fn injects_harmony_xml_before_first_note_in_measure() {
        let xml = r#"<score-partwise version="4.0"><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure></part></score-partwise>"#;
        let ch = DetectedChord {
            measure_number: 1,
            beat_offset: 0.0,
            chord: parse_chord_symbol_rust("Am7/G").unwrap(),
        };
        let out = inject_harmonies_into_musicxml(xml, &[ch]);
        let h_pos = out.find("<harmony placement=\"above\">").unwrap();
        let n_pos = out.find("<note>").unwrap();
        assert!(h_pos < n_pos);
        assert!(out.contains("<root-step>A</root-step>"));
        assert!(out.contains("<kind text=\"m7\">minor-seventh</kind>"));
        assert!(out.contains("<bass-step>G</bass-step>"));
    }
}
