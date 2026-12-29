use std::collections::{BTreeMap, HashMap, HashSet};

use super::tempo::DetectedTempo;
use super::vocab::{
    gcd, group_into_chords_raw, is_lower_position, lcm, remove_duplicated_symbols_with_mode,
    EncodedSymbol, Rational, EMPTY, NONOTE,
};

#[derive(Debug, Clone)]
struct SymbolChord {
    symbols: Vec<EncodedSymbol>,
}

impl SymbolChord {
    fn is_barline(&self) -> bool {
        self.symbols
            .first()
            .map(|s| s.is_barline_or_repeat())
            .unwrap_or(false)
    }

    fn get_duration(&self) -> Rational {
        self.symbols
            .iter()
            .filter(|s| s.is_note_or_rest())
            .map(|s| s.get_duration().fraction)
            .min()
            .unwrap_or(Rational::ZERO)
    }

    fn into_positions(&self) -> Vec<SymbolChord> {
        let mut order: Vec<String> = Vec::new();
        let mut buckets: HashMap<String, Vec<EncodedSymbol>> = HashMap::new();
        for sym in &self.symbols {
            let norm_pos = if sym.position == NONOTE || sym.position.is_empty() {
                "upper".to_string()
            } else {
                sym.position.clone()
            };
            if !buckets.contains_key(&norm_pos) {
                order.push(norm_pos.clone());
            }
            let mut cloned = sym.clone();
            cloned.position = norm_pos.clone();
            buckets.entry(norm_pos).or_default().push(cloned);
        }
        let mut chords: Vec<SymbolChord> = order
            .into_iter()
            .filter_map(|k| buckets.remove(&k))
            .map(|symbols| SymbolChord { symbols })
            .collect();
        // Rest-only voices first; last chord advances time
        chords.sort_by_key(|c| !c.symbols.iter().all(|s| s.rhythm.starts_with("rest")));
        chords
    }
}

struct GroupClock {
    time: Rational,
    sounding: Vec<Rational>,
    voice_free: HashMap<String, Rational>,
}

impl GroupClock {
    fn new() -> Self {
        Self {
            time: Rational::ZERO,
            sounding: Vec::new(),
            voice_free: HashMap::new(),
        }
    }

    fn wait_for_voices(&mut self, group: &SymbolChord) -> Rational {
        let free = group
            .symbols
            .iter()
            .filter(|s| s.is_note_or_rest() && s.get_duration().fraction.is_positive())
            .map(|s| *self.voice_free.get(&s.position).unwrap_or(&Rational::ZERO))
            .max()
            .unwrap_or(Rational::ZERO);

        let gap = if free > self.time {
            free.sub(self.time)
        } else {
            Rational::ZERO
        };
        self.time = self.time.add(gap);
        self.sounding.retain(|&end| end > self.time);
        gap
    }

    /// Synchronizes `self.time` with `group`'s voice position(s).
    /// Returns `(forward_delta, backup_delta)` where a non-zero `backup_delta` rewinds the
    /// cursor when a single-position secondary voice (e.g. `"upper2"` 16ths beneath `"upper"` 8ths)
    /// lost its `chord` token and fell behind `self.time`.
    /// Only rewinds to `0` when `full_positions` confirms that position carries a full bar so
    /// genuine late-entering mid-bar voices keep their leading `<forward>`.
    fn sync_for_group(
        &mut self,
        group: &SymbolChord,
        full_positions: &HashSet<String>,
    ) -> (Rational, Rational) {
        let timed_positions: HashSet<&str> = group
            .symbols
            .iter()
            .filter(|s| s.is_note_or_rest() && s.get_duration().fraction.is_positive())
            .map(|s| s.position.as_str())
            .collect();

        if timed_positions.len() == 1 {
            let pos = *timed_positions.iter().next().unwrap();
            let known_free = self.voice_free.get(pos).copied();
            let target_free = match known_free {
                Some(f) => Some(f),
                None if full_positions.contains(pos) => Some(Rational::ZERO),
                None => None,
            };
            if let Some(free) = target_free {
                if free < self.time {
                    let back = self.time.sub(free);
                    self.time = free;
                    self.sounding.retain(|&end| end > self.time);
                    return (Rational::ZERO, back);
                }
            }
        }

        let gap = self.wait_for_voices(group);
        (gap, Rational::ZERO)
    }

    fn advance(&mut self, group: &SymbolChord) -> Rational {
        let mut shortest: HashMap<String, Rational> = HashMap::new();
        let mut timed_durs: Vec<Rational> = Vec::new();
        for sym in &group.symbols {
            if sym.is_note_or_rest() {
                let dur = sym.get_duration().fraction;
                if dur.is_positive() {
                    timed_durs.push(dur);
                    shortest
                        .entry(sym.position.clone())
                        .and_modify(|cur| {
                            if dur < *cur {
                                *cur = dur;
                            }
                        })
                        .or_insert(dur);
                }
            }
        }
        for (pos, dur) in shortest {
            self.voice_free.insert(pos, self.time.add(dur));
        }
        if timed_durs.is_empty() {
            return Rational::ZERO;
        }
        for d in timed_durs {
            self.sounding.push(self.time.add(d));
        }
        let next_end = self
            .sounding
            .iter()
            .copied()
            .filter(|&end| end > self.time)
            .min()
            .unwrap_or(self.time);
        let adv = next_end.sub(self.time);
        self.time = self.time.add(adv);
        self.sounding.retain(|&end| end > self.time);
        adv
    }
}

#[derive(Debug, Clone)]
enum MeasureItem {
    Attributes(AttributesBlock),
    Note(NoteItem),
    Backup(i64),
    Forward(i64),
    Dynamic {
        marks: Vec<String>,
        other: Option<String>,
        staff: u8,
    },
    Barline {
        location: String,
        style: Option<String>,
        repeat: Option<String>,
        ending: Option<(u32, String)>, // (volta_number, "start" | "stop" | "discontinue")
    },
}

#[derive(Debug, Clone, Default)]
struct AttributesBlock {
    divisions: Option<i64>,
    key_fifths: Option<i32>,
    time: Option<(i64, u32)>,
    staves: Option<u8>,
    clefs: Vec<(u8, char, char)>,
    multi_rest: Option<u32>,
}

#[derive(Debug, Clone)]
struct NoteItem {
    is_chord: bool,
    is_grace: bool,
    is_measure_rest: bool,
    pitch: Option<(char, i8, u8)>,
    duration: Option<i64>,
    note_type: Option<&'static str>,
    dots: u32,
    time_mod: Option<(u32, u32)>,
    voice: u8,
    staff: u8,
    position: String,
    beams: Vec<(u8, &'static str)>, // (beam_number 1..3, "begin"|"continue"|"end"|"forward hook"|"backward hook")
    articulations: Vec<String>,
    ornaments: Vec<String>,
    fermata: bool,
    arpeggiate: bool,
    slur_start: bool,
    slur_stop: bool,
    tie_start: bool,
    tie_stop: bool,
    tuplet_start: bool,
    tuplet_stop: bool,
}

fn staff_of(sym: &EncodedSymbol) -> u8 {
    if is_lower_position(&sym.position) {
        2
    } else {
        1
    }
}

fn xml_voice(staff: u8, layer: u8) -> u8 {
    (staff - 1) * 4 + layer + 1
}

fn duration_type_name(kern: u32) -> &'static str {
    match kern {
        0 => "breve",
        1 => "whole",
        2 => "half",
        4 => "quarter",
        8 => "eighth",
        16 => "16th",
        32 => "32nd",
        64 => "64th",
        128 => "128th",
        _ => "quarter",
    }
}

fn halve_note_type(nt: &'static str) -> &'static str {
    match nt {
        "breve" => "whole",
        "whole" => "half",
        "half" => "quarter",
        "quarter" => "eighth",
        "eighth" => "16th",
        "16th" => "32nd",
        "32nd" => "64th",
        other => other,
    }
}

fn beam_levels_for_type(nt: Option<&'static str>) -> u8 {
    match nt {
        Some("eighth") => 1,
        Some("16th") => 2,
        Some("32nd") => 3,
        Some("64th") => 4,
        _ => 0,
    }
}

fn lift_to_alter(lift: &str) -> Option<i8> {
    match lift {
        "N" => Some(0),
        "#" => Some(1),
        "##" => Some(2),
        "b" => Some(-1),
        "bb" => Some(-2),
        _ => None,
    }
}

fn parse_pitch(pitch: &str, lift: &str) -> Option<(char, i8, u8)> {
    if pitch == EMPTY || pitch == NONOTE || pitch.len() < 2 {
        return None;
    }
    let mut chars = pitch.chars();
    let step = chars.next()?;
    if !matches!(step, 'A'..='G') {
        return None;
    }
    let octave: u8 = chars.as_str().parse().ok()?;
    let alter = lift_to_alter(lift).unwrap_or(0);
    Some((step, alter, octave))
}

fn split_mixed_chord(symbols: &[EncodedSymbol]) -> Vec<Vec<EncodedSymbol>> {
    let notes: Vec<EncodedSymbol> = symbols
        .iter()
        .filter(|s| s.is_note_or_rest())
        .cloned()
        .collect();
    if notes.is_empty() || notes.len() == symbols.len() {
        return vec![symbols.to_vec()];
    }
    let others: Vec<EncodedSymbol> = symbols
        .iter()
        .filter(|s| !s.is_note_or_rest())
        .cloned()
        .collect();
    let after: Vec<EncodedSymbol> = others
        .iter()
        .filter(|s| s.is_barline_or_repeat())
        .cloned()
        .collect();

    let mut before_map: HashMap<String, Vec<EncodedSymbol>> = HashMap::new();
    for s in others {
        if !s.is_barline_or_repeat() {
            let kind = s
                .rhythm
                .split('_')
                .next()
                .unwrap_or("")
                .split('/')
                .next()
                .unwrap_or("")
                .to_string();
            before_map.entry(kind).or_default().push(s);
        }
    }

    let order_rank = |k: &str| match k {
        "clef" => 0,
        "keySignature" => 1,
        "timeSignature" => 2,
        _ => 3,
    };
    let mut before_keys: Vec<String> = before_map.keys().cloned().collect();
    before_keys.sort_by_key(|k| (order_rank(k), k.clone()));

    let mut parts: Vec<Vec<EncodedSymbol>> = Vec::new();
    for k in before_keys {
        if let Some(v) = before_map.remove(&k) {
            parts.push(v);
        }
    }
    parts.push(notes);
    for a in after {
        parts.push(vec![a]);
    }
    parts
}

fn split_mixed_chords(groups: Vec<SymbolChord>) -> Vec<SymbolChord> {
    let mut result: Vec<SymbolChord> = Vec::new();
    let mut split_barline = false;
    for group in groups {
        let parts = split_mixed_chord(&group.symbols);
        if split_barline && group.is_barline() && parts.len() == 1 {
            if let Some(last) = result.last() {
                if group.symbols[0].rhythm == "barline" && last.symbols[0].rhythm != "barline" {
                    split_barline = false;
                    continue;
                }
            }
            result.pop();
        }
        let multi = parts.len() > 1;
        for part in parts {
            result.push(SymbolChord { symbols: part });
        }
        split_barline = multi && result.last().map(|g| g.is_barline()).unwrap_or(false);
    }
    result
}

/// Normalizes common-time `C` (`timeSignature/c`) and misread opening `timeSignature/2`
/// (commonly triggered by common-time `C` or cut-time in romantic piano works like Chopin Op. 28)
/// to `timeSignature/4` (4/4) when the musical texture clearly moves in quarter/eighth subdivisions.
fn normalize_common_time_signatures(symbols: &mut [EncodedSymbol]) {
    let mut quarter_or_shorter = 0usize;
    let mut half_or_longer = 0usize;
    for s in symbols.iter_mut() {
        if s.rhythm == "timeSignature/c" || s.rhythm == "timeSignature/C" {
            s.rhythm = "timeSignature/4".into();
        }
        if s.rhythm.starts_with("note_4")
            || s.rhythm.starts_with("note_8")
            || s.rhythm.starts_with("note_16")
        {
            quarter_or_shorter += 1;
        } else if s.rhythm.starts_with("note_1") || s.rhythm.starts_with("note_2") {
            half_or_longer += 1;
        }
    }
    if quarter_or_shorter >= 8 && quarter_or_shorter >= half_or_longer * 3 {
        // Convert opening (pre-first-modulation) timeSignature/2 to 4/4
        for s in symbols.iter_mut() {
            if s.rhythm == "timeSignature/2" {
                s.rhythm = "timeSignature/4".into();
            } else if s.rhythm.starts_with("timeSignature/") {
                break;
            }
        }
    }
}

/// On a piano grand staff (2 staves), normalizes spurious Bass-clef variants (`clef_F3`, `clef_F5`
/// -> `clef_F4`), replaces clipped/outlier system-start clefs (e.g. `clef_C*` from `2/4`, or isolated
/// single-system clef hallucinations when the page overwhelmingly agrees on `clef_G2`/`clef_F4`),
/// and strips redundant mid-system clef hallucinations on `staff 2` / `staff 1` (e.g. Takt 16 ledger
/// lines confusing the Bass clef).
fn normalize_grandstaff_clefs(symbols: &mut Vec<EncodedSymbol>, has_two_staves: bool) {
    if !has_two_staves {
        return;
    }

    // Standardize baritone/sub-bass F-clef variants on staff 2 to standard F4 bass clef
    for s in symbols.iter_mut() {
        if staff_of(s) == 2 && (s.rhythm == "clef_F3" || s.rhythm == "clef_F5") {
            s.rhythm = "clef_F4".into();
        }
    }

    // Split symbol indices into systems delimited by `newline`
    let mut sys_ranges: Vec<(usize, usize)> = Vec::new();
    let mut start = 0usize;
    for (i, s) in symbols.iter().enumerate() {
        if s.rhythm == "newline" {
            if i > start {
                sys_ranges.push((start, i));
            }
            start = i + 1;
        }
    }
    if start < symbols.len() {
        sys_ranges.push((start, symbols.len()));
    }
    if sys_ranges.is_empty() {
        return;
    }

    // 1. Align system-start clefs across all systems (>= 2 systems)
    if sys_ranges.len() >= 2 {
        for target_staff in [1u8, 2u8] {
            let mut initial_clefs: Vec<Option<(usize, String)>> =
                Vec::with_capacity(sys_ranges.len());
            let mut non_c_counts: HashMap<String, usize> = HashMap::new();

            for &(s0, s1) in &sys_ranges {
                let mut found: Option<(usize, String)> = None;
                for idx in s0..s1 {
                    let sym = &symbols[idx];
                    if sym.is_note_or_rest() {
                        break;
                    }
                    if sym.rhythm.starts_with("clef_") && staff_of(sym) == target_staff {
                        if found.is_none() {
                            found = Some((idx, sym.rhythm.clone()));
                            if !sym.rhythm.starts_with("clef_C") {
                                *non_c_counts.entry(sym.rhythm.clone()).or_insert(0) += 1;
                            }
                        }
                    }
                }
                initial_clefs.push(found);
            }

            let Some((dominant_clef, dom_count)) =
                non_c_counts.into_iter().max_by_key(|(_, c)| *c)
            else {
                continue;
            };

            // Require clear consensus on the page (>= 2 systems and >= 50% of systems)
            if dom_count >= 2 && dom_count * 2 >= sys_ranges.len() {
                for entry in initial_clefs.into_iter().flatten() {
                    let (idx, clef_name) = entry;
                    // Fix C-clef misreads on any staff, and also isolated outlier system-start clefs
                    // (e.g. a lone `clef_G2` on Bass staff 2 when >= 60% of systems start with `clef_F4`)
                    if clef_name.starts_with("clef_C")
                        || (target_staff == 2
                            && clef_name != dominant_clef
                            && dom_count * 5 >= sys_ranges.len() * 3)
                    {
                        symbols[idx].rhythm = dominant_clef.clone();
                    }
                }
            }
        }
    }

    // 2. Strip mid-system spurious C-clef flips on grand staff (piano does not switch to C1..C5),
    //    and drop isolated mid-system bass-clef hallucinations that are NOT paired with a return clef.
    let mut drop_mask = vec![false; symbols.len()];
    for &(s0, s1) in &sys_ranges {
        let mut seen_note_s1 = false;
        let mut seen_note_s2 = false;
        let mut active_s2_clef = "clef_F4".to_string();
        for idx in s0..s1 {
            let sym = &symbols[idx];
            let snum = staff_of(sym);
            if sym.is_note_or_rest() {
                if snum == 1 {
                    seen_note_s1 = true;
                } else {
                    seen_note_s2 = true;
                }
                continue;
            }
            if sym.rhythm.starts_with("clef_") {
                if snum == 1 && seen_note_s1 && sym.rhythm.starts_with("clef_C") {
                    drop_mask[idx] = true;
                } else if snum == 2 {
                    if !seen_note_s2 {
                        active_s2_clef = sym.rhythm.clone();
                    } else if sym.rhythm.starts_with("clef_C") || sym.rhythm == active_s2_clef {
                        // Drop spurious C-clef or redundant repeat of current F4 clef mid-system
                        drop_mask[idx] = true;
                    } else {
                        // Mid-system staff-2 clef switch (e.g. F4 -> G2): only keep if sustained
                        // (another mid-system clef switches back, or next system also stays G2)
                        let next_switch = ((idx + 1)..s1)
                            .any(|k| symbols[k].rhythm.starts_with("clef_") && staff_of(&symbols[k]) == 2);
                        if !next_switch && sym.rhythm == "clef_G2" {
                            // Inspect nearby staff-2 pitches after idx; genuine mid-bar treble LH switches
                            // put notes above E4, whereas high bass ledger-line hallucinations stay in G3..D4.
                            let mut note_samples = 0usize;
                            let mut treble_range = 0usize;
                            for k in (idx + 1)..s1 {
                                let ns = &symbols[k];
                                if staff_of(ns) == 2 && ns.is_note_or_rest() {
                                    if let Some((_, _, oct)) = parse_pitch(&ns.pitch, &ns.lift) {
                                        note_samples += 1;
                                        if oct >= 4 {
                                            treble_range += 1;
                                        }
                                        if note_samples >= 4 {
                                            break;
                                        }
                                    }
                                }
                            }
                            if note_samples > 0 && treble_range == 0 {
                                drop_mask[idx] = true;
                            } else {
                                active_s2_clef = sym.rhythm.clone();
                            }
                        } else {
                            active_s2_clef = sym.rhythm.clone();
                        }
                    }
                }
            }
        }
    }
    if drop_mask.iter().any(|&d| d) {
        let mut kept = Vec::with_capacity(symbols.len());
        for (i, s) in symbols.drain(..).enumerate() {
            if !drop_mask[i] {
                kept.push(s);
            }
        }
        *symbols = kept;
    }
}

/// Computes voice-alignment error `(break_count, total_gap_and_mismatch)` for a single measure
/// using `GroupClock`. A musically synchronized measure (including genuine triplets like 3x1/12
/// against 1/4) has `(0, 0)`, whereas spurious triplets caused by printed fingerings ("3" over
/// 16th-note runs, e.g., 8x1/24 against 1/2) produce large alignment breaks that vanish to `(0, 0)`
/// when de-tupletized via `remove_tuplet()`.
fn measure_voice_sync_error(measure_groups: &[SymbolChord]) -> (usize, Rational) {
    let mut clock = GroupClock::new();
    let mut breaks = 0usize;
    let mut err_sum = Rational::ZERO;

    for g in measure_groups {
        if !g.symbols.iter().any(|s| s.is_note_or_rest()) {
            continue;
        }
        let gap = clock.wait_for_voices(g);
        if gap.is_positive() {
            breaks += 1;
            err_sum = err_sum.add(gap);
        }
        clock.advance(g);
    }

    let max_end = clock
        .voice_free
        .values()
        .copied()
        .max()
        .unwrap_or(clock.time);

    for &end in clock.voice_free.values() {
        if end < max_end {
            breaks += 1;
            err_sum = err_sum.add(max_end.sub(end));
        }
    }

    (breaks, err_sum)
}

fn is_standard_measure_fraction(r: Rational) -> bool {
    matches!(
        (r.num, r.den),
        (1, 1) | (3, 4) | (1, 2) | (3, 8) | (9, 8) | (3, 2) | (1, 4) | (5, 4) | (6, 4)
    )
}

/// Removes spurious triplets caused by printed fingerings ("3") over 8th/16th runs when
/// de-tupletizing strictly improves polyphonic voice alignment (or fixes an incomplete single-voice
/// run into a standard bar length). Real triplets (where alignment is already clean) are untouched.
fn fix_spurious_tuplets(groups: &mut [SymbolChord]) {
    // Identify measure/system slices [m0..m1)
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    let mut m_start = 0usize;
    for (i, g) in groups.iter().enumerate() {
        let is_boundary = g.is_barline()
            || g.symbols
                .first()
                .map(|s| s.rhythm == "newline")
                .unwrap_or(false);
        if is_boundary {
            if i > m_start {
                ranges.push((m_start, i));
            }
            m_start = i + 1;
        }
    }
    if m_start < groups.len() {
        ranges.push((m_start, groups.len()));
    }

    for (m0, m1) in ranges {
        let slice = &mut groups[m0..m1];

        // Collect all positions present and which ones have tuplet symbols
        let mut all_positions: HashSet<String> = HashSet::new();
        let mut tuplet_positions: HashMap<String, (usize, u32)> = HashMap::new(); // pos -> (count, actual_notes)

        for g in slice.iter() {
            for s in &g.symbols {
                if s.is_note_or_rest() && !s.rhythm.contains('G') && !s.rhythm.ends_with('m') {
                    let pos = if s.position == NONOTE || s.position.is_empty() {
                        "upper".to_string()
                    } else {
                        s.position.clone()
                    };
                    all_positions.insert(pos.clone());
                    let d = s.get_duration();
                    if d.actual_notes != d.normal_notes {
                        let entry = tuplet_positions.entry(pos).or_insert((0, d.actual_notes));
                        entry.0 += 1;
                    }
                }
            }
        }

        if tuplet_positions.is_empty() {
            continue;
        }

        if all_positions.len() >= 2 {
            // Polyphonic / Grand-staff measure: test each tuplet-bearing position against GroupClock!
            let mut base_err = measure_voice_sync_error(slice);
            if base_err.0 == 0 {
                continue; // Already perfectly synchronized (e.g. genuine triplets!)
            }

            let mut pos_list: Vec<String> = tuplet_positions.keys().cloned().collect();
            pos_list.sort();

            // Run up to 2 passes so fixing the primary voice (e.g. upper note_24 -> note_16)
            // unlocks cleanup of any secondary voice's orphan tuplet (e.g. lower note_12 -> note_8)!
            for _pass in 0..2 {
                let mut improved = false;
                for pos in &pos_list {
                    let mut candidate: Vec<SymbolChord> = slice.to_vec();
                    let mut changed_any = false;
                    for g in &mut candidate {
                        for s in &mut g.symbols {
                            let sp = if s.position == NONOTE || s.position.is_empty() {
                                "upper"
                            } else {
                                s.position.as_str()
                            };
                            if sp == pos.as_str()
                                && s.is_note_or_rest()
                                && !s.rhythm.contains('G')
                            {
                                let d = s.get_duration();
                                if d.actual_notes != d.normal_notes {
                                    *s = s.remove_tuplet();
                                    changed_any = true;
                                }
                            }
                        }
                    }
                    if !changed_any {
                        continue;
                    }
                    let cand_err = measure_voice_sync_error(&candidate);
                    if cand_err < base_err {
                        slice.clone_from_slice(&candidate);
                        base_err = cand_err;
                        improved = true;
                    }
                }
                if !improved || base_err.0 == 0 {
                    break;
                }
            }
        } else {
            // Single-voice measure: only de-tupletize if count is NOT divisible by actual_notes
            // AND converting yields an exact standard measure duration.
            let Some((pos, (count, actual))) = tuplet_positions.into_iter().next() else {
                continue;
            };
            if actual > 1 && count % (actual as usize) != 0 {
                let mut candidate: Vec<SymbolChord> = slice.to_vec();
                let mut total_after = Rational::ZERO;
                for g in &mut candidate {
                    for s in &mut g.symbols {
                        let sp = if s.position == NONOTE || s.position.is_empty() {
                            "upper"
                        } else {
                            s.position.as_str()
                        };
                        if sp == pos && s.is_note_or_rest() && !s.rhythm.contains('G') {
                            let d = s.get_duration();
                            if d.actual_notes != d.normal_notes {
                                *s = s.remove_tuplet();
                            }
                        }
                    }
                    let d = g.get_duration();
                    if d.is_positive() {
                        total_after = total_after.add(d);
                    }
                }
                if is_standard_measure_fraction(total_after) {
                    slice.clone_from_slice(&candidate);
                }
            }
        }
    }
}

fn find_division_and_nominators(
    groups: &[SymbolChord],
    system_bar_counts: &[usize],
) -> (i64, Rational, Vec<Rational>) {
    let mut durations: Vec<Rational> = vec![Rational::new(1, 4)];
    let mut clock = GroupClock::new();
    let mut measure_has_notes = false;
    let mut segments: Vec<Vec<Rational>> = vec![Vec::new()];
    let mut has_ts = false;
    let mut pre_ts_leading = false;

    // Also track total musical duration per system (delimited by `newline`) so we can cross-check
    // against visual grand-staff barline counts (`system_bar_counts`) when homr misses barlines!
    let mut sys_idx = 0usize;
    let mut cur_sys_dur = Rational::ZERO;
    let mut visual_meter_votes: Vec<Rational> = Vec::new();

    let flush_measure = |clock: &mut GroupClock,
                         measure_has_notes: &mut bool,
                         cur_sys_dur: &mut Rational,
                         segments: &mut Vec<Vec<Rational>>| {
        if *measure_has_notes {
            let m_len = clock
                .voice_free
                .values()
                .copied()
                .max()
                .unwrap_or(clock.time);
            if m_len.is_positive() {
                segments.last_mut().unwrap().push(m_len);
                *cur_sys_dur = cur_sys_dur.add(m_len);
            }
            *clock = GroupClock::new();
            *measure_has_notes = false;
        }
    };

    let flush_system_visual_vote = |sys_idx: &mut usize,
                                    cur_sys_dur: &mut Rational,
                                    visual_meter_votes: &mut Vec<Rational>| {
        if let Some(&vbars) = system_bar_counts.get(*sys_idx) {
            if vbars >= 2 && cur_sys_dur.is_positive() {
                let per_bar = cur_sys_dur.mul(Rational::new(1, vbars as i64));
                let matched = if is_standard_measure_fraction(per_bar) {
                    Some(per_bar)
                } else {
                    // Tolerate a single missed 16th/8th note per system when matching visual barlines
                    let per_f = per_bar.num as f64 / per_bar.den.max(1) as f64;
                    let std_cands = [
                        Rational::ONE,
                        Rational::new(3, 4),
                        Rational::new(1, 2),
                        Rational::new(3, 8),
                        Rational::new(6, 4),
                    ];
                    std_cands.into_iter().find(|c| {
                        let cf = c.num as f64 / c.den as f64;
                        (per_f - cf).abs() <= 0.065
                    })
                };
                if let Some(m_frac) = matched {
                    for _ in 0..vbars {
                        visual_meter_votes.push(m_frac);
                    }
                }
            }
        }
        *sys_idx += 1;
        *cur_sys_dur = Rational::ZERO;
    };

    for chord in groups {
        let first = match chord.symbols.first() {
            Some(s) => s,
            None => continue,
        };
        if first.rhythm == "newline" {
            flush_measure(&mut clock, &mut measure_has_notes, &mut cur_sys_dur, &mut segments);
            flush_system_visual_vote(&mut sys_idx, &mut cur_sys_dur, &mut visual_meter_votes);
        } else if first.rhythm.starts_with("timeSignature") {
            flush_measure(&mut clock, &mut measure_has_notes, &mut cur_sys_dur, &mut segments);
            if has_ts {
                segments.push(Vec::new());
            } else if !segments.last().unwrap().is_empty() {
                // Measure 1 omitted `timeSignature/*` before this mid-piece meter change:
                // keep segment[0] for opening meter inference and push segment[1] for this token!
                pre_ts_leading = true;
                segments.push(Vec::new());
            }
            has_ts = true;
        } else if chord.is_barline() {
            flush_measure(&mut clock, &mut measure_has_notes, &mut cur_sys_dur, &mut segments);
        } else if chord.symbols.iter().any(|s| s.is_note_or_rest()) {
            for sym in &chord.symbols {
                if sym.is_note_or_rest() {
                    let f = sym.get_duration().fraction;
                    if f.is_positive() {
                        durations.push(f);
                    }
                }
            }
            clock.wait_for_voices(chord);
            clock.advance(chord);
            measure_has_notes = true;
        }
    }
    flush_measure(&mut clock, &mut measure_has_notes, &mut cur_sys_dur, &mut segments);
    flush_system_visual_vote(&mut sys_idx, &mut cur_sys_dur, &mut visual_meter_votes);

    if !visual_meter_votes.is_empty() {
        if let Some(first_seg) = segments.first_mut() {
            first_seg.extend(visual_meter_votes);
        }
    }

    let mut common: u64 = 4;
    for d in &durations {
        if d.is_positive() {
            let den = d.den as u64;
            let mut rem = den;
            for p in [2u64, 3, 5, 7] {
                while rem % p == 0 {
                    rem /= p;
                }
            }
            if rem == 1 && den <= 256 {
                let candidate = lcm(common, den);
                if candidate <= 13440 {
                    common = candidate;
                }
            }
        }
    }
    let division = (common as i64).max(4);

    let all_measures: Vec<Rational> = segments
        .iter()
        .flat_map(|s| s.iter().copied())
        .collect();
    if all_measures.is_empty() {
        let fallback = vec![Rational::ONE; segments.len()];
        return (division, Rational::ONE, fallback);
    }
    let factor_overlong_measure = |r: Rational| -> Rational {
        // Real musical meters never exceed 6/4 (3/2 whole notes) per measure;
        // anything >= 2 whole notes (e.g. 8/4 = 2/1, 12/4 = 3/1, 9/4) is multiple bars with missed barlines!
        if r <= Rational::new(3, 2) {
            return r;
        }
        // Check exact multiples of standard meters: 4/4 (1/1), 3/4, 2/4 (1/2), 3/8
        let candidates = [
            Rational::ONE,
            Rational::new(3, 4),
            Rational::new(1, 2),
            Rational::new(3, 8),
        ];
        for cand in candidates {
            // r / cand == (r.num * cand.den) / (r.den * cand.num) is an integer >= 2
            let num = r.num * cand.den;
            let den = r.den * cand.num;
            if den > 0 && num % den == 0 && (num / den) >= 2 {
                return cand;
            }
        }
        Rational::ONE
    };

    let pick_typical_measure = |vals: &[Rational]| -> Rational {
        let mut counts: HashMap<Rational, usize> = HashMap::new();
        for &v in vals {
            let norm = factor_overlong_measure(v);
            *counts.entry(norm).or_insert(0) += 1;
        }
        // Prefer universal musical meters (4/4, 3/4=6/8, 2/4, 3/8) over rare odd meters (5/4, 6/4, 9/8)
        // unless the odd meter clearly represents >= 55% of all measures (prevents 1-2 messy handwritten bars
        // from skewing a 4/4 or 3/4 piece into 5/4 or 6/4!).
        let total_votes: usize = counts.values().sum();
        let meter_tier = |r: Rational| -> u8 {
            match (r.num, r.den) {
                (1, 1) | (3, 4) | (1, 2) | (3, 8) => 2,
                (9, 8) | (3, 2) | (1, 4) | (5, 4) => 1,
                _ => 0,
            }
        };
        let eff_tier = |r: Rational, c: usize| -> u8 {
            let t = meter_tier(r);
            if t == 1 && total_votes >= 3 && c * 100 >= total_votes * 55 {
                2 // genuine odd-meter piece (e.g. Take Five 5/4)
            } else {
                t
            }
        };
        counts
            .into_iter()
            .max_by(|&(r1, c1), &(r2, c2)| {
                eff_tier(r1, c1)
                    .cmp(&eff_tier(r2, c2))
                    .then_with(|| c1.cmp(&c2))
                    .then_with(|| r2.cmp(&r1)) // on tie, prefer smaller (non-overfull) measure!
            })
            .map(|(r, _)| r)
            .unwrap_or(Rational::ONE)
    };

    let mut following = pick_typical_measure(&all_measures);

    let mut nominators: Vec<Rational> = Vec::with_capacity(segments.len());
    for seg in segments.into_iter().rev() {
        if !seg.is_empty() {
            following = pick_typical_measure(&seg);
        }
        nominators.push(following);
    }
    nominators.reverse();
    let opening_nom = nominators.first().copied().unwrap_or(Rational::ONE);
    let ts_nominators = if pre_ts_leading && nominators.len() > 1 {
        nominators[1..].to_vec()
    } else {
        nominators
    };

    (division, opening_nom, ts_nominators)
}

fn build_note_or_rest(
    sym: &EncodedSymbol,
    layer: u8,
    is_chord: bool,
    division: i64,
    default_beats: i64,
) -> NoteItem {
    let dur = sym.get_duration();
    let is_grace = sym.rhythm.contains('G');
    let pitch = parse_pitch(&sym.pitch, &sym.lift);
    let is_measure_rest = pitch.is_none() && dur.fraction.num == 0 && !is_grace;

    let (duration_ticks, note_type) = if is_grace {
        (None, Some(duration_type_name(dur.kern)))
    } else if dur.fraction.num > 0 {
        let base_k = if dur.kern == 0 { 1 } else { dur.kern };
        let ticks = dur.fraction.mul_int(division).max(1);
        (Some(ticks), Some(duration_type_name(base_k)))
    } else {
        (Some(default_beats.max(1)), Some("breve"))
    };

    let time_mod = if dur.actual_notes != dur.normal_notes {
        Some((dur.actual_notes, dur.normal_notes))
    } else {
        None
    };

    let staff = staff_of(sym);
    let mut articulations = Vec::new();
    let mut ornaments = Vec::new();
    let mut fermata = false;
    let mut arpeggiate = false;
    let mut slur_start = false;
    let mut slur_stop = false;

    if !sym.articulation.starts_with("dynamic") {
        for art in sym.articulation.split('_') {
            match art {
                "" | "." | "_" => {}
                "fermata" => fermata = true,
                "arpeggiate" => arpeggiate = true,
                "accent" => articulations.push("accent".into()),
                "accentStrong" => articulations.push("strong-accent".into()),
                "staccato" => articulations.push("staccato".into()),
                "staccatissimo" => articulations.push("staccatissimo".into()),
                "tenuto" => articulations.push("tenuto".into()),
                "breathMark" => articulations.push("breath-mark".into()),
                "caesura" => articulations.push("caesura".into()),
                "trill" => ornaments.push("trill-mark".into()),
                "turn" => ornaments.push("inverted-turn".into()),
                "mordent" => ornaments.push("mordent".into()),
                "slurStart" => slur_start = true,
                "slurStop" => slur_stop = true,
                _ => {}
            }
        }
    }

    match sym.slur.as_str() {
        "slurStart" => slur_start = true,
        "slurStop" => slur_stop = true,
        "slurStart_slurStop" => {
            slur_stop = true;
            slur_start = true;
        }
        _ => {}
    }

    NoteItem {
        is_chord,
        is_grace,
        is_measure_rest,
        pitch,
        duration: duration_ticks,
        note_type,
        dots: dur.dots,
        time_mod,
        voice: xml_voice(staff, layer),
        staff,
        position: sym.position.clone(),
        beams: Vec::new(),
        articulations,
        ornaments,
        fermata,
        arpeggiate,
        slur_start,
        slur_stop,
        tie_start: false,
        tie_stop: false,
        tuplet_start: false,
        tuplet_stop: false,
    }
}

fn build_note_chord(
    chord: &SymbolChord,
    division: i64,
    default_beats: i64,
    chord_duration: Rational,
) -> Vec<MeasureItem> {
    let max_dur = chord
        .symbols
        .iter()
        .map(|s| s.get_duration().fraction)
        .max()
        .unwrap_or(Rational::ZERO);

    let mut by_dur: BTreeMap<Rational, Vec<&EncodedSymbol>> = BTreeMap::new();
    for sym in &chord.symbols {
        let d = sym.get_duration();
        let frac = if sym.rhythm.contains('G') {
            Rational::ZERO
        } else if d.fraction.num == 0 {
            max_dur
        } else {
            d.fraction
        };
        by_dur.entry(frac).or_default().push(sym);
    }

    let mut items: Vec<MeasureItem> = Vec::new();
    let total_groups = by_dur.len();
    let mut largest_key = Rational::ZERO;

    for (i, (group_dur, syms)) in by_dur.into_iter().enumerate() {
        if group_dur > largest_key {
            largest_key = group_dur;
        }
        let notes: Vec<&EncodedSymbol> = syms
            .iter()
            .copied()
            .filter(|s| s.pitch != EMPTY && s.pitch != NONOTE)
            .collect();
        let rests: Vec<&EncodedSymbol> = syms
            .iter()
            .copied()
            .filter(|s| s.pitch == EMPTY || s.pitch == NONOTE)
            .collect();

        let mut is_first = true;
        for n in &notes {
            items.push(MeasureItem::Note(build_note_or_rest(
                n,
                (i as u8).min(3),
                !is_first,
                division,
                default_beats,
            )));
            is_first = false;
        }

        if !rests.is_empty() && group_dur.is_positive() {
            if !notes.is_empty() {
                items.push(MeasureItem::Backup(group_dur.mul_int(division).max(1)));
            }
            items.push(MeasureItem::Note(build_note_or_rest(
                rests[0],
                (i as u8).min(3),
                false,
                division,
                default_beats,
            )));
        }

        if i + 1 != total_groups && group_dur.is_positive() {
            items.push(MeasureItem::Backup(group_dur.mul_int(division).max(1)));
        }
    }

    if chord_duration < largest_key {
        let back = largest_key.sub(chord_duration).mul_int(division);
        if back > 0 {
            items.push(MeasureItem::Backup(back));
        }
    } else if chord_duration > largest_key {
        let fwd = chord_duration.sub(largest_key).mul_int(division);
        if fwd > 0 {
            items.push(MeasureItem::Forward(fwd));
        }
    }

    items
}

fn build_measure_rest_item(staff: u8, nominator: Rational, division: i64) -> NoteItem {
    NoteItem {
        is_chord: false,
        is_grace: false,
        is_measure_rest: true,
        pitch: None,
        duration: Some(nominator.mul_int(division).max(1)),
        note_type: None,
        dots: 0,
        time_mod: None,
        voice: xml_voice(staff, 0),
        staff,
        position: if staff == 2 {
            "lower".into()
        } else {
            "upper".into()
        },
        beams: Vec::new(),
        articulations: Vec::new(),
        ornaments: Vec::new(),
        fermata: false,
        arpeggiate: false,
        slur_start: false,
        slur_stop: false,
        tie_start: false,
        tie_stop: false,
        tuplet_start: false,
        tuplet_stop: false,
    }
}

#[derive(Debug, Clone)]
struct TimedChordEvent {
    staff: u8,
    voice: u8,
    start: i64,
    dur: i64,
    notes: Vec<NoteItem>,
}

/// Measure-by-measure rhythm validation, voice separation, automatic tuplet brackets,
/// automatic classical beaming, and missed-barline auto-splitting!
/// Returns 1 measure normally, or 2+ measures if a missed barline merged multiple complete measures.
fn finalize_measure(
    items: Vec<MeasureItem>,
    expected_ticks: i64,
    beam_group_ticks: i64,
    division: i64,
    is_pickup_allowed: bool,
    has_two_staves: bool,
) -> Vec<Vec<MeasureItem>> {
    // 1. Separate non-note structural elements (attributes, dynamics, left/right barlines)
    let mut left_barlines: Vec<MeasureItem> = Vec::new();
    let mut right_barlines: Vec<MeasureItem> = Vec::new();
    let mut header_items: Vec<MeasureItem> = Vec::new();
    let mut events: Vec<TimedChordEvent> = Vec::new();

    let mut cur_time: i64 = 0;
    let mut last_start: i64 = 0;

    for item in items {
        match item {
            MeasureItem::Backup(d) => cur_time = (cur_time - d).max(0),
            MeasureItem::Forward(d) => cur_time += d,
            MeasureItem::Barline { ref location, .. } => {
                if location == "left" {
                    left_barlines.push(item);
                } else {
                    right_barlines.push(item);
                }
            }
            MeasureItem::Attributes(_) | MeasureItem::Dynamic { .. } => {
                header_items.push(item);
            }
            MeasureItem::Note(n) => {
                let dur = n.duration.unwrap_or(0);
                let start = if n.is_chord { last_start } else { cur_time };
                if n.is_chord {
                    if let Some(prev) = events.last_mut() {
                        if prev.staff == n.staff && prev.start == start && prev.dur == dur {
                            prev.notes.push(n);
                            continue;
                        }
                    }
                    events.push(TimedChordEvent {
                        staff: n.staff,
                        voice: n.voice,
                        start,
                        dur,
                        notes: vec![n],
                    });
                } else {
                    last_start = start;
                    cur_time += dur;
                    events.push(TimedChordEvent {
                        staff: n.staff,
                        voice: n.voice,
                        start,
                        dur,
                        notes: vec![n],
                    });
                }
            }
        }
    }

    if events.is_empty() {
        let mut out = left_barlines;
        out.extend(header_items);
        out.extend(right_barlines);
        return vec![out];
    }

    // 1b. Missed-barline auto-split: if a single measure spans >= ~1.85x expected_ticks
    // (e.g. 2, 3, or more bars merged because barlines were missed), split cleanly at every
    // `expected_ticks` boundary! If an individual note/chord crosses the barline, split it
    // cleanly with a tie so valid MusicXML 4.0 and exact rhythm are preserved.
    let mut event_slices: Vec<Vec<TimedChordEvent>> = Vec::new();
    let mut remaining = events;
    let mut splits_done = 0usize;
    while expected_ticks > 0 && splits_done < 32 {
        let max_end = remaining
            .iter()
            .map(|e| e.start + e.dur)
            .max()
            .unwrap_or(0);
        // Only split into multiple measures if BOTH the end timestamp AND actual note/rest
        // durations in a single non-overlapping voice track genuinely exceed a single bar
        // (> 1.33x expected_ticks). Partition per staff into greedy non-overlapping interval
        // tracks so a 2/4 bar with RH 8ths (8 ticks) + RH 16ths (8 ticks) has max_real_dur = 8,
        // NOT 16, and is NEVER falsely split in two!
        let mut by_staff_tmp: BTreeMap<u8, Vec<&TimedChordEvent>> = BTreeMap::new();
        for e in &remaining {
            by_staff_tmp.entry(e.staff).or_default().push(e);
        }
        let mut max_real_dur: i64 = 0;
        let mut total_tracks: usize = 0;
        let mut has_single_bar_track = false;
        let mut staff_max_durs: Vec<i64> = Vec::new();
        let min_single = (expected_ticks * 3) / 4;
        let max_single = expected_ticks + (expected_ticks / 4);
        for mut st_evs in by_staff_tmp.into_values() {
            st_evs.sort_by_key(|e| (e.start, std::cmp::Reverse(e.dur)));
            let mut track_starts: Vec<i64> = Vec::new();
            let mut track_ends: Vec<i64> = Vec::new();
            let mut track_durs: Vec<i64> = Vec::new();
            for e in st_evs {
                if let Some(ti) = track_ends.iter().position(|&end| end <= e.start) {
                    track_ends[ti] = e.start + e.dur;
                    track_durs[ti] += e.dur;
                } else {
                    track_starts.push(e.start);
                    track_ends.push(e.start + e.dur);
                    track_durs.push(e.dur);
                }
            }
            total_tracks += track_durs.len();
            for ((&t_start, &t_end), &t_dur) in track_starts
                .iter()
                .zip(track_ends.iter())
                .zip(track_durs.iter())
            {
                if t_start <= expected_ticks / 4
                    && t_dur >= min_single
                    && t_dur <= max_single
                    && t_end <= max_single
                {
                    has_single_bar_track = true;
                }
            }
            if let Some(&m) = track_durs.iter().max() {
                max_real_dur = max_real_dur.max(m);
                staff_max_durs.push(m);
            }
        }
        let has_single_bar_concurrent_track = (total_tracks >= 2 && has_single_bar_track)
            || (staff_max_durs.len() >= 2
                && staff_max_durs
                    .iter()
                    .any(|&d| d >= min_single && d <= max_single));
        if has_single_bar_concurrent_track
            && max_real_dur <= expected_ticks * 2 + (expected_ticks / 4)
        {
            break;
        }
        if max_end <= expected_ticks + (expected_ticks / 3)
            || max_real_dur <= expected_ticks + (expected_ticks / 3)
        {
            break;
        }
        let has_before = remaining.iter().any(|e| e.start < expected_ticks);
        let has_after = remaining
            .iter()
            .any(|e| e.start >= expected_ticks || (e.start + e.dur) > expected_ticks);
        if !has_before || !has_after {
            break;
        }
        let mut head: Vec<TimedChordEvent> = Vec::new();
        let mut tail: Vec<TimedChordEvent> = Vec::new();
        for mut ev in remaining {
            if ev.start + ev.dur <= expected_ticks {
                head.push(ev);
            } else if ev.start >= expected_ticks {
                ev.start -= expected_ticks;
                tail.push(ev);
            } else {
                // Event crosses the restored barline -> split cleanly with a tie!
                let head_dur = (expected_ticks - ev.start).max(1);
                let tail_dur = ((ev.start + ev.dur) - expected_ticks).max(1);
                let (head_type, head_dots) = ticks_to_note_type_dots(head_dur, division);
                let (tail_type, tail_dots) = ticks_to_note_type_dots(tail_dur, division);

                let mut head_ev = ev.clone();
                head_ev.dur = head_dur;
                for n in &mut head_ev.notes {
                    n.duration = Some(head_dur);
                    n.note_type = Some(head_type);
                    n.dots = head_dots;
                    n.time_mod = None;
                    if n.pitch.is_some() {
                        n.tie_start = true;
                    }
                }
                head.push(head_ev);

                let mut tail_ev = ev;
                tail_ev.start = 0;
                tail_ev.dur = tail_dur;
                for n in &mut tail_ev.notes {
                    n.duration = Some(tail_dur);
                    n.note_type = Some(tail_type);
                    n.dots = tail_dots;
                    n.time_mod = None;
                    n.slur_start = false;
                    if n.pitch.is_some() {
                        n.tie_stop = true;
                    }
                }
                tail.push(tail_ev);
            }
        }
        event_slices.push(head);
        remaining = tail;
        splits_done += 1;
    }
    event_slices.push(remaining);

    let total_slices = event_slices.len();
    let mut finalized_measures: Vec<Vec<MeasureItem>> = Vec::with_capacity(total_slices);

    for (slice_idx, slice_events) in event_slices.into_iter().enumerate() {
        // 2. Rebalance non-overlapping voices per staff
        let mut by_staff: BTreeMap<u8, Vec<TimedChordEvent>> = BTreeMap::new();
        for ev in slice_events {
            by_staff.entry(ev.staff).or_default().push(ev);
        }

        let mut by_voice: BTreeMap<(u8, u8), Vec<TimedChordEvent>> = BTreeMap::new();

        for (staff, mut staff_events) in by_staff {
            let max_pitch_key = |ev: &TimedChordEvent| -> i32 {
                ev.notes
                    .iter()
                    .filter_map(|n| n.pitch)
                    .map(|(step, alter, oct)| {
                        let semi = match step {
                            'C' => 0,
                            'D' => 2,
                            'E' => 4,
                            'F' => 5,
                            'G' => 7,
                            'A' => 9,
                            'B' => 11,
                            _ => 0,
                        };
                        (oct as i32) * 12 + semi + (alter as i32)
                    })
                    .max()
                    .unwrap_or(-1)
            };
            staff_events.sort_by_key(|e| {
                let prefers_second = e
                    .notes
                    .first()
                    .map(|n| n.position.ends_with('2'))
                    .unwrap_or(false);
                (
                    e.start,
                    prefers_second,
                    std::cmp::Reverse(e.dur),
                    std::cmp::Reverse(max_pitch_key(e)),
                )
            });
            let mut active: Vec<(i64, u8)> = Vec::new();
            for mut ev in staff_events {
                active.retain(|&(end, _)| end > ev.start);
                let used: HashSet<u8> = active.iter().map(|&(_, v)| v).collect();
                let prefers_second = ev
                    .notes
                    .first()
                    .map(|n| n.position.ends_with('2'))
                    .unwrap_or(false);
                let mut voice_no: u8 = if prefers_second { 2 } else { 1 };
                if used.contains(&voice_no) {
                    voice_no = 1;
                    while used.contains(&voice_no) && voice_no < 4 {
                        voice_no += 1;
                    }
                }
                active.push((ev.start + ev.dur, voice_no));
                let v_num = xml_voice(staff, voice_no - 1);
                ev.voice = v_num;
                for n in &mut ev.notes {
                    n.voice = v_num;
                }
                by_voice.entry((staff, v_num)).or_default().push(ev);
            }
        }

        // Ensure grand-staff slices always contain both staff 1 and staff 2 so an empty
        // treble (or bass) staff gets a canonical full-measure rest ordered Staff 1 -> <backup> -> Staff 2.
        if has_two_staves {
            let has_s1 = by_voice.keys().any(|&(st, _)| st == 1);
            let has_s2 = by_voice.keys().any(|&(st, _)| st == 2);
            if has_s1 != has_s2 {
                let max_staff_dur = by_voice
                    .values()
                    .map(|evs| evs.iter().map(|e| e.start + e.dur).max().unwrap_or(0))
                    .max()
                    .unwrap_or(0);
                let is_pickup_bar = is_pickup_allowed
                    && slice_idx == 0
                    && max_staff_dur > 0
                    && expected_ticks > 0
                    && max_staff_dur < expected_ticks;
                let rest_ticks = if is_pickup_bar {
                    max_staff_dur
                } else if expected_ticks > 0 {
                    expected_ticks
                } else {
                    max_staff_dur.max(1)
                };
                let missing_staff: u8 = if !has_s1 { 1 } else { 2 };
                let voice = xml_voice(missing_staff, 0);
                let (note_type, dots) = if is_pickup_bar {
                    let (nt, d) = ticks_to_note_type_dots(rest_ticks, division);
                    (Some(nt), d)
                } else {
                    (None, 0)
                };
                let rest_note = NoteItem {
                    is_chord: false,
                    is_grace: false,
                    is_measure_rest: !is_pickup_bar,
                    pitch: None,
                    duration: Some(rest_ticks),
                    note_type,
                    dots,
                    time_mod: None,
                    voice,
                    staff: missing_staff,
                    position: if missing_staff == 2 {
                        "lower".into()
                    } else {
                        "upper".into()
                    },
                    beams: Vec::new(),
                    articulations: Vec::new(),
                    ornaments: Vec::new(),
                    fermata: false,
                    arpeggiate: false,
                    slur_start: false,
                    slur_stop: false,
                    tie_start: false,
                    tie_stop: false,
                    tuplet_start: false,
                    tuplet_stop: false,
                };
                by_voice.insert(
                    (missing_staff, voice),
                    vec![TimedChordEvent {
                        staff: missing_staff,
                        voice,
                        start: 0,
                        dur: rest_ticks,
                        notes: vec![rest_note],
                    }],
                );
            }
        }

        // 3. Measure-by-measure rhythm validation, visual tuplet brackets & automatic beaming
        let mut out: Vec<MeasureItem> = Vec::new();
        if slice_idx == 0 {
            out.extend(left_barlines.clone());
            out.extend(header_items.clone());
        }

        let total_voices = by_voice.len();
        for (v_idx, ((_staff, _voice), mut v_events)) in by_voice.into_iter().enumerate() {
            if v_events.is_empty() {
                continue;
            }

            if expected_ticks > 0 {
                repair_overfull_voice(
                    &mut v_events,
                    expected_ticks,
                    is_pickup_allowed && slice_idx == 0,
                );
            }

            // Mark visual `<tuplet type="start"/>` and `<tuplet type="stop"/>` brackets!
            if division > 0 {
                apply_tuplets(&mut v_events, division);
            }

            // Add classical beams (8th, 16th, 32nd) grouped by beat
            if beam_group_ticks > 0 {
                apply_beaming(&mut v_events, beam_group_ticks);
            }

            // Emit this voice cleanly from t = 0
            let mut cursor_t: i64 = 0;
            for ev in v_events {
                if ev.start > cursor_t {
                    out.push(MeasureItem::Forward(ev.start - cursor_t));
                    cursor_t = ev.start;
                }
                let is_grace_only = ev.notes.iter().all(|n| n.is_grace);
                for (ni, mut note) in ev.notes.into_iter().enumerate() {
                    note.is_chord = ni > 0 && !note.is_grace;
                    out.push(MeasureItem::Note(note));
                }
                if !is_grace_only {
                    cursor_t += ev.dur;
                }
            }

            if v_idx + 1 < total_voices && cursor_t > 0 {
                out.push(MeasureItem::Backup(cursor_t));
            }
        }

        if slice_idx + 1 == total_slices {
            out.extend(right_barlines.clone());
        }
        finalized_measures.push(out);
    }

    finalized_measures
}

fn ticks_to_note_type_dots(ticks: i64, division: i64) -> (&'static str, u32) {
    let div = division.max(1);
    let table: &[(&'static str, u32, i64, i64)] = &[
        ("whole", 0, 1, 1),
        ("half", 1, 3, 4),
        ("half", 0, 1, 2),
        ("quarter", 1, 3, 8),
        ("quarter", 0, 1, 4),
        ("eighth", 1, 3, 16),
        ("eighth", 0, 1, 8),
        ("16th", 1, 3, 32),
        ("16th", 0, 1, 16),
        ("32nd", 0, 1, 32),
    ];
    let mut best = ("quarter", 0u32);
    let mut best_diff = i64::MAX;
    for &(nt, dots, num, den) in table {
        let cand = (div * num) / den;
        if cand <= 0 {
            continue;
        }
        let diff = (cand - ticks).abs();
        if diff < best_diff {
            best_diff = diff;
            best = (nt, dots);
        }
    }
    best
}

fn is_power_of_two_u64(v: u64) -> bool {
    v > 0 && (v & (v - 1)) == 0
}

/// Checks whether `ticks / division` reduces to a power-of-two denominator (i.e. ends cleanly
/// on a non-tuplet beat grid like 1/8, 1/4, 1/2, 1/1).
fn lands_on_beat_grid(ticks: i64, division: i64) -> bool {
    if ticks <= 0 || division <= 0 {
        return false;
    }
    let g = gcd(ticks as u64, division as u64);
    let den = (division as u64) / g;
    is_power_of_two_u64(den)
}

/// Marks `<tuplet type="start"/>` and `<tuplet type="stop"/>` on consecutive tuplet notes/rests
/// within a voice (exact Rust port of homr's `TupletParser`), so OSMD renders the visual "3"
/// numeral and bracket whenever `<time-modification>` is present!
fn apply_tuplets(events: &mut [TimedChordEvent], division: i64) {
    let n = events.len();
    let mut i = 0usize;

    while i < n {
        let tm_i = events[i]
            .notes
            .first()
            .and_then(|note| if note.is_grace { None } else { note.time_mod });
        let Some(target_tm) = tm_i else {
            i += 1;
            continue;
        };

        // Collect contiguous run with the same time_mod (e.g. (3, 2))
        let mut j = i + 1;
        while j < n {
            let tm_j = events[j]
                .notes
                .first()
                .and_then(|note| if note.is_grace { None } else { note.time_mod });
            if tm_j == Some(target_tm) {
                j += 1;
            } else {
                break;
            }
        }

        // Split run into complete tuplets by accumulated duration OR beat-grid landing
        let split_run = |use_end_grid: bool| -> (Vec<(usize, usize)>, Vec<usize>) {
            let mut groups: Vec<(usize, usize)> = Vec::new();
            let mut pending: Vec<usize> = Vec::new();
            let mut acc_dur: i64 = 0;
            for k in i..j {
                pending.push(k);
                acc_dur += events[k].dur;
                let check_ticks = if use_end_grid {
                    events[k].start + events[k].dur
                } else {
                    acc_dur
                };
                if lands_on_beat_grid(check_ticks, division) {
                    groups.push((pending[0], k));
                    pending.clear();
                    acc_dur = 0;
                }
            }
            (groups, pending)
        };

        let (by_len, left_len) = split_run(false);
        let (by_grid, left_grid) = split_run(true);
        let (mut tuplets, left_over) = if left_len.len() <= left_grid.len() {
            (by_len, left_len)
        } else {
            (by_grid, left_grid)
        };

        if !left_over.is_empty() {
            tuplets.push((left_over[0], *left_over.last().unwrap()));
        }

        for (first_idx, last_idx) in tuplets {
            if let Some(first_note) = events[first_idx].notes.first_mut() {
                first_note.tuplet_start = true;
            }
            if let Some(last_note) = events[last_idx].notes.first_mut() {
                last_note.tuplet_stop = true;
            }
        }

        i = j;
    }
}

/// Repairs a voice inside a single measure when misread note lengths overflow past the barline.
fn repair_overfull_voice(
    events: &mut Vec<TimedChordEvent>,
    expected_ticks: i64,
    _is_pickup_allowed: bool,
) {
    // Recompute tight sequential start times where events touch or overlap
    let mut t: i64 = 0;
    for ev in events.iter_mut() {
        if ev.start < t {
            ev.start = t;
        } else {
            t = ev.start;
        }
        t += ev.dur;
    }

    let total_end = events.last().map(|e| e.start + e.dur).unwrap_or(0);
    if total_end <= expected_ticks {
        return;
    }

    // Pass 0: Collapse spurious `<forward>` gaps caused by a missed `chord` token between
    // upper & lower staves whenever the voice overflows `expected_ticks` (e.g. Takt 11 of
    // Allegretto where both hands already sum to 4/4, yet a missed chord pushed timestamps
    // apart and created invisible `<forward>` gaps).
    let sum_dur: i64 = events.iter().map(|e| e.dur).sum();
    if sum_dur < total_end {
        if sum_dur >= expected_ticks {
            // Actual notes/rests already fill or exceed the whole measure -> no room for <forward> gaps!
            let mut packed_t: i64 = 0;
            for ev in events.iter_mut() {
                ev.start = packed_t;
                packed_t += ev.dur;
            }
        } else {
            // Partial/secondary voice: trim interior gaps first (keeping legitimate leading <forward>
            // on late-entering voices like Takt 16), then trim leading <forward> only if still overfull.
            let mut excess_gap = total_end - expected_ticks;
            let mut shift: i64 = 0;
            let mut prev_end: i64 = 0;
            for (idx, ev) in events.iter_mut().enumerate() {
                ev.start = (ev.start - shift).max(prev_end);
                if idx > 0 && ev.start > prev_end && excess_gap > 0 {
                    let gap = ev.start - prev_end;
                    let trim = gap.min(excess_gap);
                    ev.start -= trim;
                    shift += trim;
                    excess_gap -= trim;
                }
                prev_end = ev.start + ev.dur;
            }
            if excess_gap > 0 {
                let lead_trim = events[0].start.min(excess_gap);
                if lead_trim > 0 {
                    for ev in events.iter_mut() {
                        ev.start = ev.start.saturating_sub(lead_trim);
                    }
                }
            }
        }
    }

    let total_end = events.last().map(|e| e.start + e.dur).unwrap_or(0);
    if total_end <= expected_ticks {
        return;
    }

    let mut excess = total_end - expected_ticks;

    // Pass 1: Remove a single spurious dot whose extra length exactly matches `excess`
    // (a dotted note's total duration is 3x the dot's value, so dot_ticks == dur / 3)
    for idx in (0..events.len()).rev() {
        if excess <= 0 {
            break;
        }
        let (has_dot, dur) = {
            let ev = &events[idx];
            (ev.notes.first().map(|n| n.dots > 0).unwrap_or(false), ev.dur)
        };
        if has_dot && dur % 3 == 0 && dur / 3 == excess {
            let new_dur = dur - excess;
            events[idx].dur = new_dur;
            for n in &mut events[idx].notes {
                n.dots = n.dots.saturating_sub(1);
                n.duration = Some(new_dur);
            }
            for ev in &mut events[idx + 1..] {
                ev.start = ev.start.saturating_sub(excess);
            }
            excess = 0;
            break;
        }
    }

    // Pass 2: Halve a single note whose half-duration exactly matches `excess`
    // (e.g. an 8th misread as quarter, or quarter misread as half)
    if excess > 0 {
        for idx in (0..events.len()).rev() {
            let (dur, is_undotted) = {
                let ev = &events[idx];
                (ev.dur, ev.notes.first().map(|n| n.dots == 0).unwrap_or(false))
            };
            if dur % 2 == 0 && dur / 2 == excess && dur >= 2 && is_undotted {
                let new_dur = dur / 2;
                let delta = dur - new_dur;
                events[idx].dur = new_dur;
                for n in &mut events[idx].notes {
                    n.duration = Some(new_dur);
                    if let Some(nt) = n.note_type {
                        n.note_type = Some(halve_note_type(nt));
                    }
                }
                for ev in &mut events[idx + 1..] {
                    ev.start = ev.start.saturating_sub(delta);
                }
                excess = 0;
                break;
            }
        }
    }

    // Pass 2b: Multi-note halving for missed beams (e.g. 3 quarters + 1 eighth over 16ths in 2/4
    // => excess = 6, halve all 3 quarters to eighths so the bar becomes 4 eighths cleanly)
    if excess > 0 {
        let mut candidate_durs: Vec<i64> = events
            .iter()
            .filter(|ev| {
                ev.dur >= 2
                    && ev.dur % 2 == 0
                    && ev.notes.first().map(|n| n.dots == 0).unwrap_or(false)
            })
            .map(|ev| ev.dur)
            .collect();
        candidate_durs.sort_unstable_by(|a, b| b.cmp(a));
        candidate_durs.dedup();

        for dur in candidate_durs {
            let step = dur / 2;
            if excess % step != 0 {
                continue;
            }
            let needed = (excess / step) as usize;
            if needed < 2 {
                continue;
            }
            let matching_indices: Vec<usize> = events
                .iter()
                .enumerate()
                .filter(|(_, ev)| {
                    ev.dur == dur && ev.notes.first().map(|n| n.dots == 0).unwrap_or(false)
                })
                .map(|(idx, _)| idx)
                .collect();
            if matching_indices.len() >= needed {
                for &idx in &matching_indices[..needed] {
                    let new_dur = dur / 2;
                    events[idx].dur = new_dur;
                    for n in &mut events[idx].notes {
                        n.duration = Some(new_dur);
                        if let Some(nt) = n.note_type {
                            n.note_type = Some(halve_note_type(nt));
                        }
                    }
                    for ev in &mut events[idx + 1..] {
                        ev.start = ev.start.saturating_sub(step);
                    }
                }
                excess = 0;
                break;
            }
        }
    }

    // Re-pack start times cleanly after any Pass 1/2 edits (NEVER delete recognized notes!)
    if excess == 0 {
        let mut cur_t: i64 = 0;
        for ev in events.iter_mut() {
            if ev.start < cur_t {
                ev.start = cur_t;
            }
            cur_t = ev.start + ev.dur;
        }
    }
}

/// Applies standard MusicXML `<beam>` tags to consecutive 8th / 16th / 32nd notes within each beat group.
fn apply_beaming(events: &mut [TimedChordEvent], beam_group_ticks: i64) {
    // Identify contiguous runs of beamable non-rest, non-grace events in the same beat group
    let n = events.len();
    let mut i = 0usize;
    while i < n {
        let levels_i = primary_beam_levels(&events[i]);
        if levels_i == 0 {
            i += 1;
            continue;
        }
        let group_id = events[i].start / beam_group_ticks;
        let mut j = i + 1;
        while j < n {
            let levels_j = primary_beam_levels(&events[j]);
            let same_group = (events[j].start / beam_group_ticks) == group_id;
            let contiguous = events[j].start == events[j - 1].start + events[j - 1].dur;
            if levels_j > 0 && same_group && contiguous {
                j += 1;
            } else {
                break;
            }
        }

        // Only beam runs of 2 or more notes
        if j - i >= 2 {
            let run = &mut events[i..j];
            let run_len = run.len();
            let levels: Vec<u8> = run.iter().map(primary_beam_levels).collect();

            for k in 0..run_len {
                let my_lvl = levels[k];
                let prev_lvl = if k > 0 { levels[k - 1] } else { 0 };
                let next_lvl = if k + 1 < run_len { levels[k + 1] } else { 0 };

                let mut beams: Vec<(u8, &'static str)> = Vec::new();
                for lvl in 1..=my_lvl.min(3) {
                    let has_prev = prev_lvl >= lvl;
                    let has_next = next_lvl >= lvl;
                    let state = match (has_prev, has_next) {
                        (false, true) => "begin",
                        (true, true) => "continue",
                        (true, false) => "end",
                        (false, false) => {
                            // Fractional hook (e.g., dotted 8th + 16th)
                            if k == 0 {
                                "forward hook"
                            } else {
                                "backward hook"
                            }
                        }
                    };
                    beams.push((lvl, state));
                }
                if let Some(first_note) = run[k].notes.first_mut() {
                    first_note.beams = beams;
                }
            }
        }
        i = j;
    }
}

fn primary_beam_levels(ev: &TimedChordEvent) -> u8 {
    let Some(first) = ev.notes.first() else {
        return 0;
    };
    if first.is_grace || first.pitch.is_none() || first.is_measure_rest {
        return 0;
    }
    beam_levels_for_type(first.note_type)
}

fn convert_slurs_to_ties(measures: &mut [Vec<MeasureItem>]) {
    let mut prev_by_voice: HashMap<(u8, u8), Vec<(usize, usize)>> = HashMap::new();
    // Track whether a slur was opened earlier in the same voice (before the immediately preceding chord)
    let mut prior_open_slur: HashMap<(u8, u8), bool> = HashMap::new();

    for m_idx in 0..measures.len() {
        let mut events: Vec<Vec<(usize, usize)>> = Vec::new();
        for i_idx in 0..measures[m_idx].len() {
            if let MeasureItem::Note(ref n) = measures[m_idx][i_idx] {
                if n.is_chord && !events.is_empty() {
                    events.last_mut().unwrap().push((m_idx, i_idx));
                } else {
                    events.push(vec![(m_idx, i_idx)]);
                }
            }
        }

        // Collect all pitched events in linear order per measure to check if a slur closes later
        for ev_idx in 0..events.len() {
            let ev = &events[ev_idx];
            let (fm, fi) = ev[0];
            let key = match &measures[fm][fi] {
                MeasureItem::Note(n) => (n.staff, n.voice),
                _ => continue,
            };

            let has_earlier_open_slur = *prior_open_slur.get(&key).unwrap_or(&false);

            if let Some(before) = prev_by_voice.get(&key).cloned() {
                for &(bm, bi) in &before {
                    let (has_start, prev_stop, pitch) = match &measures[bm][bi] {
                        MeasureItem::Note(n) => (n.slur_start, n.slur_stop, n.pitch),
                        _ => (false, false, None),
                    };
                    if pitch.is_none() {
                        continue;
                    }

                    // Priority 1: Classic same-pitch slurStart -> slurStop
                    let mut matched_after: Option<(usize, usize)> = None;
                    let mut clear_after_stop = false;
                    let mut clear_before_start = false;

                    if has_start {
                        for &(am, ai) in ev {
                            if let MeasureItem::Note(ref an) = measures[am][ai] {
                                if an.pitch == pitch && an.slur_stop {
                                    matched_after = Some((am, ai));
                                    clear_before_start = true;
                                    clear_after_stop = true;
                                    break;
                                }
                            }
                        }

                        // Priority 2: Unclosed slurStart across a barline OR before any next slurStop in same measure
                        if matched_after.is_none() {
                            for &(am, ai) in ev {
                                if let MeasureItem::Note(ref an) = measures[am][ai] {
                                    if an.pitch == pitch && !an.slur_start {
                                        let crosses_bar = bm != am;
                                        let closes_soon_on_other_pitch = (ev_idx + 1..events.len()).any(|k| {
                                            events[k].iter().any(|&(lm, li)| {
                                                matches!(&measures[lm][li], MeasureItem::Note(ln) if ln.staff == key.0 && ln.voice == key.1 && ln.slur_stop)
                                            })
                                        });
                                        if crosses_bar || !closes_soon_on_other_pitch {
                                            matched_after = Some((am, ai));
                                            clear_before_start = true;
                                            break;
                                        }
                                    }
                                }
                            }
                        }
                    } else if !has_earlier_open_slur && !prev_stop {
                        // Priority 3: Orphan slurStop between identical consecutive pitches -> rescued tie!
                        for &(am, ai) in ev {
                            if let MeasureItem::Note(ref an) = measures[am][ai] {
                                if an.pitch == pitch && an.slur_stop && !an.slur_start {
                                    matched_after = Some((am, ai));
                                    clear_after_stop = true;
                                    break;
                                }
                            }
                        }
                    }

                    if let Some((am, ai)) = matched_after {
                        if let MeasureItem::Note(ref mut bn) = measures[bm][bi] {
                            if clear_before_start {
                                bn.slur_start = false;
                            }
                            bn.tie_start = true;
                        }
                        if let MeasureItem::Note(ref mut an) = measures[am][ai] {
                            if clear_after_stop {
                                an.slur_stop = false;
                            }
                            an.tie_stop = true;
                        }
                    }
                }
            }

            // Update `prior_open_slur` based on the `before` chord state now that we're moving past `ev`
            let mut open_now = *prior_open_slur.get(&key).unwrap_or(&false);
            if let Some(before) = prev_by_voice.get(&key) {
                for &(bm, bi) in before {
                    if let MeasureItem::Note(ref bn) = measures[bm][bi] {
                        if bn.slur_start {
                            open_now = true;
                        }
                        if bn.slur_stop {
                            open_now = false;
                        }
                    }
                }
            }
            prior_open_slur.insert(key, open_now);
            prev_by_voice.insert(key, ev.clone());
        }
    }
}

/// Prevents runaway slurs stretching across 5–10 measures when the OMR model misses a `slurStop`!
/// Cancels orphan `slurStop`s, unclosed `slurStart`s at end of score, and any slur exceeding 2 measures.
fn sanitize_slurs(measures: &mut [Vec<MeasureItem>]) {
    const MAX_SLUR_MEASURES: usize = 2;
    // Track open slur start location (measure_idx, item_idx) per staff
    let mut open_by_staff: HashMap<u8, (usize, usize)> = HashMap::new();

    for m_idx in 0..measures.len() {
        for i_idx in 0..measures[m_idx].len() {
            let (staff, has_stop, has_start) = match &measures[m_idx][i_idx] {
                MeasureItem::Note(n) => (n.staff, n.slur_stop, n.slur_start),
                _ => continue,
            };

            if has_stop {
                if let Some((sm, si)) = open_by_staff.remove(&staff) {
                    if m_idx.saturating_sub(sm) > MAX_SLUR_MEASURES {
                        // Too long -> cancel both ends of runaway slur
                        if let MeasureItem::Note(ref mut sn) = measures[sm][si] {
                            sn.slur_start = false;
                        }
                        if let MeasureItem::Note(ref mut en) = measures[m_idx][i_idx] {
                            en.slur_stop = false;
                        }
                    }
                } else {
                    // Orphan slurStop without open start -> drop
                    if let MeasureItem::Note(ref mut en) = measures[m_idx][i_idx] {
                        en.slur_stop = false;
                    }
                }
            }

            if has_start {
                if let Some((prev_m, prev_i)) = open_by_staff.insert(staff, (m_idx, i_idx)) {
                    // Previous slur was never closed before a new one started -> cancel previous
                    if let MeasureItem::Note(ref mut pn) = measures[prev_m][prev_i] {
                        pn.slur_start = false;
                    }
                }
            }
        }
    }

    // Cancel any slur still open at end of piece
    for (_staff, (sm, si)) in open_by_staff {
        if let MeasureItem::Note(ref mut sn) = measures[sm][si] {
            sn.slur_start = false;
        }
    }
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn measure_has_musical_content(items: &[MeasureItem]) -> bool {
    items.iter().any(|it| matches!(it, MeasureItem::Note(_)))
}

fn add_or_merge_barline(
    cur: &mut Vec<MeasureItem>,
    location: &str,
    style: Option<String>,
    repeat: Option<String>,
    ending: Option<(u32, String)>,
) {
    for item in cur.iter_mut() {
        if let MeasureItem::Barline {
            location: loc,
            style: st,
            repeat: rep,
            ending: end,
        } = item
        {
            if loc == location {
                if style.is_some() {
                    *st = style;
                }
                if repeat.is_some() && rep.is_none() {
                    *rep = repeat;
                }
                if ending.is_some() && end.is_none() {
                    *end = ending;
                }
                return;
            }
        }
    }
    cur.push(MeasureItem::Barline {
        location: location.to_string(),
        style,
        repeat,
        ending,
    });
}

/// Sanitizes common handwriting-specific decoder artifacts before MusicXML assembly:
/// - Snaps impossible ink-speck micro-durations (`note_64`, `note_128`, `rest_64`, `rest_128`)
///   cleanly into `note_16` / `rest_16` so playback stays smooth and readable.
/// - Promotes musically impossible quarter/half/whole grace notes (`note_4G`, `note_2G`, `note_1G`)
///   and dense consecutive grace-note runs (>= 2 in a row) back to normal notes (handwritten small
///   noteheads are frequently misclassified as zero-duration grace notes!).
/// - Normalizes hand-drawn `4/4` time signatures misread as `timeSignature/2` (`2/2`)
///   when the piece is written in quarter/eighth notes rather than alla-breve half/whole notes.
pub fn sanitize_handwriting_symbols(symbols: &mut [EncodedSymbol]) {
    let mut quarter_or_shorter = 0usize;
    let mut half_or_longer = 0usize;

    // 1. Detect runs of >= 2 consecutive grace notes (not counting `chord` separators)
    let mut grace_indices: Vec<usize> = Vec::new();
    for (i, s) in symbols.iter().enumerate() {
        if s.rhythm.starts_with("note_") && s.rhythm.contains('G') {
            grace_indices.push(i);
        }
    }
    let mut promote_grace = vec![false; symbols.len()];
    let mut run_start = 0usize;
    while run_start < grace_indices.len() {
        let mut run_end = run_start;
        while run_end + 1 < grace_indices.len() {
            let a = grace_indices[run_end];
            let b = grace_indices[run_end + 1];
            let only_chords_between = ((a + 1)..b).all(|k| symbols[k].rhythm == "chord");
            if only_chords_between {
                run_end += 1;
            } else {
                break;
            }
        }
        // Promote runs of >= 2 consecutive grace notes (e.g. misread beamed 8ths/16ths)
        if run_end > run_start {
            for &idx in &grace_indices[run_start..=run_end] {
                promote_grace[idx] = true;
            }
        }
        run_start = run_end + 1;
    }

    for (i, s) in symbols.iter_mut().enumerate() {
        // Impossible quarter/half/whole grace notes or consecutive grace runs -> normal notes
        if s.rhythm.starts_with("note_") && s.rhythm.contains('G') {
            let is_long_grace = s.rhythm.starts_with("note_4G")
                || s.rhythm.starts_with("note_2G")
                || s.rhythm.starts_with("note_1G");
            if is_long_grace || promote_grace[i] {
                s.rhythm = s.rhythm.replace('G', "");
            }
        }
        if s.rhythm.starts_with("note_64") || s.rhythm.starts_with("note_128") {
            s.rhythm = "note_16".into();
        } else if s.rhythm.starts_with("rest_64") || s.rhythm.starts_with("rest_128") {
            s.rhythm = "rest_16".into();
        } else if s.rhythm == "timeSignature/16" || s.rhythm == "timeSignature/32" {
            // Hand-drawn 2/4 or 4/4 denominators are occasionally misread as /16 or /32
            s.rhythm = "timeSignature/4".into();
        }
        if s.rhythm.starts_with("note_4") || s.rhythm.starts_with("note_8") || s.rhythm.starts_with("note_16") {
            quarter_or_shorter += 1;
        } else if s.rhythm.starts_with("note_1") || s.rhythm.starts_with("note_2") {
            half_or_longer += 1;
        }
    }
    if quarter_or_shorter >= 6 && quarter_or_shorter >= half_or_longer * 2 {
        for s in symbols.iter_mut() {
            if s.rhythm == "timeSignature/2" {
                s.rhythm = "timeSignature/4".into();
            }
        }
    }
}

/// Page-wide handwriting musical consensus (runs BEFORE `remove_duplicated_symbols` so all
/// system-start clefs & key signatures are still present):
/// 1. Suppresses spurious mid-system clef flips (e.g. a 1-measure bass clef hallucinated in the
///    middle of a soprano vocal line) and aligns outlier system-start clefs on single-staff parts.
/// 2. Enforces section-aware key-signature consensus across systems (fixes e.g. system 4 of
///    Salam al Bey hallucinating 1 sharp while systems 1-3 agree on 2 flats, while preserving
///    genuine movement modulations after repeat/double barline + time-signature change!).
fn normalize_handwriting_page_symbols(symbols: &mut Vec<EncodedSymbol>, has_two_staves: bool) {
    // Split into system index ranges delimited by `newline`
    let mut sys_ranges: Vec<(usize, usize)> = Vec::new();
    let mut start = 0usize;
    for (i, s) in symbols.iter().enumerate() {
        if s.rhythm == "newline" {
            if i > start {
                sys_ranges.push((start, i));
            }
            start = i + 1;
        }
    }
    if start < symbols.len() {
        sys_ranges.push((start, symbols.len()));
    }
    if sys_ranges.is_empty() {
        return;
    }

    // 1. Single-staff clef consensus & spurious mid-system clef removal
    if !has_two_staves {
        let mut clef_votes: HashMap<String, usize> = HashMap::new();
        for (si, &(s0, s1)) in sys_ranges.iter().enumerate() {
            for idx in s0..s1 {
                let sym = &symbols[idx];
                if sym.is_note_or_rest() {
                    break;
                }
                if sym.rhythm.starts_with("clef_") && !sym.rhythm.starts_with("clef_C") {
                    // System 0 gets weight 2 because historical manuscripts often only draw the clef on line 1
                    let w = if si == 0 { 2 } else { 1 };
                    *clef_votes.entry(sym.rhythm.clone()).or_insert(0) += w;
                    break;
                }
            }
        }
        if let Some((dom_clef, _)) = clef_votes.into_iter().max_by_key(|(_, c)| *c) {
            let mut drop_mask = vec![false; symbols.len()];
            for &(s0, s1) in &sys_ranges {
                let mut seen_note = false;
                for idx in s0..s1 {
                    let sym = &mut symbols[idx];
                    if sym.is_note_or_rest() {
                        seen_note = true;
                        continue;
                    }
                    if sym.rhythm.starts_with("clef_") {
                        if seen_note && sym.rhythm != dom_clef {
                            // Spurious mid-system clef flip on a single-staff handwritten voice -> drop!
                            drop_mask[idx] = true;
                        } else if !seen_note && sym.rhythm.starts_with("clef_C") {
                            sym.rhythm = dom_clef.clone();
                        }
                    }
                }
            }
            if drop_mask.iter().any(|&d| d) {
                let mut kept = Vec::with_capacity(symbols.len());
                for (i, s) in symbols.drain(..).enumerate() {
                    if !drop_mask[i] {
                        kept.push(s);
                    }
                }
                *symbols = kept;
                // Recompute sys_ranges after draining
                sys_ranges.clear();
                let mut st = 0usize;
                for (i, s) in symbols.iter().enumerate() {
                    if s.rhythm == "newline" {
                        if i > st {
                            sys_ranges.push((st, i));
                        }
                        st = i + 1;
                    }
                }
                if st < symbols.len() {
                    sys_ranges.push((st, symbols.len()));
                }
            }
        }
    }

    // 2. Conservative outlier-only key-signature consensus across systems:
    //    Fixes isolated 1-system misreads (e.g. Salam al Bey sys 4 reading +1 instead of -2,
    //    Styrienne sys 1 reading +1 while sys 2 & 3 read +2, or Liceu alternating 1/0/1/0)
    //    WITHOUT ever overwriting genuine 2+ consecutive-system modulations (e.g. Quadrille
    //    changing from D major (+2) on systems 1-3 to G major (+1) on systems 4-5)!
    if sys_ranges.len() >= 3 {
        let n_sys = sys_ranges.len();
        let mut sys_keys: Vec<(Option<usize>, i32, bool)> = Vec::with_capacity(n_sys);
        for &(s0, s1) in &sys_ranges {
            let mut found: Option<(usize, i32)> = None;
            let mut has_ts = false;
            for idx in s0..s1 {
                let sym = &symbols[idx];
                if sym.is_note_or_rest() {
                    break;
                }
                if sym.rhythm.starts_with("timeSignature/") {
                    has_ts = true;
                }
                if found.is_none() {
                    if let Some(fstr) = sym.rhythm.strip_prefix("keySignature_") {
                        if let Ok(f) = fstr.parse::<i32>() {
                            found = Some((idx, f));
                        }
                    }
                }
            }
            let (kidx, kval) = match found {
                Some((i, f)) => (Some(i), f),
                None => (None, 0),
            };
            sys_keys.push((kidx, kval, has_ts));
        }

        // First: fix isolated interior 1-system glitches where prev == next != cur (no new time sig)
        for i in 1..(n_sys - 1) {
            if let (Some(idx), cur_k, false) = sys_keys[i] {
                let prev_k = sys_keys[i - 1].1;
                let next_k = sys_keys[i + 1].1;
                if prev_k == next_k && cur_k != prev_k {
                    symbols[idx].rhythm = format!("keySignature_{prev_k}");
                    sys_keys[i].1 = prev_k;
                }
            }
        }
        // Second: fix System 0 if Systems 1 & 2 agree on a key (and System 1 has no new time sig)
        if let (Some(idx0), k0, _) = sys_keys[0] {
            if sys_keys[1].1 == sys_keys[2].1 && !sys_keys[1].2 && k0 != sys_keys[1].1 {
                let target = sys_keys[1].1;
                symbols[idx0].rhythm = format!("keySignature_{target}");
                sys_keys[0].1 = target;
            }
        }
        // Third: fix last system if the two preceding systems agree and last has no new time sig
        let last = n_sys - 1;
        if let (Some(idx_l), kl, false) = sys_keys[last] {
            if sys_keys[last - 1].1 == sys_keys[last - 2].1 && kl != sys_keys[last - 1].1 {
                let target = sys_keys[last - 1].1;
                symbols[idx_l].rhythm = format!("keySignature_{target}");
                sys_keys[last].1 = target;
            }
        }

        // Also drop stray mid-system key-signature hallucinations (occurring after notes started,
        // without an immediately preceding double/repeat barline).
        let mut drop_mid_key = vec![false; symbols.len()];
        for &(s0, s1) in &sys_ranges {
            let mut seen_note = false;
            for idx in s0..s1 {
                if symbols[idx].is_note_or_rest() {
                    seen_note = true;
                } else if seen_note && symbols[idx].rhythm.starts_with("keySignature_") {
                    let after_double = idx > s0
                        && (symbols[idx - 1].rhythm == "doubleBarline"
                            || symbols[idx - 1].rhythm == "repeatEnd");
                    if !after_double {
                        drop_mid_key[idx] = true;
                    }
                }
            }
        }
        if drop_mid_key.iter().any(|&d| d) {
            let mut kept = Vec::with_capacity(symbols.len());
            for (i, s) in symbols.drain(..).enumerate() {
                if !drop_mid_key[i] {
                    kept.push(s);
                }
            }
            *symbols = kept;
        }
    }
}

/// One decoded system row belonging to a specific musical part (e.g. Vocal or Piano).
pub struct PartSystemSlice {
    pub symbols: Vec<EncodedSymbol>,
    pub visual_bar_count: usize,
}

/// Complete page input for one simultaneous musical part across all page systems.
/// `systems[s]` is `None` when this part is omitted on system `s` (e.g. a Piano-only intro/interlude).
pub struct MultiPartInput {
    pub is_grandstaff: bool,
    pub systems: Vec<Option<PartSystemSlice>>,
}

struct BuiltPart {
    measures: Vec<Vec<MeasureItem>>,
    has_two_staves: bool,
    division: i64,
    beats: i64,
    beat_type: u32,
    key_fifths: Option<i32>,
    /// Measure range `[start_m, end_m)` produced for each `newline`-separated system in `raw_symbols`.
    system_measure_ranges: Vec<(usize, usize)>,
}

/// Converts a sequence of homr EncodedSymbols into a clean, beamed, measure-validated MusicXML 4.0 document.
pub fn generate_musicxml(raw_symbols: &[EncodedSymbol], title: &str) -> String {
    generate_musicxml_with_context(raw_symbols, title, None, &[])
}

/// Extended MusicXML 4.0 generator accepting detected printed tempo/BPM and visual grand-staff
/// barline counts for combined meter + barline enforcement.
pub fn generate_musicxml_with_context(
    raw_symbols: &[EncodedSymbol],
    title: &str,
    detected_tempo: Option<&DetectedTempo>,
    system_bar_counts: &[usize],
) -> String {
    generate_musicxml_with_mode(raw_symbols, title, detected_tempo, system_bar_counts, false)
}

/// Mode-aware MusicXML 4.0 generator (when `handwriting == true`, enables page-wide clef/key
/// consensus, spurious grace-note cleanup, and handwriting meter normalization).
pub fn generate_musicxml_with_mode(
    raw_symbols: &[EncodedSymbol],
    title: &str,
    detected_tempo: Option<&DetectedTempo>,
    system_bar_counts: &[usize],
    handwriting: bool,
) -> String {
    let built = build_part_measures(raw_symbols, system_bar_counts, None, None, handwriting);
    let (part_name, inst_sound, midi_prog) = if built.has_two_staves {
        ("Piano", "keyboard.piano", 1)
    } else {
        ("Part 1", "keyboard.piano", 1)
    };

    let mut xml = String::with_capacity(built.measures.len() * 650 + 1024);
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<score-partwise version=\"4.0\">\n");
    xml.push_str("  <work><work-title>");
    xml.push_str(&xml_escape(title));
    xml.push_str("</work-title></work>\n");
    xml.push_str(
        "  <identification><encoding><software>MusiScan Native ONNX</software></encoding></identification>\n",
    );
    xml.push_str("  <part-list>\n");
    xml.push_str("    <score-part id=\"P1\">\n");
    xml.push_str(&format!("      <part-name>{part_name}</part-name>\n"));
    xml.push_str(&format!(
        "      <score-instrument id=\"P1-I1\"><instrument-name>{part_name}</instrument-name><instrument-sound>{inst_sound}</instrument-sound></score-instrument>\n"
    ));
    xml.push_str(&format!(
        "      <midi-instrument id=\"P1-I1\"><midi-channel>1</midi-channel><midi-program>{midi_prog}</midi-program><volume>100</volume><pan>0</pan></midi-instrument>\n"
    ));
    xml.push_str("    </score-part>\n");
    xml.push_str("  </part-list>\n");
    append_part_xml(&mut xml, "P1", &built.measures, detected_tempo);
    xml.push_str("</score-partwise>\n");
    xml
}

/// Synchronized Multi-Part MusicXML 4.0 generator for Vocal+Piano, Solo+Piano, Choir SATB,
/// String Quartet, and other multi-staff sheet music layouts!
/// Builds each simultaneous part with shared global meter and system-locked measure alignment
/// so every part plays together in lockstep from Measure 1 to the end.
pub fn generate_multipart_musicxml(
    parts: &[MultiPartInput],
    title: &str,
    detected_tempo: Option<&DetectedTempo>,
) -> String {
    generate_multipart_musicxml_with_mode(parts, title, detected_tempo, false)
}

pub fn generate_multipart_musicxml_with_mode(
    parts: &[MultiPartInput],
    title: &str,
    detected_tempo: Option<&DetectedTempo>,
    handwriting: bool,
) -> String {
    if parts.is_empty() {
        return generate_musicxml_with_mode(&[], title, detected_tempo, &[], handwriting);
    }
    let num_parts = parts.len();
    let num_systems = parts.iter().map(|p| p.systems.len()).max().unwrap_or(0);

    // 1. Assemble continuous symbol streams per part, remembering which page system index
    //    corresponds to each non-empty system chunk in that part's stream.
    let mut part_streams: Vec<(Vec<EncodedSymbol>, Vec<usize>, Vec<usize>)> =
        Vec::with_capacity(num_parts);
    for p in parts {
        let mut syms: Vec<EncodedSymbol> = Vec::new();
        let mut vbars: Vec<usize> = Vec::new();
        let mut present_sys_indices: Vec<usize> = Vec::new();
        for (sys_i, slot) in p.systems.iter().enumerate() {
            if let Some(sl) = slot {
                if !sl.symbols.is_empty() {
                    if !syms.is_empty() {
                        syms.push(EncodedSymbol::control("newline"));
                    }
                    syms.extend(sl.symbols.iter().cloned());
                    vbars.push(sl.visual_bar_count);
                    present_sys_indices.push(sys_i);
                }
            }
        }
        part_streams.push((syms, vbars, present_sys_indices));
    }

    // 2. Determine global consensus meter & key (preferring the Piano / Grand-Staff part as anchor,
    //    since vocal/solo parts often start with rests or lack an explicit time signature).
    let anchor_idx = parts
        .iter()
        .rposition(|p| p.is_grandstaff)
        .unwrap_or(0);
    let anchor_probe = build_part_measures(
        &part_streams[anchor_idx].0,
        &part_streams[anchor_idx].1,
        None,
        Some(parts[anchor_idx].is_grandstaff),
        handwriting,
    );
    let shared_meter = (anchor_probe.beats, anchor_probe.beat_type);
    let shared_key = anchor_probe.key_fifths;

    // 3. Build every part using the shared global meter so all parts use an identical bar grid.
    let mut built_parts: Vec<BuiltPart> = Vec::with_capacity(num_parts);
    for (p_idx, p) in parts.iter().enumerate() {
        let (ref syms, ref vbars, _) = part_streams[p_idx];
        let mut bp = build_part_measures(
            syms,
            vbars,
            Some(shared_meter),
            Some(p.is_grandstaff),
            handwriting,
        );
        // Propagate key signature from anchor if a part's key was missed (e.g. lyrics/clefs)
        if bp.key_fifths.is_none() {
            if let Some(kf) = shared_key {
                if let Some(first_m) = bp.measures.first_mut() {
                    for it in first_m.iter_mut() {
                        if let MeasureItem::Attributes(ref mut a) = it {
                            if a.key_fifths.is_none() {
                                a.key_fifths = Some(kf);
                            }
                            break;
                        }
                    }
                }
                bp.key_fifths = Some(kf);
            }
        }
        built_parts.push(bp);
    }

    // 4. System-locked measure alignment across all parts!
    //    Ensures Vocal & Piano (or SATB parts) start every system on the exact same measure number
    //    and have identical total measure counts across all <part> blocks.
    let make_rest_measure = |has_two: bool, div: i64, beats: i64, beat_type: u32| -> Vec<MeasureItem> {
        let nom = Rational::new(beats, beat_type as i64);
        let mut rm = vec![MeasureItem::Note(build_measure_rest_item(1, nom, div))];
        if has_two {
            rm.push(MeasureItem::Backup(nom.mul_int(div).max(1)));
            rm.push(MeasureItem::Note(build_measure_rest_item(2, nom, div)));
        }
        rm
    };

    let make_initial_attrs = |has_two: bool, div: i64, beats: i64, beat_type: u32, kf: Option<i32>| -> MeasureItem {
        let mut clefs = vec![(1, 'G', '2')];
        if has_two {
            clefs.push((2, 'F', '4'));
        }
        MeasureItem::Attributes(AttributesBlock {
            divisions: Some((div / 4).max(1)),
            key_fifths: kf,
            time: Some((beats, beat_type)),
            staves: if has_two { Some(2) } else { None },
            clefs,
            multi_rest: None,
        })
    };

    let mut synced_measures: Vec<Vec<Vec<MeasureItem>>> = vec![Vec::new(); num_parts];
    let mut part_sys_cursor = vec![0usize; num_parts];

    for sys_i in 0..num_systems {
        let mut slices: Vec<Vec<Vec<MeasureItem>>> = vec![Vec::new(); num_parts];
        for p_idx in 0..num_parts {
            let present = &part_streams[p_idx].2;
            let c = part_sys_cursor[p_idx];
            if c < present.len() && present[c] == sys_i {
                if let Some(&(m0, m1)) = built_parts[p_idx].system_measure_ranges.get(c) {
                    let end = m1.min(built_parts[p_idx].measures.len());
                    if m0 < end {
                        slices[p_idx] = built_parts[p_idx].measures[m0..end].to_vec();
                    }
                }
                part_sys_cursor[p_idx] += 1;
            }
        }

        let target_bars = slices.iter().map(|s| s.len()).max().unwrap_or(0);
        if target_bars == 0 {
            continue;
        }

        for p_idx in 0..num_parts {
            let bp = &built_parts[p_idx];
            let mut s_ms = std::mem::take(&mut slices[p_idx]);

            // If this part was completely silent on System 0 (e.g. Piano-only intro),
            // attach initial attributes to its first padded rest measure, and strip duplicate
            // initial attributes when the part later enters on System 1+!
            if synced_measures[p_idx].is_empty() && s_ms.is_empty() {
                let mut first_rest =
                    make_rest_measure(bp.has_two_staves, bp.division, shared_meter.0, shared_meter.1);
                first_rest.insert(
                    0,
                    make_initial_attrs(
                        bp.has_two_staves,
                        bp.division,
                        shared_meter.0,
                        shared_meter.1,
                        bp.key_fifths,
                    ),
                );
                s_ms.push(first_rest);
            } else if !synced_measures[p_idx].is_empty() && !s_ms.is_empty() {
                // Remove redundant <divisions>/<staves>/<time> block if this was the part's first
                // decoded measure arriving after padded intro measures.
                let already_has_attrs = synced_measures[p_idx]
                    .first()
                    .map(|m| m.iter().any(|it| matches!(it, MeasureItem::Attributes(_))))
                    .unwrap_or(false);
                if already_has_attrs {
                    for it in s_ms[0].iter_mut() {
                        if let MeasureItem::Attributes(ref mut a) = it {
                            a.divisions = None;
                            a.staves = None;
                            a.time = None;
                        }
                    }
                }
            }

            while s_ms.len() < target_bars {
                s_ms.push(make_rest_measure(
                    bp.has_two_staves,
                    bp.division,
                    shared_meter.0,
                    shared_meter.1,
                ));
            }
            synced_measures[p_idx].extend(s_ms);
        }
    }

    // Choose clean musical part names & instrument metadata
    let grand_flags: Vec<bool> = built_parts.iter().map(|b| b.has_two_staves).collect();
    let part_meta = |p_idx: usize| -> (&'static str, &'static str, u8) {
        if num_parts == 2 && !grand_flags[0] && grand_flags[1] {
            if p_idx == 0 {
                ("Melodie", "voice.vocals", 53)
            } else {
                ("Klavier", "keyboard.piano", 1)
            }
        } else if num_parts == 3 && !grand_flags[0] && !grand_flags[1] && grand_flags[2] {
            match p_idx {
                0 => ("Stimme 1", "voice.vocals", 53),
                1 => ("Stimme 2", "voice.vocals", 53),
                _ => ("Klavier", "keyboard.piano", 1),
            }
        } else if num_parts == 4 && !grand_flags.iter().any(|&g| g) {
            match p_idx {
                0 => ("Sopran", "voice.soprano", 53),
                1 => ("Alt", "voice.alto", 53),
                2 => ("Tenor", "voice.tenor", 53),
                _ => ("Bass", "voice.bass", 53),
            }
        } else if grand_flags[p_idx] {
            ("Klavier", "keyboard.piano", 1)
        } else {
            match p_idx {
                0 => ("Stimme 1", "keyboard.piano", 1),
                1 => ("Stimme 2", "keyboard.piano", 1),
                2 => ("Stimme 3", "keyboard.piano", 1),
                3 => ("Stimme 4", "keyboard.piano", 1),
                _ => ("Stimme", "keyboard.piano", 1),
            }
        }
    };

    let total_m = synced_measures.iter().map(|m| m.len()).max().unwrap_or(1);
    let mut xml = String::with_capacity(total_m * num_parts * 600 + 2048);
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<score-partwise version=\"4.0\">\n");
    xml.push_str("  <work><work-title>");
    xml.push_str(&xml_escape(title));
    xml.push_str("</work-title></work>\n");
    xml.push_str(
        "  <identification><encoding><software>MusiScan Native ONNX</software></encoding></identification>\n",
    );
    xml.push_str("  <part-list>\n");
    for p_idx in 0..num_parts {
        let pid = format!("P{}", p_idx + 1);
        let (pname, sound, prog) = part_meta(p_idx);
        let ch = ((p_idx % 9) + 1) as u8; // avoid MIDI channel 10 (percussion)
        xml.push_str(&format!("    <score-part id=\"{pid}\">\n"));
        xml.push_str(&format!("      <part-name>{pname}</part-name>\n"));
        xml.push_str(&format!(
            "      <score-instrument id=\"{pid}-I1\"><instrument-name>{pname}</instrument-name><instrument-sound>{sound}</instrument-sound></score-instrument>\n"
        ));
        xml.push_str(&format!(
            "      <midi-instrument id=\"{pid}-I1\"><midi-channel>{ch}</midi-channel><midi-program>{prog}</midi-program><volume>100</volume><pan>0</pan></midi-instrument>\n"
        ));
        xml.push_str("    </score-part>\n");
    }
    xml.push_str("  </part-list>\n");

    for p_idx in 0..num_parts {
        let pid = format!("P{}", p_idx + 1);
        let tempo_for_part = if p_idx == 0 { detected_tempo } else { None };
        append_part_xml(&mut xml, &pid, &synced_measures[p_idx], tempo_for_part);
    }
    xml.push_str("</score-partwise>\n");
    xml
}

fn build_part_measures(
    raw_symbols: &[EncodedSymbol],
    system_bar_counts: &[usize],
    forced_meter: Option<(i64, u32)>,
    force_two_staves: Option<bool>,
    handwriting: bool,
) -> BuiltPart {
    let mut normalized_raw = raw_symbols.to_vec();
    let has_two_staves = force_two_staves
        .unwrap_or_else(|| normalized_raw.iter().any(|s| is_lower_position(&s.position)));
    // Must run BEFORE remove_duplicated_symbols, which strips repeated clefs on systems 2..N!
    normalize_grandstaff_clefs(&mut normalized_raw, has_two_staves);
    if forced_meter.is_none() {
        normalize_common_time_signatures(&mut normalized_raw);
    }
    if handwriting {
        normalize_handwriting_page_symbols(&mut normalized_raw, has_two_staves);
    }
    let cleaned = remove_duplicated_symbols_with_mode(&normalized_raw, true, has_two_staves);

    let raw_groups = group_into_chords_raw(&cleaned);
    let sorted_groups: Vec<SymbolChord> = raw_groups
        .into_iter()
        .map(|mut chord| {
            chord.sort_by(|a, b| b.sort_key().cmp(&a.sort_key()));
            SymbolChord { symbols: chord }
        })
        .collect();
    let mut groups = split_mixed_chords(sorted_groups);
    fix_spurious_tuplets(&mut groups);

    // Check whether any repeatEnd exists so dangling unclosed repeatStart at EOF is skipped
    let mut has_any_repeat_end = false;
    let mut last_repeat_end_idx: Option<usize> = None;
    for (gi, g) in groups.iter().enumerate() {
        if let Some(first) = g.symbols.first() {
            if first.rhythm == "repeatEnd" || first.rhythm == "repeatEndStart" {
                has_any_repeat_end = true;
                last_repeat_end_idx = Some(gi);
            }
        }
    }

    let (division, opening_nom, nominators) =
        find_division_and_nominators(&groups, system_bar_counts);
    let round_beats = |nom: Rational, denom: i64| -> i64 {
        ((nom.num * denom + nom.den / 2) / nom.den).max(1)
    };
    let mut nominator = match forced_meter {
        Some((b, bt)) => Rational::new(b, bt as i64),
        None => opening_nom,
    };
    let mut time_sig_idx = 0usize;
    let opening_default_beats: i64 = forced_meter
        .map(|(b, _)| b)
        .unwrap_or_else(|| round_beats(opening_nom, 4));
    let opening_default_beat_type: u32 = forced_meter.map(|(_, bt)| bt).unwrap_or(4);
    let mut active_beats: i64 = opening_default_beats;
    let mut active_beat_type: u32 = opening_default_beat_type;
    let mut default_beats: i64 =
        active_beats * (division / (active_beat_type as i64).max(1)).max(1);
    let mut first_time_sig: Option<(i64, u32)> = forced_meter;
    let mut first_key_fifths: Option<i32> = None;

    let mut measures: Vec<Vec<MeasureItem>> = Vec::new();
    let mut system_measure_ranges: Vec<(usize, usize)> = Vec::new();
    let mut cur_sys_start_m: usize = 0;
    let mut cur: Vec<MeasureItem> = Vec::new();
    let mut clock = GroupClock::new();
    let mut rest_measures: u32 = 0;

    // Precompute per-group full-bar secondary position sets (so a missed `chord` token
    // on a full 2nd RH voice like `upper2` 16ths beneath `upper` 8ths rewinds back to t = 0!)
    let mut full_positions_by_group: Vec<HashSet<String>> = vec![HashSet::new(); groups.len()];
    {
        let mut m_start = 0usize;
        for gi in 0..=groups.len() {
            let is_end = gi == groups.len()
                || groups[gi].is_barline()
                || groups[gi]
                    .symbols
                    .first()
                    .map(|s| s.rhythm == "newline")
                    .unwrap_or(false);
            if is_end {
                if gi > m_start {
                    let mut pos_durs: HashMap<String, Rational> = HashMap::new();
                    for g in &groups[m_start..gi] {
                        let mut shortest_by_pos: HashMap<&str, Rational> = HashMap::new();
                        for s in &g.symbols {
                            if s.is_note_or_rest() {
                                let d = s.get_duration().fraction;
                                if d.is_positive() {
                                    shortest_by_pos
                                        .entry(s.position.as_str())
                                        .and_modify(|cur| {
                                            if d < *cur {
                                                *cur = d;
                                            }
                                        })
                                        .or_insert(d);
                                }
                            }
                        }
                        for (pos, d) in shortest_by_pos {
                            let entry = pos_durs.entry(pos.to_string()).or_insert(Rational::ZERO);
                            *entry = entry.add(d);
                        }
                    }
                    let max_pos_dur = pos_durs.values().copied().max().unwrap_or(Rational::ZERO);
                    if max_pos_dur.is_positive() {
                        let full_set: HashSet<String> = pos_durs
                            .into_iter()
                            .filter(|(_, d)| d.mul(Rational::new(4, 3)) >= max_pos_dur)
                            .map(|(p, _)| p)
                            .collect();
                        for k in m_start..gi {
                            full_positions_by_group[k] = full_set.clone();
                        }
                    }
                }
                m_start = gi + 1;
            }
        }
    }

    // Volta (1. / 2. ending) tracking matching homr/music_xml_generator.py
    let mut volta_number: u32 = 1;
    let mut last_volta_measure: isize = -10;
    let mut open_volta_in_cur: Option<u32> = None;
    let mut volta_closed_in_cur: bool = false;

    cur.push(MeasureItem::Attributes(AttributesBlock {
        divisions: Some((division / 4).max(1)),
        staves: if has_two_staves { Some(2) } else { None },
        ..Default::default()
    }));
    let mut last_attr_idx: Option<usize> = Some(0);

    let mut _has_any_time = false;
    let mut has_upper_clef = false;
    let mut has_lower_clef = false;

    let calc_expected_ticks = |beats: i64, beat_type: u32| -> i64 {
        let bt = (beat_type as i64).max(1);
        ((beats * division) / bt).max(1)
    };
    let calc_beam_group_ticks = |beats: i64, beat_type: u32| -> i64 {
        // Compound meters (3/8, 6/8, 9/8, 12/8): beam per dotted quarter (3/8)
        if beat_type == 8 && beats % 3 == 0 {
            ((3 * division) / 8).max(1)
        } else {
            // Simple meters (2/4, 3/4, 4/4, etc.): beam per quarter note (1/4)
            (division / 4).max(1)
        }
    };

    let close_measure = |measures: &mut Vec<Vec<MeasureItem>>,
                         cur: &mut Vec<MeasureItem>,
                         clock: &mut GroupClock,
                         rest_measures: &mut u32,
                         open_volta_in_cur: &mut Option<u32>,
                         volta_closed_in_cur: &mut bool,
                         last_volta_measure: &mut isize,
                         nominator: Rational,
                         active_beats: i64,
                         active_beat_type: u32| {
        // Avoid pushing empty ghost measures when consecutive barlines/repeats occur
        if !measure_has_musical_content(cur) && !measures.is_empty() {
            // Transfer any left barline/ending forward to the next measure instead of dropping it
            cur.retain(|it| matches!(it, MeasureItem::Barline { location, .. } if location == "left"));
            *clock = GroupClock::new();
            return;
        }
        // Auto-close any open volta ending on this measure so OSMD never gets an unclosed ending
        if let Some(vn) = open_volta_in_cur.take() {
            add_or_merge_barline(cur, "right", None, None, Some((vn, "discontinue".into())));
            *volta_closed_in_cur = true;
        }

        let expected = calc_expected_ticks(active_beats, active_beat_type);
        let beam_group = calc_beam_group_ticks(active_beats, active_beat_type);
        let is_pickup = measures.is_empty();
        let finalized_list = finalize_measure(
            std::mem::take(cur),
            expected,
            beam_group,
            division,
            is_pickup,
            has_two_staves,
        );
        measures.extend(finalized_list);
        if *volta_closed_in_cur {
            *last_volta_measure = measures.len() as isize;
            *volta_closed_in_cur = false;
        }
        *clock = GroupClock::new();

        for _ in 0..*rest_measures {
            let mut rm = Vec::new();
            rm.push(MeasureItem::Note(build_measure_rest_item(
                1, nominator, division,
            )));
            if has_two_staves {
                rm.push(MeasureItem::Backup(nominator.mul_int(division).max(1)));
                rm.push(MeasureItem::Note(build_measure_rest_item(
                    2, nominator, division,
                )));
            }
            measures.push(rm);
        }
        *rest_measures = 0;
    };

    for (group_idx, group) in groups.iter().enumerate() {
        let Some(first) = group.symbols.first() else {
            continue;
        };
        let rhythm = first.rhythm.as_str();
        let prev_attr = last_attr_idx.take();

        if first.is_note_or_rest() {
            if group.symbols.len() == 1 && rhythm.ends_with('m') {
                let count: u32 = rhythm
                    .split('_')
                    .nth(1)
                    .unwrap_or("2m")
                    .trim_end_matches('m')
                    .parse()
                    .unwrap_or(2);
                let idx = match prev_attr {
                    Some(i) => i,
                    None => {
                        cur.push(MeasureItem::Attributes(AttributesBlock::default()));
                        cur.len() - 1
                    }
                };
                if let MeasureItem::Attributes(ref mut a) = cur[idx] {
                    if a.multi_rest.is_none() {
                        a.multi_rest = Some(count);
                        cur.push(MeasureItem::Note(build_measure_rest_item(
                            1, nominator, division,
                        )));
                        if has_two_staves {
                            cur.push(MeasureItem::Backup(nominator.mul_int(division).max(1)));
                            cur.push(MeasureItem::Note(build_measure_rest_item(
                                2, nominator, division,
                            )));
                        }
                        rest_measures = count.saturating_sub(1);
                    }
                }
                last_attr_idx = Some(idx);
            } else {
                let staff_positions = group.into_positions();
                let (gap, back) =
                    clock.sync_for_group(group, &full_positions_by_group[group_idx]);
                if back.is_positive() {
                    cur.push(MeasureItem::Backup(back.mul_int(division).max(1)));
                } else if gap.is_positive() {
                    cur.push(MeasureItem::Forward(gap.mul_int(division).max(1)));
                }
                let advance = clock.advance(group);
                let last_p = staff_positions.len().saturating_sub(1);
                for (p_idx, staff_pos) in staff_positions.iter().enumerate() {
                    let cdur = if p_idx == last_p {
                        advance
                    } else {
                        Rational::ZERO
                    };
                    cur.extend(build_note_chord(staff_pos, division, default_beats, cdur));
                }
            }
            continue;
        }

        if rhythm == "newline" {
            // Systems almost always end on a barline; if the decoder missed the final right-edge
            // barline and the current measure is already nearly full (>= 75%), close it cleanly
            // so a rhythmic slip on System N never bleeds into System N+1.
            if measure_has_musical_content(&cur) {
                let cur_end = clock
                    .voice_free
                    .values()
                    .copied()
                    .max()
                    .unwrap_or(clock.time);
                let cur_ticks = cur_end.mul_int(division);
                let expected = calc_expected_ticks(active_beats, active_beat_type);
                if expected > 0 && cur_ticks * 4 >= expected * 3 {
                    close_measure(
                        &mut measures,
                        &mut cur,
                        &mut clock,
                        &mut rest_measures,
                        &mut open_volta_in_cur,
                        &mut volta_closed_in_cur,
                        &mut last_volta_measure,
                        nominator,
                        active_beats,
                        active_beat_type,
                    );
                    last_attr_idx = None;
                }
            }
            system_measure_ranges.push((cur_sys_start_m, measures.len()));
            cur_sys_start_m = measures.len();
            continue;
        } else if rhythm.starts_with("clef_") {
            let idx = match prev_attr {
                Some(i) => i,
                None => {
                    cur.push(MeasureItem::Attributes(AttributesBlock::default()));
                    cur.len() - 1
                }
            };
            if let MeasureItem::Attributes(ref mut a) = cur[idx] {
                for sym in &group.symbols {
                    if let Some(code) = sym.rhythm.strip_prefix("clef_") {
                        let mut ch = code.chars();
                        if let (Some(sign), Some(line)) = (ch.next(), ch.next()) {
                            let snum = staff_of(sym);
                            if snum == 1 {
                                has_upper_clef = true;
                            } else {
                                has_lower_clef = true;
                            }
                            if !a.clefs.iter().any(|&(sn, _, _)| sn == snum) {
                                a.clefs.push((snum, sign, line));
                            }
                        }
                    }
                }
            }
            last_attr_idx = Some(idx);
        } else if let Some(fifths_str) = rhythm.strip_prefix("keySignature_") {
            if let Ok(fifths) = fifths_str.parse::<i32>() {
                let idx = match prev_attr {
                    Some(i) => i,
                    None => {
                        cur.push(MeasureItem::Attributes(AttributesBlock::default()));
                        cur.len() - 1
                    }
                };
                if let MeasureItem::Attributes(ref mut a) = cur[idx] {
                    a.key_fifths = Some(fifths);
                    if first_key_fifths.is_none() {
                        first_key_fifths = Some(fifths);
                    }
                }
                last_attr_idx = Some(idx);
            }
        } else if let Some(denom_str) = rhythm.strip_prefix("timeSignature/") {
            if let Ok(denom) = denom_str.parse::<u32>() {
                let (mut beats, mut use_denom) = if let Some((fb, fbt)) = forced_meter {
                    if time_sig_idx == 0 {
                        (fb, fbt)
                    } else {
                        nominator = nominators
                            .get(time_sig_idx.min(nominators.len().saturating_sub(1)))
                            .copied()
                            .unwrap_or(Rational::ONE);
                        (round_beats(nominator, denom as i64), denom)
                    }
                } else {
                    nominator = nominators
                        .get(time_sig_idx.min(nominators.len().saturating_sub(1)))
                        .copied()
                        .unwrap_or(Rational::ONE);
                    (round_beats(nominator, denom as i64), denom)
                };
                if handwriting {
                    // Normalize uncommon handwritten /8 misreads (4/8 -> 2/4, 8/8 -> 4/4)
                    if use_denom == 8 && beats == 4 {
                        beats = 2;
                        use_denom = 4;
                    } else if use_denom == 8 && beats == 8 {
                        beats = 4;
                        use_denom = 4;
                    }
                }
                time_sig_idx += 1;
                active_beats = beats;
                active_beat_type = use_denom;
                default_beats = beats * (division / (use_denom as i64).max(1)).max(1);
                if measures.is_empty() && first_time_sig.is_none() {
                    first_time_sig = Some((beats, use_denom));
                }
                let idx = match prev_attr {
                    Some(i) => i,
                    None => {
                        cur.push(MeasureItem::Attributes(AttributesBlock::default()));
                        cur.len() - 1
                    }
                };
                if let MeasureItem::Attributes(ref mut a) = cur[idx] {
                    a.time = Some((beats, use_denom));
                    _has_any_time = true;
                }
                last_attr_idx = Some(idx);
            }
        } else if rhythm.starts_with("voltaStart") {
            if handwriting && !has_any_repeat_end {
                // In handwriting, cursive words/slurs above the staff often trigger phantom volta
                // brackets even when there are zero repeat signs on the entire page -> ignore!
                last_attr_idx = prev_attr;
                continue;
            }
            let cur_m_num = (measures.len() + 1) as isize;
            if cur_m_num == last_volta_measure + 1 {
                volta_number += 1;
            } else {
                volta_number = 1;
            }
            open_volta_in_cur = Some(volta_number);
            volta_closed_in_cur = false;
            add_or_merge_barline(&mut cur, "left", None, None, Some((volta_number, "start".into())));
            last_attr_idx = prev_attr;
        } else if rhythm.starts_with("voltaStop") || rhythm.starts_with("voltaDiscontinue") {
            // homr often emits `repeatEnd` followed immediately by a trailing `voltaStop` before
            // the next measure begins. Because `repeatEnd` already closed the volta & measure,
            // ignore any trailing `voltaStop` on an empty next measure so `last_volta_measure`
            // is NOT shifted forward (which previously caused Ending 2 to be numbered "1"!).
            if open_volta_in_cur.is_none() && !measure_has_musical_content(&cur) {
                last_attr_idx = prev_attr;
                continue;
            }
            let vn = open_volta_in_cur.take().unwrap_or(volta_number);
            let etype = if rhythm.starts_with("voltaStop") {
                "stop"
            } else {
                "discontinue"
            };
            add_or_merge_barline(&mut cur, "right", None, None, Some((vn, etype.into())));
            volta_closed_in_cur = true;
            last_volta_measure = (measures.len() + 1) as isize;
            last_attr_idx = prev_attr;
        } else if rhythm.contains("barline") {
            if rhythm != "barline" {
                let style = if rhythm == "bolddoublebarline" {
                    "light-heavy"
                } else {
                    "light-light"
                };
                add_or_merge_barline(&mut cur, "right", Some(style.into()), None, None);
            }
            close_measure(
                &mut measures,
                &mut cur,
                &mut clock,
                &mut rest_measures,
                &mut open_volta_in_cur,
                &mut volta_closed_in_cur,
                &mut last_volta_measure,
                nominator,
                active_beats,
                active_beat_type,
            );
            last_attr_idx = None;
        } else if rhythm == "repeatStart" {
            if measure_has_musical_content(&cur) {
                close_measure(
                    &mut measures,
                    &mut cur,
                    &mut clock,
                    &mut rest_measures,
                    &mut open_volta_in_cur,
                    &mut volta_closed_in_cur,
                    &mut last_volta_measure,
                    nominator,
                    active_beats,
                    active_beat_type,
                );
            }
            let can_open = has_any_repeat_end
                && last_repeat_end_idx
                    .map(|end_i| group_idx < end_i)
                    .unwrap_or(false);
            if can_open {
                add_or_merge_barline(
                    &mut cur,
                    "left",
                    Some("heavy-light".into()),
                    Some("forward".into()),
                    None,
                );
            }
            last_attr_idx = None;
        } else if rhythm == "repeatEnd" {
            if let Some(vn) = open_volta_in_cur.take() {
                add_or_merge_barline(&mut cur, "right", None, None, Some((vn, "stop".into())));
                volta_closed_in_cur = true;
            }
            add_or_merge_barline(
                &mut cur,
                "right",
                Some("light-heavy".into()),
                Some("backward".into()),
                None,
            );
            close_measure(
                &mut measures,
                &mut cur,
                &mut clock,
                &mut rest_measures,
                &mut open_volta_in_cur,
                &mut volta_closed_in_cur,
                &mut last_volta_measure,
                nominator,
                active_beats,
                active_beat_type,
            );
            last_attr_idx = None;
        } else if rhythm == "repeatEndStart" {
            if let Some(vn) = open_volta_in_cur.take() {
                add_or_merge_barline(&mut cur, "right", None, None, Some((vn, "stop".into())));
                volta_closed_in_cur = true;
            }
            add_or_merge_barline(
                &mut cur,
                "right",
                Some("light-heavy".into()),
                Some("backward".into()),
                None,
            );
            close_measure(
                &mut measures,
                &mut cur,
                &mut clock,
                &mut rest_measures,
                &mut open_volta_in_cur,
                &mut volta_closed_in_cur,
                &mut last_volta_measure,
                nominator,
                active_beats,
                active_beat_type,
            );
            let can_open = last_repeat_end_idx
                .map(|end_i| group_idx < end_i)
                .unwrap_or(false);
            if can_open {
                add_or_merge_barline(
                    &mut cur,
                    "left",
                    Some("heavy-light".into()),
                    Some("forward".into()),
                    None,
                );
            }
            last_attr_idx = None;
        } else if rhythm.starts_with("dynamic_") || first.articulation.starts_with("dynamic_") {
            for dyn_sym in &group.symbols {
                let mut marks = Vec::new();
                let mut other = None;
                if let Some(name) = dyn_sym.rhythm.strip_prefix("dynamic_") {
                    if name != "empty" {
                        marks.push(name.to_string());
                    }
                }
                if let Some(mod_name) = dyn_sym.articulation.strip_prefix("dynamic_") {
                    other = Some(mod_name.replace("piu", "più"));
                }
                if !marks.is_empty() || other.is_some() {
                    cur.push(MeasureItem::Dynamic {
                        marks,
                        other,
                        staff: staff_of(dyn_sym),
                    });
                }
            }
        }
    }

    if measure_has_musical_content(&cur) || measures.is_empty() {
        close_measure(
            &mut measures,
            &mut cur,
            &mut clock,
            &mut rest_measures,
            &mut open_volta_in_cur,
            &mut volta_closed_in_cur,
            &mut last_volta_measure,
            nominator,
            active_beats,
            active_beat_type,
        );
    }

    // Ensure measure 1 exists and ALWAYS has valid initial time & clef defaults
    // (even if mid-piece meter changes occurred later via `has_any_time`).
    let (final_beats, final_beat_type) =
        first_time_sig.unwrap_or((opening_default_beats, opening_default_beat_type));
    if measures.is_empty() {
        measures.push(vec![MeasureItem::Attributes(AttributesBlock {
            divisions: Some((division / 4).max(1)),
            time: Some((final_beats, final_beat_type)),
            staves: if has_two_staves { Some(2) } else { None },
            clefs: if has_two_staves {
                vec![(1, 'G', '2'), (2, 'F', '4')]
            } else {
                vec![(1, 'G', '2')]
            },
            ..Default::default()
        })]);
    } else {
        for item in measures[0].iter_mut() {
            if let MeasureItem::Attributes(ref mut first_attr) = item {
                if first_attr.time.is_none() {
                    first_attr.time = Some((final_beats, final_beat_type));
                }
                if !has_upper_clef && !first_attr.clefs.iter().any(|&(sn, _, _)| sn == 1) {
                    first_attr.clefs.push((1, 'G', '2'));
                }
                if has_two_staves
                    && !has_lower_clef
                    && !first_attr.clefs.iter().any(|&(sn, _, _)| sn == 2)
                {
                    first_attr.clefs.push((2, 'F', '4'));
                }
                break;
            }
        }
    }

    system_measure_ranges.push((cur_sys_start_m, measures.len()));
    convert_slurs_to_ties(&mut measures);
    sanitize_slurs(&mut measures);

    BuiltPart {
        measures,
        has_two_staves,
        division,
        beats: final_beats,
        beat_type: final_beat_type,
        key_fifths: first_key_fifths,
        system_measure_ranges,
    }
}

fn append_part_xml(
    xml: &mut String,
    part_id: &str,
    measures: &[Vec<MeasureItem>],
    detected_tempo: Option<&DetectedTempo>,
) {
    xml.push_str(&format!("  <part id=\"{part_id}\">\n"));

    for (m_idx, measure) in measures.iter().enumerate() {
        let m_num = m_idx + 1;
        xml.push_str(&format!("    <measure number=\"{m_num}\">\n"));

        let mut emitted_tempo = false;
        for item in measure {
            match item {
                MeasureItem::Attributes(a) => {
                    xml.push_str("      <attributes>\n");
                    if let Some(d) = a.divisions {
                        xml.push_str(&format!("        <divisions>{d}</divisions>\n"));
                    }
                    if let Some(f) = a.key_fifths {
                        xml.push_str(&format!("        <key><fifths>{f}</fifths></key>\n"));
                    }
                    if let Some((b, bt)) = a.time {
                        xml.push_str(&format!(
                            "        <time><beats>{b}</beats><beat-type>{bt}</beat-type></time>\n"
                        ));
                    }
                    if let Some(st) = a.staves {
                        xml.push_str(&format!("        <staves>{st}</staves>\n"));
                    }
                    for &(snum, sign, line) in &a.clefs {
                        xml.push_str(&format!(
                            "        <clef number=\"{snum}\"><sign>{sign}</sign><line>{line}</line></clef>\n"
                        ));
                    }
                    if let Some(mr) = a.multi_rest {
                        xml.push_str(&format!(
                            "        <measure-style><multiple-rest>{mr}</multiple-rest></measure-style>\n"
                        ));
                    }
                    xml.push_str("      </attributes>\n");

                    // Emit detected tempo word & metronome BPM right after Measure 1 attributes
                    if m_idx == 0 && !emitted_tempo {
                        if let Some(t) = detected_tempo {
                            emitted_tempo = true;
                            xml.push_str("      <direction placement=\"above\">\n");
                            if let Some(ref w) = t.word {
                                xml.push_str(&format!(
                                    "        <direction-type><words font-weight=\"bold\">{}</words></direction-type>\n",
                                    xml_escape(w)
                                ));
                            }
                            if t.explicit_metronome {
                                xml.push_str("        <direction-type><metronome>");
                                xml.push_str(&format!("<beat-unit>{}</beat-unit>", t.beat_unit));
                                if t.dotted {
                                    xml.push_str("<beat-unit-dot/>");
                                }
                                xml.push_str(&format!("<per-minute>{}</per-minute>", t.bpm));
                                xml.push_str("</metronome></direction-type>\n");
                            }
                            xml.push_str("        <staff>1</staff>\n");
                            xml.push_str(&format!("        <sound tempo=\"{}\"/>\n", t.bpm));
                            xml.push_str("      </direction>\n");
                        }
                    }
                }
                MeasureItem::Backup(d) => {
                    xml.push_str(&format!("      <backup><duration>{d}</duration></backup>\n"));
                }
                MeasureItem::Forward(d) => {
                    xml.push_str(&format!("      <forward><duration>{d}</duration></forward>\n"));
                }
                MeasureItem::Dynamic { marks, other, staff } => {
                    xml.push_str("      <direction placement=\"below\"><direction-type><dynamics>");
                    for m in marks {
                        xml.push_str(&format!("<{m}/>"));
                    }
                    if let Some(o) = other {
                        xml.push_str(&format!("<other-dynamics>{}</other-dynamics>", xml_escape(o)));
                    }
                    xml.push_str(&format!(
                        "</dynamics></direction-type><staff>{staff}</staff></direction>\n"
                    ));
                }
                MeasureItem::Barline {
                    location,
                    style,
                    repeat,
                    ending,
                } => {
                    xml.push_str(&format!("      <barline location=\"{location}\">"));
                    if let Some(st) = style {
                        xml.push_str(&format!("<bar-style>{st}</bar-style>"));
                    }
                    if let Some((num, etype)) = ending {
                        xml.push_str(&format!("<ending number=\"{num}\" type=\"{etype}\"/>"));
                    }
                    if let Some(rep) = repeat {
                        xml.push_str(&format!("<repeat direction=\"{rep}\"/>"));
                    }
                    xml.push_str("</barline>\n");
                }
                MeasureItem::Note(n) => {
                    xml.push_str("      <note>");
                    if n.is_grace {
                        xml.push_str("<grace/>");
                    }
                    if n.is_chord {
                        xml.push_str("<chord/>");
                    }
                    if let Some((step, alter, oct)) = n.pitch {
                        xml.push_str("<pitch>");
                        xml.push_str(&format!("<step>{step}</step>"));
                        if alter != 0 {
                            xml.push_str(&format!("<alter>{alter}</alter>"));
                        }
                        xml.push_str(&format!("<octave>{oct}</octave>"));
                        xml.push_str("</pitch>");
                    } else if n.is_measure_rest {
                        xml.push_str("<rest measure=\"yes\"/>");
                    } else {
                        xml.push_str("<rest/>");
                    }
                    if let Some(d) = n.duration {
                        xml.push_str(&format!("<duration>{d}</duration>"));
                    }
                    if n.tie_stop {
                        xml.push_str("<tie type=\"stop\"/>");
                    }
                    if n.tie_start {
                        xml.push_str("<tie type=\"start\"/>");
                    }
                    xml.push_str(&format!("<voice>{}</voice>", n.voice));
                    if let Some(nt) = n.note_type {
                        xml.push_str(&format!("<type>{nt}</type>"));
                    }
                    for _ in 0..n.dots {
                        xml.push_str("<dot/>");
                    }
                    if let Some((act, norm)) = n.time_mod {
                        xml.push_str(&format!(
                            "<time-modification><actual-notes>{act}</actual-notes><normal-notes>{norm}</normal-notes></time-modification>"
                        ));
                    }
                    xml.push_str(&format!("<staff>{}</staff>", n.staff));
                    for &(bnum, bval) in &n.beams {
                        xml.push_str(&format!("<beam number=\"{bnum}\">{bval}</beam>"));
                    }

                    let has_notations = n.tie_start
                        || n.tie_stop
                        || n.slur_start
                        || n.slur_stop
                        || n.tuplet_start
                        || n.tuplet_stop
                        || n.fermata
                        || n.arpeggiate
                        || !n.articulations.is_empty()
                        || !n.ornaments.is_empty();
                    if has_notations {
                        xml.push_str("<notations>");
                        if n.tie_stop {
                            xml.push_str("<tied type=\"stop\"/>");
                        }
                        if n.tie_start {
                            xml.push_str("<tied type=\"start\"/>");
                        }
                        if n.tuplet_start {
                            xml.push_str("<tuplet type=\"start\" bracket=\"yes\"/>");
                        }
                        if n.tuplet_stop {
                            xml.push_str("<tuplet type=\"stop\"/>");
                        }
                        if n.slur_stop {
                            xml.push_str(&format!(
                                "<slur type=\"stop\" number=\"{}\"/>",
                                n.staff
                            ));
                        }
                        if n.slur_start {
                            xml.push_str(&format!(
                                "<slur type=\"start\" number=\"{}\"/>",
                                n.staff
                            ));
                        }
                        if n.fermata {
                            xml.push_str("<fermata/>");
                        }
                        if n.arpeggiate {
                            xml.push_str("<arpeggiate/>");
                        }
                        if !n.articulations.is_empty() {
                            xml.push_str("<articulations>");
                            for a in &n.articulations {
                                xml.push_str(&format!("<{a}/>"));
                            }
                            xml.push_str("</articulations>");
                        }
                        if !n.ornaments.is_empty() {
                            xml.push_str("<ornaments>");
                            for o in &n.ornaments {
                                xml.push_str(&format!("<{o}/>"));
                            }
                            xml.push_str("</ornaments>");
                        }
                        xml.push_str("</notations>");
                    }
                    xml.push_str("</note>\n");
                }
            }
        }
        xml.push_str("    </measure>\n");
    }

    xml.push_str("  </part>\n");
}
