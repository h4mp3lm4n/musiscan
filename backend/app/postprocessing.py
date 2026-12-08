from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path
from music21 import converter, stream


def score_musicxml_quality(musicxml_path: Path) -> dict[str, float | int]:
    """
    Evaluate an OMR-generated MusicXML file and return a 0-100 quality score
    based on measure completeness, note density, and rhythmic integrity.
    """
    if not musicxml_path.exists():
        return {"score": 0.0, "measures": 0, "notes": 0, "valid_measure_ratio": 0.0}

    try:
        s = converter.parse(str(musicxml_path))
    except Exception:
        return {"score": 5.0, "measures": 0, "notes": 0, "valid_measure_ratio": 0.0}

    parts = list(s.parts) if hasattr(s, "parts") and len(s.parts) > 0 else [s]
    total_measures = 0
    rhythm_ok_measures = 0
    total_notes = sum(1 for _ in s.recurse().notes)

    for p in parts:
        active_ts_dur = 4.0
        for m in p.getElementsByClass(stream.Measure):
            total_measures += 1
            ts_list = list(m.getElementsByClass("TimeSignature"))
            if ts_list:
                try:
                    active_ts_dur = float(ts_list[0].barDuration.quarterLength)
                except Exception:
                    pass
            m_dur = float(m.highestTime)
            # Allow pickup (first) or final measure to be shorter, otherwise check within 15%
            if m_dur > 0 and (abs(m_dur - active_ts_dur) <= max(0.5, active_ts_dur * 0.15)):
                rhythm_ok_measures += 1

    if total_measures == 0 or total_notes == 0:
        return {"score": 10.0, "measures": total_measures, "notes": total_notes, "valid_measure_ratio": 0.0}

    valid_ratio = rhythm_ok_measures / max(1, total_measures)
    notes_per_measure = total_notes / max(1, total_measures)

    # Weighted heuristic score (0..100)
    rhythm_points = valid_ratio * 60.0
    density_points = min(25.0, notes_per_measure * 4.5)
    structure_points = 15.0 if len(parts) >= 2 else (10.0 if total_measures >= 4 else 5.0)
    score = round(min(100.0, rhythm_points + density_points + structure_points), 1)

    return {
        "score": score,
        "measures": total_measures,
        "notes": total_notes,
        "valid_measure_ratio": round(valid_ratio, 3),
    }


def postprocess_musicxml(musicxml_path: Path) -> dict[str, int]:
    """
    Clean up common OMR XML artifacts that break downstream playback or notation editors:
    - Removes unmatched/malformed <repeat> elements that cause MIDI expander crashes
    - Removes empty orphan <note/> elements without pitch or rest
    """
    tree = ET.parse(str(musicxml_path))
    root = tree.getroot()
    removed_repeats = 0
    removed_bad_notes = 0

    # Check repeat balance per part; if unbalanced, strip malformed repeats
    for part in root.findall("part"):
        repeats: list[tuple[ET.Element, ET.Element, str]] = []
        for measure in part.findall("measure"):
            for barline in measure.findall("barline"):
                rep = barline.find("repeat")
                if rep is not None:
                    repeats.append((barline, rep, rep.get("direction", "")))

        forwards = sum(1 for _, _, d in repeats if d == "forward")
        backwards = sum(1 for _, _, d in repeats if d == "backward")
        # In single-page OMR, unmatched repeats often crash MIDI expansion
        if forwards != backwards and backwards > 1:
            for barline, rep, _ in repeats:
                barline.remove(rep)
                removed_repeats += 1

        # Remove broken <note> elements that have neither <pitch> nor <rest> nor <unpitched>
        for measure in part.findall("measure"):
            for note_el in list(measure.findall("note")):
                if (
                    note_el.find("pitch") is None
                    and note_el.find("rest") is None
                    and note_el.find("unpitched") is None
                ):
                    measure.remove(note_el)
                    removed_bad_notes += 1

    if removed_repeats > 0 or removed_bad_notes > 0:
        tree.write(str(musicxml_path), encoding="utf-8", xml_declaration=True)

    return {
        "removed_repeats": removed_repeats,
        "removed_bad_notes": removed_bad_notes,
    }
