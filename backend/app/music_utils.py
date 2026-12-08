from __future__ import annotations

import copy
from pathlib import Path
from music21 import converter, metadata, note, stream


def analyze_musicxml(musicxml_path: Path) -> dict[str, int]:
    """Parse a MusicXML file and return basic statistics (parts, measures, notes)."""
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


def musicxml_to_midi(musicxml_path: Path, output_midi_path: Path) -> Path:
    """Convert a MusicXML file to a standard MIDI (.mid) file."""
    score = converter.parse(str(musicxml_path))
    output_midi_path.parent.mkdir(parents=True, exist_ok=True)
    score.write("midi", fp=str(output_midi_path))
    return output_midi_path


def merge_musicxml_pages(
    page_musicxml_paths: list[Path],
    output_musicxml_path: Path,
    output_midi_path: Path,
    project_title: str = "MusiScan Projekt",
) -> dict[str, int]:
    """
    Merge multiple single-page MusicXML files sequentially into a single unified
    multi-page MusicXML score and matching MIDI file.
    """
    valid_paths = [p for p in page_musicxml_paths if p.exists()]
    if not valid_paths:
        raise ValueError("Keine erkannten Seiten zum Zusammenführen vorhanden.")

    # Single-page fast path: preserve exact original structure and just set title + MIDI
    if len(valid_paths) == 1:
        score = converter.parse(str(valid_paths[0]))
        score.metadata = metadata.Metadata(title=project_title)
        output_musicxml_path.parent.mkdir(parents=True, exist_ok=True)
        score.write("musicxml", fp=str(output_musicxml_path))
        score.write("midi", fp=str(output_midi_path))
        return analyze_musicxml(output_musicxml_path)

    parsed_scores: list[stream.Score] = []
    for p in valid_paths:
        try:
            s = converter.parse(str(p))
            parsed_scores.append(s)
        except Exception:
            continue

    if not parsed_scores:
        raise ValueError("Keine der MusicXML-Seiten konnte geparst werden.")

    max_parts = max(
        (len(s.parts) if hasattr(s, "parts") and len(s.parts) > 0 else 1 for s in parsed_scores),
        default=1,
    )

    merged = stream.Score()
    merged.metadata = metadata.Metadata(title=project_title)

    merged_parts: list[stream.Part] = []
    for idx in range(max_parts):
        part = stream.Part(id=f"P{idx + 1}")
        # Copy partName from first score that has this part
        for s in parsed_scores:
            if hasattr(s, "parts") and idx < len(s.parts):
                if s.parts[idx].partName:
                    part.partName = s.parts[idx].partName
                break
        if not part.partName:
            part.partName = f"Stimme {idx + 1}"
        merged_parts.append(part)

    measure_offset = 0
    for s in parsed_scores:
        src_parts = list(s.parts) if hasattr(s, "parts") and len(s.parts) > 0 else [s]
        page_max_measures = max(
            (len(list(sp.getElementsByClass(stream.Measure))) for sp in src_parts),
            default=0,
        )

        for idx in range(max_parts):
            target_part = merged_parts[idx]
            if idx < len(src_parts):
                measures = list(src_parts[idx].getElementsByClass(stream.Measure))
                for m_idx, m in enumerate(measures):
                    m_copy = copy.deepcopy(m)
                    m_copy.number = measure_offset + m_idx + 1
                    target_part.append(m_copy)
                # Pad remaining measures on this page if this part had fewer measures
                for m_idx in range(len(measures), page_max_measures):
                    pad = stream.Measure(number=measure_offset + m_idx + 1)
                    pad.append(note.Rest(quarterLength=4.0))
                    target_part.append(pad)
            else:
                for m_idx in range(page_max_measures):
                    pad = stream.Measure(number=measure_offset + m_idx + 1)
                    pad.append(note.Rest(quarterLength=4.0))
                    target_part.append(pad)

        measure_offset += page_max_measures

    for part in merged_parts:
        merged.insert(0, part)

    output_musicxml_path.parent.mkdir(parents=True, exist_ok=True)
    merged.write("musicxml", fp=str(output_musicxml_path))
    merged.write("midi", fp=str(output_midi_path))
    return analyze_musicxml(output_musicxml_path)
