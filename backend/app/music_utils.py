from __future__ import annotations

import copy
import xml.etree.ElementTree as ET
from pathlib import Path
from music21 import converter, stream


def analyze_musicxml(musicxml_path: Path) -> dict[str, int]:
    """Parse a MusicXML file and return basic statistics (parts, measures, notes)."""
    try:
        score = converter.parse(str(musicxml_path))
        parts = list(score.parts) if hasattr(score, "parts") and len(score.parts) > 0 else [score]
        measure_count = max(
            (len(list(p.getElementsByClass(stream.Measure))) for p in parts),
            default=0,
        )
        note_count = sum(1 for _ in score.recurse().notes)
        return {
            "part_count": len(parts),
            "measure_count": measure_count,
            "note_count": note_count,
        }
    except Exception:
        # Lightweight XML fallback so stats never crash
        tree = ET.parse(str(musicxml_path))
        root = tree.getroot()
        parts = root.findall(".//part")
        measures = max((len(p.findall("measure")) for p in parts), default=0)
        notes = len([n for n in root.findall(".//note") if n.find("rest") is None])
        return {
            "part_count": len(parts),
            "measure_count": measures,
            "note_count": notes,
        }


def musicxml_to_midi(musicxml_path: Path, output_midi_path: Path) -> Path:
    """Convert a MusicXML file to a standard MIDI (.mid) file, gracefully handling malformed repeats."""
    from music21 import bar, repeat

    score = converter.parse(str(musicxml_path))
    output_midi_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        score.write("midi", fp=str(output_midi_path))
    except repeat.ExpanderException:
        # Strip malformed repeat brackets/barlines that OMR engines sometimes emit
        for el in list(score.recurse().getElementsByClass((repeat.RepeatMark, bar.Repeat))):
            if el.activeSite is not None:
                el.activeSite.remove(el)
        score.write("midi", fp=str(output_midi_path))
    return output_midi_path


def _set_xml_title(root: ET.Element, title: str) -> None:
    work = root.find("work")
    if work is None:
        work = ET.Element("work")
        root.insert(0, work)
    work_title = work.find("work-title")
    if work_title is None:
        work_title = ET.SubElement(work, "work-title")
    work_title.text = title


def merge_musicxml_pages(
    page_musicxml_paths: list[Path],
    output_musicxml_path: Path,
    output_midi_path: Path,
    project_title: str = "MusiScan Projekt",
) -> dict[str, int]:
    """
    Losslessly merge multiple single-page MusicXML files sequentially at the XML level,
    preserving all polyphonic voices, beams, slurs, and staves, then export unified MIDI.
    """
    valid_paths = [p for p in page_musicxml_paths if p.exists()]
    if not valid_paths:
        raise ValueError("Keine erkannten Seiten zum Zusammenführen vorhanden.")

    base_tree = ET.parse(str(valid_paths[0]))
    base_root = base_tree.getroot()
    _set_xml_title(base_root, project_title)

    base_parts = base_root.findall("part")
    if not base_parts:
        raise ValueError("Die erste MusicXML-Seite enthält keine Stimmen (<part>).")

    # Track current measure count per part
    measure_counters = [len(p.findall("measure")) for p in base_parts]

    for extra_path in valid_paths[1:]:
        try:
            extra_root = ET.parse(str(extra_path)).getroot()
        except Exception:
            continue

        extra_parts = extra_root.findall("part")
        if not extra_parts:
            continue

        for idx, base_part in enumerate(base_parts):
            if idx >= len(extra_parts):
                continue
            extra_measures = extra_parts[idx].findall("measure")
            for m_idx, m_elem in enumerate(extra_measures):
                m_copy = copy.deepcopy(m_elem)
                measure_counters[idx] += 1
                m_copy.set("number", str(measure_counters[idx]))

                # Mark page break on first measure of each appended page
                if m_idx == 0:
                    existing_print = m_copy.find("print")
                    if existing_print is not None:
                        existing_print.set("new-page", "yes")
                    else:
                        print_el = ET.Element("print", {"new-page": "yes"})
                        m_copy.insert(0, print_el)

                base_part.append(m_copy)

    output_musicxml_path.parent.mkdir(parents=True, exist_ok=True)
    base_tree.write(
        str(output_musicxml_path),
        encoding="utf-8",
        xml_declaration=True,
    )

    musicxml_to_midi(output_musicxml_path, output_midi_path)
    return analyze_musicxml(output_musicxml_path)
