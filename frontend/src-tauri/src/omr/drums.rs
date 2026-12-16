use image::GrayImage;

#[derive(Debug, Clone)]
pub struct DrumSystemAnalysis {
    pub is_drum: bool,
    pub has_percussion_clef: bool,
    pub x_head_ratio: f32,
}

/// Analyzes a system crop to determine if it uses drum/percussion notation
/// (parallel vertical-bar percussion clef `||` and/or upper-staff `x` cymbal noteheads).
pub fn analyze_drum_system(gray: &GrayImage, bbox: [f32; 4]) -> DrumSystemAnalysis {
    let w = gray.width() as usize;
    let h = gray.height() as usize;
    let x0 = ((bbox[0].clamp(0.0, 1.0)) * w as f32) as usize;
    let y0 = ((bbox[1].clamp(0.0, 1.0)) * h as f32) as usize;
    let x1 = ((bbox[2].clamp(0.0, 1.0)) * w as f32) as usize;
    let y1 = ((bbox[3].clamp(0.0, 1.0)) * h as f32) as usize;

    let cw = x1.saturating_sub(x0);
    let ch = y1.saturating_sub(y0);
    if cw < 40 || ch < 20 {
        return DrumSystemAnalysis {
            is_drum: false,
            has_percussion_clef: false,
            x_head_ratio: 0.0,
        };
    }

    // Check left clef region (first 14% of width, central 36%..64% band where `||` percussion clef sits)
    let clef_x0 = x0 + 2;
    let clef_x1 = (x0 + (cw * 14) / 100).min(x1);
    let mid_y0 = y0 + (ch * 34) / 100;
    let mid_y1 = y0 + (ch * 66) / 100;
    let band_h = (mid_y1.saturating_sub(mid_y0) + 1).max(1);
    let outer_top_y0 = y0 + (ch * 10) / 100;
    let outer_bot_y1 = y0 + (ch * 90) / 100;

    let mut col_mid_fill = Vec::with_capacity(clef_x1.saturating_sub(clef_x0) + 1);
    let mut col_outer_fill = Vec::with_capacity(clef_x1.saturating_sub(clef_x0) + 1);
    for x in clef_x0..clef_x1 {
        let mut mid_dark = 0usize;
        for y in mid_y0..=mid_y1.min(h - 1) {
            if gray.get_pixel(x as u32, y as u32)[0] < 165 {
                mid_dark += 1;
            }
        }
        let mut outer_dark = 0usize;
        for y in outer_top_y0..mid_y0 {
            if gray.get_pixel(x as u32, y as u32)[0] < 165 {
                outer_dark += 1;
            }
        }
        for y in (mid_y1 + 1)..=outer_bot_y1.min(h - 1) {
            if gray.get_pixel(x as u32, y as u32)[0] < 165 {
                outer_dark += 1;
            }
        }
        col_mid_fill.push(mid_dark as f32 / band_h as f32);
        col_outer_fill.push(outer_dark as f32 / band_h as f32);
    }

    // Look for twin vertical bars `||` separated by a clear gap and bounded inside the staff middle
    let mut bars: Vec<usize> = Vec::new();
    let mut i = 0usize;
    while i < col_mid_fill.len() {
        if col_mid_fill[i] >= 0.68 && col_outer_fill[i] < 0.35 {
            let start = i;
            while i < col_mid_fill.len() && col_mid_fill[i] >= 0.58 {
                i += 1;
            }
            let bar_w = i - start;
            if bar_w >= 1 && bar_w <= (ch / 6).max(6) {
                bars.push((start + i - 1) / 2);
            }
        } else {
            i += 1;
        }
    }

    let mut has_percussion_clef = false;
    let max_bar_gap = (ch / 4).max(12);
    for pair in bars.windows(2) {
        let b0 = pair[0];
        let b1 = pair[1];
        let gap = b1.saturating_sub(b0);
        if gap >= 3 && gap <= max_bar_gap {
            // Confirm light valley between the two bars (unlike filled block or treble loop)
            let mid_idx = (b0 + b1) / 2;
            if col_mid_fill[mid_idx] < 0.35 {
                has_percussion_clef = true;
                break;
            }
        }
    }

    // Measure diagonal `x` stroke energy in upper staff zone (`y0 + 18% .. y0 + 50%`)
    let upper_y0 = y0 + (ch * 18) / 100;
    let upper_y1 = y0 + (ch * 50) / 100;
    let mut diag_hits = 0usize;
    let mut solid_hits = 0usize;
    let body_x0 = (x0 + (cw * 14) / 100).min(x1);
    let body_x1 = x1.saturating_sub(4);
    for y in (upper_y0 + 3)..upper_y1.saturating_sub(3) {
        for x in (body_x0 + 3)..body_x1.saturating_sub(3) {
            if gray.get_pixel(x as u32, y as u32)[0] < 155 {
                let d1 = gray.get_pixel((x - 2) as u32, (y - 2) as u32)[0] < 165
                    && gray.get_pixel((x + 2) as u32, (y + 2) as u32)[0] < 165;
                let d2 = gray.get_pixel((x - 2) as u32, (y + 2) as u32)[0] < 165
                    && gray.get_pixel((x + 2) as u32, (y - 2) as u32)[0] < 165;
                let card = gray.get_pixel(x as u32, (y - 2) as u32)[0] < 165
                    && gray.get_pixel(x as u32, (y + 2) as u32)[0] < 165
                    && gray.get_pixel((x - 2) as u32, y as u32)[0] < 165
                    && gray.get_pixel((x + 2) as u32, y as u32)[0] < 165;
                if d1 && d2 && !card {
                    diag_hits += 1;
                } else if card {
                    solid_hits += 1;
                }
            }
        }
    }
    let total_hits = (diag_hits + solid_hits).max(1) as f32;
    let x_head_ratio = diag_hits as f32 / total_hits;

    DrumSystemAnalysis {
        is_drum: has_percussion_clef,
        has_percussion_clef,
        x_head_ratio,
    }
}

struct DrumKitPiece {
    midi: u8,
    is_x_head: bool,
}

fn map_pitch_to_drum_kit(step: &str, octave: &str) -> DrumKitPiece {
    match (step, octave) {
        ("E", "4") | ("F", "4") | ("D", "4") | ("C", "4") => DrumKitPiece {
            midi: 36,
            is_x_head: false,
        },
        ("G", "4") | ("A", "4") => DrumKitPiece {
            midi: 43,
            is_x_head: false,
        },
        ("B", "4") | ("C", "5") => DrumKitPiece {
            midi: 38,
            is_x_head: false,
        },
        ("D", "5") => DrumKitPiece {
            midi: 47,
            is_x_head: false,
        },
        ("E", "5") => DrumKitPiece {
            midi: 50,
            is_x_head: false,
        },
        ("F", "5") => DrumKitPiece {
            midi: 51,
            is_x_head: true,
        },
        ("G", "5") => DrumKitPiece {
            midi: 42,
            is_x_head: true,
        },
        ("A", "5") => DrumKitPiece {
            midi: 46,
            is_x_head: true,
        },
        ("B", "5") | ("C", "6") | ("A", "6") => DrumKitPiece {
            midi: 49,
            is_x_head: true,
        },
        _ => DrumKitPiece {
            midi: 38,
            is_x_head: false,
        },
    }
}

fn drum_kit_score_part_metadata(part_id: &str) -> String {
    const KIT: [(u8, &str); 9] = [
        (36, "Bass Drum 1"),
        (38, "Acoustic Snare"),
        (42, "Closed Hi-Hat"),
        (43, "Low Floor Tom"),
        (46, "Open Hi-Hat"),
        (47, "Low-Mid Tom"),
        (49, "Crash Cymbal 1"),
        (50, "High Tom"),
        (51, "Ride Cymbal 1"),
    ];
    let mut s = String::new();
    for (midi, name) in KIT {
        s.push_str(&format!(
            "      <score-instrument id=\"{part_id}-I{midi}\"><instrument-name>{name}</instrument-name></score-instrument>\n"
        ));
    }
    for (midi, _) in KIT {
        s.push_str(&format!(
            "      <midi-instrument id=\"{part_id}-I{midi}\"><midi-channel>10</midi-channel><midi-unpitched>{midi}</midi-unpitched><volume>80</volume></midi-instrument>\n"
        ));
    }
    s
}

fn extract_tag_value<'a>(block: &'a str, tag: &str) -> Option<&'a str> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let s = block.find(&open)? + open.len();
    let e = block[s..].find(&close)? + s;
    Some(block[s..e].trim())
}

fn convert_drum_part_body(part_block: &str, part_id: &str) -> String {
    // 1. Replace <clef>...</clef> inside attributes with percussion clef
    let mut out = String::with_capacity(part_block.len() + 256);
    let mut rest = part_block;
    while let Some(c_start) = rest.find("<clef") {
        if let Some(c_end_rel) = rest[c_start..].find("</clef>") {
            out.push_str(&rest[..c_start]);
            out.push_str("<clef><sign>percussion</sign><line>2</line></clef>");
            rest = &rest[c_start + c_end_rel + "</clef>".len()..];
        } else {
            break;
        }
    }
    out.push_str(rest);

    // 2. Replace <pitch>...</pitch> inside <note>...</note> with <unpitched> + <instrument> + <notehead>x</notehead>
    let mut final_out = String::with_capacity(out.len() + 256);
    let mut cursor = out.as_str();
    while let Some(n_start) = cursor.find("<note") {
        if let Some(n_end_rel) = cursor[n_start..].find("</note>") {
            let n_end = n_start + n_end_rel + "</note>".len();
            final_out.push_str(&cursor[..n_start]);
            let note_xml = &cursor[n_start..n_end];

            if let (Some(p_start), Some(p_end_rel)) = (note_xml.find("<pitch>"), note_xml.find("</pitch>")) {
                let p_end = p_end_rel + "</pitch>".len();
                let pitch_block = &note_xml[p_start..p_end];
                let step = extract_tag_value(pitch_block, "step").unwrap_or("C");
                let oct = extract_tag_value(pitch_block, "octave").unwrap_or("5");
                let piece = map_pitch_to_drum_kit(step, oct);

                let unpitched = format!(
                    "<unpitched><display-step>{step}</display-step><display-octave>{oct}</display-octave></unpitched>"
                );
                let mut rewritten = format!(
                    "{}{}{}",
                    &note_xml[..p_start],
                    unpitched,
                    &note_xml[p_end..]
                );
                let extra = if piece.is_x_head && !rewritten.contains("<notehead") {
                    format!(
                        "<instrument id=\"{part_id}-I{}\"/><notehead>x</notehead></note>",
                        piece.midi
                    )
                } else {
                    format!("<instrument id=\"{part_id}-I{}\"/></note>", piece.midi)
                };
                if !rewritten.contains("<instrument ") {
                    rewritten = rewritten.replacen("</note>", &extra, 1);
                }
                final_out.push_str(&rewritten);
            } else {
                final_out.push_str(note_xml);
            }

            cursor = &cursor[n_end..];
        } else {
            break;
        }
    }
    final_out.push_str(cursor);
    final_out
}

/// Converts specified `<part id="...">` sections of a MusicXML document to valid
/// GM Channel-10 `<unpitched>` percussion notation with percussion clef & cymbal `x` noteheads.
pub fn convert_part_to_drum_musicxml(xml: &str, drum_part_ids: &[String]) -> String {
    if drum_part_ids.is_empty() {
        return xml.to_string();
    }
    let mut result = xml.to_string();
    for pid in drum_part_ids {
        // Replace <score-part id="pid">...</score-part> metadata with GM Channel-10 Drum Kit
        let sp_open = format!("<score-part id=\"{pid}\">");
        if let Some(sp_idx) = result.find(&sp_open) {
            if let Some(sp_end_rel) = result[sp_idx..].find("</score-part>") {
                let sp_end = sp_idx + sp_end_rel + "</score-part>".len();
                let kit_xml = drum_kit_score_part_metadata(pid);
                let replacement = format!(
                    "<score-part id=\"{pid}\">\n      <part-name>Drums</part-name>\n{kit_xml}    </score-part>"
                );
                result.replace_range(sp_idx..sp_end, &replacement);
            }
        }

        // Convert <part id="pid">...</part>
        let p_open = format!("<part id=\"{pid}\">");
        if let Some(p_idx) = result.find(&p_open) {
            if let Some(p_end_rel) = result[p_idx..].find("</part>") {
                let p_end = p_idx + p_end_rel + "</part>".len();
                let converted = convert_drum_part_body(&result[p_idx..p_end], pid);
                result.replace_range(p_idx..p_end, &converted);
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Luma;

    #[test]
    fn test_percussion_clef_detection() {
        let mut img = GrayImage::from_pixel(320, 120, Luma([255u8]));
        // Draw 5 staff lines (y = 30, 45, 60, 75, 90)
        for &yl in &[30u32, 45, 60, 75, 90] {
            for x in 15..305 {
                img.put_pixel(x, yl, Luma([25u8]));
            }
        }
        // Draw parallel percussion clef bars `||` across middle staff band (y = 45..75)
        for y in 44..=76 {
            for x in 26..=28 {
                img.put_pixel(x, y, Luma([10u8]));
            }
            for x in 34..=36 {
                img.put_pixel(x, y, Luma([10u8]));
            }
        }

        let res = analyze_drum_system(&img, [0.04, 0.12, 0.95, 0.88]);
        assert!(res.has_percussion_clef);
        assert!(res.is_drum);
    }

    #[test]
    fn test_convert_musicxml_to_drum_notation() {
        let xml = "<?xml version=\"1.0\"?>\n<score-partwise version=\"3.1\">\n  <part-list>\n    <score-part id=\"P1\"><part-name>Drums</part-name></score-part>\n  </part-list>\n  <part id=\"P1\">\n    <measure number=\"1\">\n      <attributes><divisions>4</divisions><clef><sign>G</sign><line>2</line></clef></attributes>\n      <note><pitch><step>G</step><octave>5</octave></pitch><duration>4</duration><type>quarter</type></note>\n      <note><pitch><step>F</step><octave>4</octave></pitch><duration>4</duration><type>quarter</type></note>\n    </measure>\n  </part>\n</score-partwise>\n";
        let out = convert_part_to_drum_musicxml(xml, &["P1".to_string()]);
        assert!(out.contains("<sign>percussion</sign>"));
        assert!(out.contains("<midi-channel>10</midi-channel>"));
        assert!(out.contains("<unpitched><display-step>G</display-step><display-octave>5</display-octave></unpitched>"));
        assert!(out.contains("<notehead>x</notehead>"));
        assert!(out.contains("P1-I42"));
        assert!(out.contains("P1-I36"));
        assert!(!out.contains("<pitch>"));
    }
}
