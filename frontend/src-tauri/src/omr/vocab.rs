use std::collections::HashMap;

pub const NONOTE: &str = ".";
pub const EMPTY: &str = "_";

pub const VALID_TIME_SIGNATURE_DENOMINATORS: &[u32] = &[1, 2, 3, 4, 6, 8, 12, 16, 32, 48];

pub const DYNAMICS: &[&str] = &[
    "pppp", "ppp", "pp", "p", "mp", "mf", "f", "ff", "fff", "sfz", "sffz", "fp", "sf", "fz",
    "rf", "rfz", "sfp", "empty",
];

pub const DYNAMICS_MODIFIER: &[&str] = &[
    "piu", "dolce", "poco", "espress", "subito", "atempo", "leggiero", "pocopiu", "sempre",
];

const ARTICULATIONS_LIEDER: &[&str] = &[
    "accent",
    "accent_accentStrong",
    "accent_arpeggiate",
    "accent_arpeggiate_fermata",
    "accent_arpeggiate_staccato",
    "accent_arpeggiate_tenuto",
    "accent_breathMark",
    "accent_breathMark_fermata",
    "accent_fermata",
    "accent_fermata_tremolo",
    "accent_staccatissimo",
    "accent_staccato",
    "accent_staccato_tenuto",
    "accent_staccato_tremolo",
    "accent_staccato_trill",
    "accent_tenuto",
    "accent_tremolo",
    "accent_trill",
    "accentStrong",
    "accentStrong_arpeggiate",
    "accentStrong_arpeggiate_fermata",
    "accentStrong_arpeggiate_staccato",
    "accentStrong_arpeggiate_tenuto",
    "accentStrong_breathMark",
    "accentStrong_breathMark_fermata",
    "accentStrong_fermata",
    "accentStrong_fermata_tremolo",
    "accentStrong_staccatissimo",
    "accentStrong_staccato",
    "accentStrong_staccato_tenuto",
    "accentStrong_staccato_tremolo",
    "accentStrong_staccato_trill",
    "accentStrong_tenuto",
    "accentStrong_tremolo",
    "accentStrong_trill",
    "arpeggiate",
    "arpeggiate_breathMark",
    "arpeggiate_fermata",
    "arpeggiate_fermata_staccato",
    "arpeggiate_fermata_tenuto",
    "arpeggiate_staccatissimo",
    "arpeggiate_staccatissimo_staccato",
    "arpeggiate_staccato",
    "arpeggiate_staccato_tenuto",
    "arpeggiate_tenuto",
    "arpeggiate_tremolo",
    "arpeggiate_trill",
    "breathMark",
    "breathMark_fermata",
    "breathMark_fermata_tenuto",
    "breathMark_staccato",
    "breathMark_tenuto",
    "breathMark_tremolo",
    "breathMark_trill",
    "fermata",
    "fermata_staccato",
    "fermata_tenuto",
    "fermata_tremolo",
    "fermata_trill",
    "fermata_turn",
    "mordent",
    "staccatissimo",
    "staccatissimo_staccato",
    "staccatissimo_staccato_tenuto",
    "staccatissimo_staccato_tenuto_trill",
    "staccatissimo_tenuto",
    "staccato",
    "staccato_tenuto",
    "staccato_tremolo",
    "staccato_trill",
    "staccato_turn",
    "tenuto",
    "tenuto_tremolo",
    "tenuto_trill",
    "tremolo",
    "trill",
    "trill_turn",
    "turn",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Rational {
    pub num: i64,
    pub den: i64,
}

impl Rational {
    pub const ZERO: Rational = Rational { num: 0, den: 1 };
    pub const ONE: Rational = Rational { num: 1, den: 1 };

    pub fn new(num: i64, den: i64) -> Self {
        if den == 0 {
            return Self::ZERO;
        }
        let (mut n, mut d) = if den < 0 { (-num, -den) } else { (num, den) };
        if n == 0 {
            return Self::ZERO;
        }
        let g = gcd(n.unsigned_abs(), d.unsigned_abs()) as i64;
        n /= g;
        d /= g;
        Self { num: n, den: d }
    }

    pub fn add(self, other: Self) -> Self {
        Self::new(self.num * other.den + other.num * self.den, self.den * other.den)
    }

    pub fn sub(self, other: Self) -> Self {
        Self::new(self.num * other.den - other.num * self.den, self.den * other.den)
    }

    pub fn mul(self, other: Self) -> Self {
        Self::new(self.num * other.num, self.den * other.den)
    }

    pub fn mul_int(self, k: i64) -> i64 {
        (self.num * k) / self.den
    }

    pub fn is_positive(self) -> bool {
        self.num > 0
    }
}

impl PartialOrd for Rational {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Rational {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        (self.num as i128 * other.den as i128).cmp(&(other.num as i128 * self.den as i128))
    }
}

pub fn gcd(mut a: u64, mut b: u64) -> u64 {
    while b != 0 {
        let t = b;
        b = a % b;
        a = t;
    }
    a.max(1)
}

pub fn lcm(a: u64, b: u64) -> u64 {
    if a == 0 || b == 0 {
        return 1;
    }
    (a / gcd(a, b)).saturating_mul(b)
}

#[derive(Debug, Clone, Copy)]
pub struct SymbolDuration {
    pub dots: u32,
    pub actual_notes: u32,
    pub normal_notes: u32,
    pub fraction: Rational,
    pub kern: u32,
}

fn prior_power_of_two(n: u32) -> u32 {
    if n < 1 {
        return 1;
    }
    1u32 << (31 - n.leading_zeros())
}

pub fn kern_to_symbol_duration(kern: &str) -> SymbolDuration {
    if kern.ends_with('m') {
        return SymbolDuration {
            dots: 0,
            actual_notes: 1,
            normal_notes: 1,
            fraction: Rational::ONE,
            kern: 4,
        };
    }

    let digit_end = kern
        .char_indices()
        .take_while(|(_, c)| c.is_ascii_digit())
        .last()
        .map(|(i, c)| i + c.len_utf8())
        .unwrap_or(0);

    let base_str = &kern[..digit_end];
    let rest = &kern[digit_end..];
    let base: u32 = if base_str.is_empty() {
        4
    } else {
        base_str.parse().unwrap_or(4)
    };
    let dots = rest.chars().filter(|&c| c == '.').count() as u32;

    if kern.contains('G') {
        return SymbolDuration {
            dots,
            actual_notes: 1,
            normal_notes: 1,
            fraction: Rational::ZERO,
            kern: base,
        };
    }
    if base == 0 {
        let mut dur = Rational::ONE;
        let mut add = Rational::new(1, 2);
        for _ in 0..dots {
            dur = dur.add(add);
            add = add.mul(Rational::new(1, 2));
        }
        return SymbolDuration {
            dots,
            actual_notes: 1,
            normal_notes: 1,
            fraction: dur,
            kern: 0,
        };
    }

    let (base_dur, raw_actual, raw_normal, out_kern) = if base & (base - 1) == 0 {
        (Rational::new(1, base as i64), 1u32, 1u32, base)
    } else {
        let normal = prior_power_of_two(base);
        (Rational::new(1, normal as i64), base, normal, normal)
    };

    let ratio = Rational::new(raw_actual as i64, raw_normal as i64);
    let actual_notes = ratio.num as u32;
    let normal_notes = ratio.den as u32;

    let mut dur = base_dur;
    let mut add = dur.mul(Rational::new(1, 2));
    for _ in 0..dots {
        dur = dur.add(add);
        add = add.mul(Rational::new(1, 2));
    }
    if actual_notes != normal_notes {
        dur = dur.mul(Rational::new(normal_notes as i64, actual_notes as i64));
    }

    SymbolDuration {
        dots,
        actual_notes,
        normal_notes,
        fraction: dur,
        kern: out_kern,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncodedSymbol {
    pub rhythm: String,
    pub pitch: String,
    pub lift: String,
    pub articulation: String,
    pub slur: String,
    pub position: String,
}

impl EncodedSymbol {
    pub fn control(rhythm: &str) -> Self {
        Self {
            rhythm: rhythm.to_string(),
            pitch: NONOTE.to_string(),
            lift: NONOTE.to_string(),
            articulation: NONOTE.to_string(),
            slur: NONOTE.to_string(),
            position: NONOTE.to_string(),
        }
    }

    pub fn is_note_or_rest(&self) -> bool {
        self.rhythm.starts_with("note") || self.rhythm.starts_with("rest")
    }

    pub fn is_barline_or_repeat(&self) -> bool {
        self.rhythm.contains("barline") || self.rhythm.contains("repeat")
    }

    pub fn get_duration(&self) -> SymbolDuration {
        if !self.is_note_or_rest() {
            return SymbolDuration {
                dots: 0,
                actual_notes: 1,
                normal_notes: 1,
                fraction: Rational::ZERO,
                kern: 1,
            };
        }
        let kern = self.rhythm.split('_').nth(1).unwrap_or("4");
        kern_to_symbol_duration(kern)
    }

    pub fn remove_tuplet(&self) -> Self {
        let Some((prefix, rest)) = self.rhythm.split_once('_') else {
            return self.clone();
        };
        if prefix != "note" && prefix != "rest" {
            return self.clone();
        }
        let digit_end = rest
            .char_indices()
            .take_while(|(_, c)| c.is_ascii_digit())
            .last()
            .map(|(i, c)| i + c.len_utf8())
            .unwrap_or(0);
        if digit_end == 0 {
            return self.clone();
        }
        let mut dur: u32 = match rest[..digit_end].parse() {
            Ok(v) => v,
            Err(_) => return self.clone(),
        };
        let suffix = &rest[digit_end..];
        if dur % 3 == 0 {
            dur = (dur / 3) * 2;
        } else if dur % 5 == 0 {
            dur = (dur / 5) * 4;
        } else if dur % 7 == 0 {
            dur = (dur / 7) * 4;
        } else {
            return self.clone();
        }
        let mut out = self.clone();
        out.rhythm = format!("{prefix}_{dur}{suffix}");
        out
    }

    pub fn to_upper_position(&self) -> Self {
        if !is_lower_position(&self.position) {
            return self.clone();
        }
        let mut out = self.clone();
        out.position = self.position.replacen("lower", "upper", 1);
        out
    }

    pub fn sort_key(&self) -> String {
        format!(
            "{} {} {} {} {} {}",
            self.rhythm, self.pitch, self.lift, self.articulation, self.slur, self.position
        )
    }
}

pub fn is_lower_position(pos: &str) -> bool {
    pos.starts_with("lower")
}

pub struct Vocabulary {
    pub rhythm: Vec<String>,
    pub pitch: Vec<String>,
    pub lift: Vec<String>,
    pub position: Vec<String>,
    pub articulation: Vec<String>,
    pub slur: Vec<String>,
}

impl Vocabulary {
    pub fn build() -> Self {
        // 1. Rhythm (exact order matching homr/transformer/vocabulary.py)
        let mut rhythm: Vec<String> = Vec::with_capacity(280);
        for t in ["PAD", "BOS", "EOS", "chord"] {
            rhythm.push(t.to_string());
        }
        for t in [
            "barline",
            "doublebarline",
            "bolddoublebarline",
            "repeatStart",
            "repeatEnd",
            "repeatEndStart",
            "voltaStart",
            "voltaStop",
            "voltaDiscontinue",
        ] {
            rhythm.push(t.to_string());
        }
        for c in 3..6 {
            rhythm.push(format!("clef_F{c}"));
        }
        for c in 1..6 {
            rhythm.push(format!("clef_C{c}"));
        }
        for c in 1..3 {
            rhythm.push(format!("clef_G{c}"));
        }
        rhythm.push("clef_TAB5".to_string());
        for c in -7..=7 {
            rhythm.push(format!("keySignature_{c}"));
        }
        for c in VALID_TIME_SIGNATURE_DENOMINATORS {
            rhythm.push(format!("timeSignature/{c}"));
        }
        for c in 2..11 {
            rhythm.push(format!("rest_{c}m"));
        }

        let kern_base_durations = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 32, 64, 128];
        let dots = ["", ".", ".."];
        let grace = ["", "G"];
        let mut kern_values: Vec<String> = Vec::new();
        for d in kern_base_durations {
            for g in grace {
                for dot in dots {
                    kern_values.push(format!("{d}{g}{dot}"));
                }
            }
        }
        let irregular_durations = [
            7, 11, 13, 18, 20, 21, 22, 24, 26, 28, 30, 34, 36, 40, 48, 56, 96,
        ];

        for v in &kern_values {
            rhythm.push(format!("note_{v}"));
        }
        for d in irregular_durations {
            rhythm.push(format!("note_{d}"));
        }
        for v in &kern_values {
            rhythm.push(format!("rest_{v}"));
        }
        for d in irregular_durations {
            rhythm.push(format!("rest_{d}"));
        }
        for d in DYNAMICS {
            rhythm.push(format!("dynamic_{d}"));
        }

        // 2. Pitch (exact order: ".", "_", then reversed [C0..B9])
        let mut pitch: Vec<String> = vec![NONOTE.to_string(), EMPTY.to_string()];
        let note_names = ["C", "D", "E", "F", "G", "A", "B"];
        let mut pitches_asc: Vec<String> = Vec::with_capacity(70);
        for octave in 0..10 {
            for n in note_names {
                pitches_asc.push(format!("{n}{octave}"));
            }
        }
        pitches_asc.reverse();
        pitch.extend(pitches_asc);

        // 3. Lift
        let lift: Vec<String> = [NONOTE, EMPTY, "#", "##", "N", "b", "bb"]
            .into_iter()
            .map(String::from)
            .collect();

        // 4. Position
        let position: Vec<String> = [NONOTE, "upper", "upper2", "lower", "lower2"]
            .into_iter()
            .map(String::from)
            .collect();

        // 5. Articulation
        let mut articulation: Vec<String> = vec![NONOTE.to_string(), EMPTY.to_string()];
        for a in ARTICULATIONS_LIEDER {
            articulation.push((*a).to_string());
        }
        for d in DYNAMICS_MODIFIER {
            articulation.push(format!("dynamic_{d}"));
        }

        // 6. Slur
        let slur: Vec<String> = [NONOTE, EMPTY, "slurStart_slurStop", "slurStart", "slurStop"]
            .into_iter()
            .map(String::from)
            .collect();

        Self {
            rhythm,
            pitch,
            lift,
            position,
            articulation,
            slur,
        }
    }

    pub fn decode(
        &self,
        rhythm_id: usize,
        pitch_id: usize,
        lift_id: usize,
        position_id: usize,
        articulation_id: usize,
        slur_id: usize,
    ) -> EncodedSymbol {
        EncodedSymbol {
            rhythm: self
                .rhythm
                .get(rhythm_id)
                .cloned()
                .unwrap_or_else(|| "PAD".to_string()),
            pitch: self
                .pitch
                .get(pitch_id)
                .cloned()
                .unwrap_or_else(|| NONOTE.to_string()),
            lift: self
                .lift
                .get(lift_id)
                .cloned()
                .unwrap_or_else(|| NONOTE.to_string()),
            position: self
                .position
                .get(position_id)
                .cloned()
                .unwrap_or_else(|| NONOTE.to_string()),
            articulation: self
                .articulation
                .get(articulation_id)
                .cloned()
                .unwrap_or_else(|| NONOTE.to_string()),
            slur: self
                .slur
                .get(slur_id)
                .cloned()
                .unwrap_or_else(|| NONOTE.to_string()),
        }
    }
}

pub fn group_into_chords_raw(symbols: &[EncodedSymbol]) -> Vec<Vec<EncodedSymbol>> {
    let mut chords: Vec<Vec<EncodedSymbol>> = Vec::new();
    let mut is_in_chord = false;
    for sym in symbols {
        if sym.rhythm == "chord" {
            is_in_chord = true;
        } else if is_in_chord && !chords.is_empty() {
            chords.last_mut().unwrap().push(sym.clone());
            is_in_chord = false;
        } else {
            chords.push(vec![sym.clone()]);
        }
    }
    chords
}

fn flatten_chords(chords: Vec<Vec<EncodedSymbol>>) -> Vec<EncodedSymbol> {
    let mut out = Vec::new();
    for chord in chords {
        let mut first = true;
        for sym in chord {
            if !first {
                out.push(EncodedSymbol::control("chord"));
            }
            out.push(sym);
            first = false;
        }
    }
    out
}

fn group_into_measures(chords: Vec<Vec<EncodedSymbol>>) -> Vec<Vec<Vec<EncodedSymbol>>> {
    let mut measures = Vec::new();
    let mut cur = Vec::new();
    for chord in chords {
        let is_bar = chord.first().map(|s| s.is_barline_or_repeat()).unwrap_or(false);
        cur.push(chord);
        if is_bar {
            measures.push(cur);
            cur = Vec::new();
        }
    }
    if !cur.is_empty() {
        measures.push(cur);
    }
    measures
}

fn measure_duration(measure: &[Vec<EncodedSymbol>]) -> Rational {
    let mut total = Rational::ZERO;
    for chord in measure {
        let mut dur = Rational::ZERO;
        for sym in chord {
            if sym.is_note_or_rest() {
                let f = sym.get_duration().fraction;
                if f.is_positive() && (dur == Rational::ZERO || f < dur) {
                    dur = f;
                }
            }
        }
        total = total.add(dur);
    }
    total
}

fn fix_over_eager_tuplets(chords: Vec<Vec<EncodedSymbol>>) -> Vec<Vec<EncodedSymbol>> {
    let measures = group_into_measures(chords);
    if measures.is_empty() {
        return Vec::new();
    }
    let mut durations: Vec<Rational> = measures.iter().map(|m| measure_duration(m)).collect();
    durations.sort();
    let typical = durations[durations.len() / 2];

    let mut out = Vec::new();
    for measure in measures {
        if measure_duration(&measure) < typical {
            for chord in measure {
                out.push(chord.into_iter().map(|s| s.remove_tuplet()).collect());
            }
        } else {
            out.extend(measure);
        }
    }
    out
}

fn only_keep_lower_staff_if_clef(chords: Vec<Vec<EncodedSymbol>>) -> Vec<Vec<EncodedSymbol>> {
    let mut has_lower_clef = false;
    let mut line_start = 0usize;
    let mut out = Vec::with_capacity(chords.len());

    for (i, chord) in chords.into_iter().enumerate() {
        if chord.iter().any(|s| s.rhythm == "newline") {
            has_lower_clef = false;
            line_start = i + 1;
        }
        let mut next = Vec::with_capacity(chord.len());
        for sym in chord {
            if has_lower_clef {
                next.push(sym);
            } else if i.saturating_sub(line_start) < 5
                && sym.rhythm.starts_with("clef")
                && is_lower_position(&sym.position)
            {
                has_lower_clef = true;
                next.push(sym);
            } else {
                next.push(sym.to_upper_position());
            }
        }
        out.push(next);
    }
    out
}

fn remove_duplicated_pitches(chord: Vec<EncodedSymbol>) -> Vec<EncodedSymbol> {
    if chord.len() <= 1 || !chord[0].is_note_or_rest() {
        return chord;
    }
    let mut by_key: HashMap<String, EncodedSymbol> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    for sym in chord {
        let key = format!("{} {}", sym.pitch, sym.position);
        if let Some(existing) = by_key.get_mut(&key) {
            if sym.get_duration().fraction > existing.get_duration().fraction {
                *existing = sym;
            }
        } else {
            by_key.insert(key.clone(), sym);
            order.push(key);
        }
    }
    order
        .into_iter()
        .filter_map(|k| by_key.remove(&k))
        .collect()
}

fn remove_redundant_signatures(chords: Vec<Vec<EncodedSymbol>>) -> Vec<Vec<EncodedSymbol>> {
    let mut clef_upper = String::new();
    let mut clef_lower = String::new();
    let mut key = String::new();
    let mut time = String::new();
    let mut saw_note_since_time = false;
    let mut out = Vec::with_capacity(chords.len());

    for chord in chords {
        let mut next = Vec::new();
        for sym in chord {
            if sym.is_note_or_rest() {
                saw_note_since_time = true;
            }
            if sym.rhythm.starts_with("clef") {
                if !is_lower_position(&sym.position) {
                    if sym.rhythm != clef_upper {
                        clef_upper = sym.rhythm.clone();
                        next.push(sym);
                    }
                } else if sym.rhythm != clef_lower {
                    clef_lower = sym.rhythm.clone();
                    next.push(sym);
                }
            } else if sym.rhythm.starts_with("keySignature") {
                if sym.rhythm != key {
                    key = sym.rhythm.clone();
                    next.push(sym);
                }
            } else if sym.rhythm.starts_with("timeSignature") {
                // Keep genuine mid-piece meter changes even when the denominator is unchanged
                // (e.g. 4/4 -> 3/4 both use token `timeSignature/4`!).
                if sym.rhythm != time || saw_note_since_time {
                    time = sym.rhythm.clone();
                    saw_note_since_time = false;
                    next.push(sym);
                }
            } else {
                next.push(sym);
            }
        }
        if !next.is_empty() {
            out.push(next);
        }
    }
    out
}

pub fn remove_duplicated_symbols(
    symbols: &[EncodedSymbol],
    cleanup_tuplets: bool,
) -> Vec<EncodedSymbol> {
    remove_duplicated_symbols_with_mode(symbols, cleanup_tuplets, false)
}

pub fn remove_duplicated_symbols_with_mode(
    symbols: &[EncodedSymbol],
    cleanup_tuplets: bool,
    force_two_staves: bool,
) -> Vec<EncodedSymbol> {
    let mut chords = group_into_chords_raw(symbols);
    if cleanup_tuplets {
        chords = fix_over_eager_tuplets(chords);
        if !force_two_staves {
            chords = only_keep_lower_staff_if_clef(chords);
        }
    }
    chords = chords.into_iter().map(remove_duplicated_pitches).collect();
    chords = remove_redundant_signatures(chords);
    flatten_chords(chords)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vocabulary_matches_homr_onnx_dimensions() {
        let v = Vocabulary::build();
        assert_eq!(v.rhythm.len(), 278);
        assert_eq!(v.pitch.len(), 72);
        assert_eq!(v.lift.len(), 7);
        assert_eq!(v.position.len(), 5);
        assert_eq!(v.articulation.len(), 89);
        assert_eq!(v.slur.len(), 5);
        assert_eq!(v.rhythm[0], "PAD");
        assert_eq!(v.rhythm[1], "BOS");
        assert_eq!(v.rhythm[2], "EOS");
        assert_eq!(v.rhythm[3], "chord");
        assert_eq!(v.pitch[2], "B9");
        assert_eq!(v.pitch[71], "C0");
    }
}
