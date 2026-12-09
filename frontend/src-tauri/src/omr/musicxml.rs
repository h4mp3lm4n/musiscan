use std::collections::{BTreeMap, HashMap, HashSet};

use super::vocab::{
    group_into_chords_raw, is_lower_position, lcm, remove_duplicated_symbols, EncodedSymbol,
    Rational, EMPTY, NONOTE,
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
            // Normalize missing position (".") on notes/rests to "upper" so notes in the
            // same chord are never split into colliding voices on staff 1.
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
    },
}

#[derive(Debug, Clone, Default)]
struct AttributesBlock {
    divisions: Option<i64>,
    key_fifths: Option<i32>,
    time: Option<(i64, u32)>,
    staves: Option<u8>,
    clefs: Vec<(u8, char, char)>, // (staff_num, sign, line)
    multi_rest: Option<u32>,
}

#[derive(Debug, Clone)]
struct NoteItem {
    is_chord: bool,
    is_grace: bool,
    is_measure_rest: bool,
    pitch: Option<(char, i8, u8)>, // (step, alter, octave); None = rest
    duration: Option<i64>,
    note_type: Option<&'static str>,
    dots: u32,
    time_mod: Option<(u32, u32)>,
    voice: u8,
    staff: u8,
    position: String,
    articulations: Vec<String>,
    ornaments: Vec<String>,
    fermata: bool,
    arpeggiate: bool,
    slur_start: bool,
    slur_stop: bool,
    tie_start: bool,
    tie_stop: bool,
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

fn find_division_and_nominators(groups: &[SymbolChord]) -> (i64, Vec<Rational>) {
    let mut durations: Vec<Rational> = vec![Rational::new(1, 4)];
    let mut cur_measure = Rational::ZERO;
    let mut segments: Vec<Vec<Rational>> = vec![Vec::new()];
    let mut has_ts = false;

    for chord in groups {
        let first = match chord.symbols.first() {
            Some(s) => s,
            None => continue,
        };
        if first.rhythm.starts_with("timeSignature") {
            if cur_measure.is_positive() {
                segments.last_mut().unwrap().push(cur_measure);
                cur_measure = Rational::ZERO;
            }
            if has_ts {
                segments.push(Vec::new());
            }
            has_ts = true;
        } else if chord.is_barline() && cur_measure.is_positive() {
            segments.last_mut().unwrap().push(cur_measure);
            cur_measure = Rational::ZERO;
        } else {
            for sym in &chord.symbols {
                if sym.is_note_or_rest() {
                    let f = sym.get_duration().fraction;
                    if f.is_positive() {
                        durations.push(f);
                    }
                }
            }
            let d = chord.get_duration();
            if d.is_positive() {
                cur_measure = cur_measure.add(d);
            }
        }
    }
    if cur_measure.is_positive() {
        segments.last_mut().unwrap().push(cur_measure);
    }

    let mut common: u64 = 4;
    for d in &durations {
        if d.is_positive() {
            let den = d.den as u64;
            // Only factor denominators with standard musical prime factors (2, 3, 5, 7)
            // so a noisy irregular tuplet never forces an inexact division truncation!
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

    let mut all_measures: Vec<Rational> = segments
        .iter()
        .flat_map(|s| s.iter().copied())
        .collect();
    if all_measures.is_empty() {
        return (division, vec![Rational::ONE; segments.len()]);
    }
    all_measures.sort();
    let mut following = all_measures[all_measures.len() / 2];

    let mut nominators: Vec<Rational> = Vec::with_capacity(segments.len());
    for seg in segments.into_iter().rev() {
        if !seg.is_empty() {
            let mut sorted = seg;
            sorted.sort();
            following = sorted[sorted.len() / 2];
        }
        nominators.push(following);
    }
    nominators.reverse();

    (division, nominators)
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
        articulations,
        ornaments,
        fermata,
        arpeggiate,
        slur_start,
        slur_stop,
        tie_start: false,
        tie_stop: false,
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
        articulations: Vec::new(),
        ornaments: Vec::new(),
        fermata: false,
        arpeggiate: false,
        slur_start: false,
        slur_stop: false,
        tie_start: false,
        tie_stop: false,
    }
}

fn rebalance_measure_voices(items: &mut [MeasureItem]) {
    struct Event {
        staff: u8,
        start: i64,
        end: i64,
        indices: Vec<usize>,
    }

    let mut events: Vec<Event> = Vec::new();
    let mut cur_time: i64 = 0;
    let mut last_start: i64 = 0;

    for (idx, item) in items.iter().enumerate() {
        match item {
            MeasureItem::Backup(d) => cur_time = (cur_time - *d).max(0),
            MeasureItem::Forward(d) => cur_time += *d,
            MeasureItem::Note(n) => {
                let dur = n.duration.unwrap_or(0);
                let start = if n.is_chord { last_start } else { cur_time };
                let end = start + dur;
                if n.is_chord {
                    if let Some(prev) = events.last_mut() {
                        if prev.staff == n.staff && prev.start == start && prev.end == end {
                            prev.indices.push(idx);
                            continue;
                        }
                    }
                    events.push(Event {
                        staff: n.staff,
                        start,
                        end,
                        indices: vec![idx],
                    });
                } else {
                    last_start = start;
                    cur_time += dur;
                    events.push(Event {
                        staff: n.staff,
                        start,
                        end,
                        indices: vec![idx],
                    });
                }
            }
            _ => {}
        }
    }

    let mut by_staff: HashMap<u8, Vec<Event>> = HashMap::new();
    for ev in events {
        by_staff.entry(ev.staff).or_default().push(ev);
    }

    for (staff, mut staff_events) in by_staff {
        staff_events.sort_by_key(|e| (e.start, e.end));
        let mut active: Vec<(i64, u8)> = Vec::new();
        for ev in staff_events {
            active.retain(|&(end, _)| end > ev.start);
            let used: HashSet<u8> = active.iter().map(|&(_, v)| v).collect();
            let prefers_second = match &items[ev.indices[0]] {
                MeasureItem::Note(n) => n.position.ends_with('2'),
                _ => false,
            };
            let mut voice_no: u8 = if prefers_second { 2 } else { 1 };
            if used.contains(&voice_no) {
                voice_no = 1;
                while used.contains(&voice_no) && voice_no < 4 {
                    voice_no += 1;
                }
            }
            active.push((ev.end, voice_no));
            let v_num = xml_voice(staff, voice_no - 1);
            for idx in ev.indices {
                if let MeasureItem::Note(ref mut n) = items[idx] {
                    n.voice = v_num;
                }
            }
        }
    }
}

fn convert_slurs_to_ties(measures: &mut [Vec<MeasureItem>]) {
    // Track previous chord note indices: (measure_idx, item_idx) per (staff, voice)
    let mut prev_by_voice: HashMap<(u8, u8), Vec<(usize, usize)>> = HashMap::new();

    for m_idx in 0..measures.len() {
        // Group notes in this measure into chord events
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

        for ev in events {
            let (fm, fi) = ev[0];
            let key = match &measures[fm][fi] {
                MeasureItem::Note(n) => (n.staff, n.voice),
                _ => continue,
            };
            if let Some(before) = prev_by_voice.get(&key).cloned() {
                for &(bm, bi) in &before {
                    let (has_start, pitch) = match &measures[bm][bi] {
                        MeasureItem::Note(n) => (n.slur_start, n.pitch),
                        _ => (false, None),
                    };
                    if !has_start || pitch.is_none() {
                        continue;
                    }
                    let mut matched_after: Option<(usize, usize)> = None;
                    for &(am, ai) in &ev {
                        if let MeasureItem::Note(ref an) = measures[am][ai] {
                            if an.pitch == pitch && an.slur_stop {
                                matched_after = Some((am, ai));
                                break;
                            }
                        }
                    }
                    if let Some((am, ai)) = matched_after {
                        if let MeasureItem::Note(ref mut bn) = measures[bm][bi] {
                            bn.slur_start = false;
                            bn.tie_start = true;
                        }
                        if let MeasureItem::Note(ref mut an) = measures[am][ai] {
                            an.slur_stop = false;
                            an.tie_stop = true;
                        }
                    }
                }
            }
            prev_by_voice.insert(key, ev);
        }
    }
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Converts a sequence of homr EncodedSymbols (with "newline" markers between systems)
/// into a clean, OSMD- and MIDI-compatible MusicXML 4.0 document.
pub fn generate_musicxml(raw_symbols: &[EncodedSymbol], title: &str) -> String {
    let cleaned = remove_duplicated_symbols(raw_symbols, true);
    let has_two_staves = cleaned.iter().any(|s| is_lower_position(&s.position));

    // Group & sort chords like homr's sort_token_chords
    let raw_groups = group_into_chords_raw(&cleaned);
    let sorted_groups: Vec<SymbolChord> = raw_groups
        .into_iter()
        .map(|mut chord| {
            chord.sort_by(|a, b| b.sort_key().cmp(&a.sort_key()));
            SymbolChord { symbols: chord }
        })
        .collect();
    let groups = split_mixed_chords(sorted_groups);

    // Preserve valid classical repeats (including a backward :| without an opening |: at bar 1,
    // such as Für Elise!). Only skip an unclosed forward |: if there is no backward :| after it.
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

    let (division, nominators) = find_division_and_nominators(&groups);
    let mut nominator = nominators.first().copied().unwrap_or(Rational::ONE);
    let mut time_sig_idx = 0usize;
    let mut default_beats: i64 = (nominator.mul_int(4)).max(1) * (division / 4);

    let mut measures: Vec<Vec<MeasureItem>> = Vec::new();
    let mut cur: Vec<MeasureItem> = Vec::new();
    let mut clock = GroupClock::new();
    let mut rest_measures: u32 = 0;

    // Initial attributes block in measure 1
    let mut init_attr = AttributesBlock {
        divisions: Some((division / 4).max(1)),
        staves: if has_two_staves { Some(2) } else { None },
        ..Default::default()
    };
    cur.push(MeasureItem::Attributes(init_attr.clone()));
    let mut last_attr_idx: Option<usize> = Some(0);
    let _ = &mut init_attr;

    let mut has_any_time = false;
    let mut has_upper_clef = false;
    let mut has_lower_clef = false;

    let close_measure = |measures: &mut Vec<Vec<MeasureItem>>,
                         cur: &mut Vec<MeasureItem>,
                         clock: &mut GroupClock,
                         rest_measures: &mut u32,
                         nominator: Rational| {
        rebalance_measure_voices(cur);
        measures.push(std::mem::take(cur));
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
                let gap = clock.wait_for_voices(group);
                if gap.is_positive() {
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
            // Skip explicit <print new-system="yes"/> so OSMD smart auto-zoom wraps naturally on mobile!
            continue;
        } else if rhythm.starts_with("clef_") {
            // Always start or reuse attributes block cleanly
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
                }
                last_attr_idx = Some(idx);
            }
        } else if let Some(denom_str) = rhythm.strip_prefix("timeSignature/") {
            if let Ok(denom) = denom_str.parse::<u32>() {
                nominator = nominators
                    .get(time_sig_idx.min(nominators.len().saturating_sub(1)))
                    .copied()
                    .unwrap_or(Rational::ONE);
                time_sig_idx += 1;
                let beats = nominator.mul_int(denom as i64).max(1);
                default_beats = beats * (division / (denom as i64).max(1)).max(1);
                let idx = match prev_attr {
                    Some(i) => i,
                    None => {
                        cur.push(MeasureItem::Attributes(AttributesBlock::default()));
                        cur.len() - 1
                    }
                };
                if let MeasureItem::Attributes(ref mut a) = cur[idx] {
                    a.time = Some((beats, denom));
                    has_any_time = true;
                }
                last_attr_idx = Some(idx);
            }
        } else if rhythm.contains("barline") {
            if rhythm != "barline" {
                let style = if rhythm == "bolddoublebarline" {
                    "light-heavy"
                } else {
                    "light-light"
                };
                cur.push(MeasureItem::Barline {
                    location: "right".into(),
                    style: Some(style.into()),
                    repeat: None,
                });
            }
            close_measure(&mut measures, &mut cur, &mut clock, &mut rest_measures, nominator);
            last_attr_idx = None;
        } else if rhythm == "repeatStart" {
            if !cur.is_empty() {
                close_measure(&mut measures, &mut cur, &mut clock, &mut rest_measures, nominator);
            }
            let can_open = has_any_repeat_end
                && last_repeat_end_idx.map(|end_i| group_idx < end_i).unwrap_or(false);
            if can_open {
                cur.push(MeasureItem::Barline {
                    location: "left".into(),
                    style: Some("heavy-light".into()),
                    repeat: Some("forward".into()),
                });
            }
            last_attr_idx = None;
        } else if rhythm == "repeatEnd" {
            cur.push(MeasureItem::Barline {
                location: "right".into(),
                style: Some("light-heavy".into()),
                repeat: Some("backward".into()),
            });
            close_measure(&mut measures, &mut cur, &mut clock, &mut rest_measures, nominator);
            last_attr_idx = None;
        } else if rhythm == "repeatEndStart" {
            cur.push(MeasureItem::Barline {
                location: "right".into(),
                style: Some("light-heavy".into()),
                repeat: Some("backward".into()),
            });
            close_measure(&mut measures, &mut cur, &mut clock, &mut rest_measures, nominator);
            let can_open = last_repeat_end_idx.map(|end_i| group_idx < end_i).unwrap_or(false);
            if can_open {
                cur.push(MeasureItem::Barline {
                    location: "left".into(),
                    style: Some("heavy-light".into()),
                    repeat: Some("forward".into()),
                });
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

    if !cur.is_empty() {
        close_measure(&mut measures, &mut cur, &mut clock, &mut rest_measures, nominator);
    }

    // Ensure measure 1 exists and has valid time & clef defaults
    if measures.is_empty() {
        measures.push(vec![MeasureItem::Attributes(AttributesBlock {
            divisions: Some(1),
            time: Some((4, 4)),
            clefs: vec![(1, 'G', '2')],
            ..Default::default()
        })]);
    } else if let Some(MeasureItem::Attributes(ref mut first_attr)) = measures[0].first_mut() {
        if !has_any_time && first_attr.time.is_none() {
            let beats = nominator.mul_int(4).max(1);
            first_attr.time = Some((beats, 4));
        }
        if !has_upper_clef && !first_attr.clefs.iter().any(|&(sn, _, _)| sn == 1) {
            first_attr.clefs.push((1, 'G', '2'));
        }
        if has_two_staves && !has_lower_clef && !first_attr.clefs.iter().any(|&(sn, _, _)| sn == 2)
        {
            first_attr.clefs.push((2, 'F', '4'));
        }
    }

    convert_slurs_to_ties(&mut measures);

    // Serialize to clean MusicXML 4.0 string
    let mut xml = String::with_capacity(measures.len() * 600 + 1024);
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<score-partwise version=\"4.0\">\n");
    xml.push_str("  <work><work-title>");
    xml.push_str(&xml_escape(title));
    xml.push_str("</work-title></work>\n");
    xml.push_str(
        "  <identification><encoding><software>MusiScan Native ONNX</software></encoding></identification>\n",
    );

    let (part_name, inst_sound, midi_prog) = if has_two_staves {
        ("Piano", "keyboard.piano", 1)
    } else {
        ("Part 1", "keyboard.piano", 1)
    };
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
    xml.push_str("  <part id=\"P1\">\n");

    for (m_idx, measure) in measures.iter().enumerate() {
        let m_num = m_idx + 1;
        xml.push_str(&format!("    <measure number=\"{m_num}\">\n"));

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
                } => {
                    xml.push_str(&format!("      <barline location=\"{location}\">"));
                    if let Some(st) = style {
                        xml.push_str(&format!("<bar-style>{st}</bar-style>"));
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

                    let has_notations = n.tie_start
                        || n.tie_stop
                        || n.slur_start
                        || n.slur_stop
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
    xml.push_str("</score-partwise>\n");
    xml
}
