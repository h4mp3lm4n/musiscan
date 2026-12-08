"""Real-world benchmark of MusiScan Hybrid Engine on skewed/shadowed scans and handwritten scores."""
from __future__ import annotations

import sys
import time
from difflib import SequenceMatcher
from pathlib import Path

import cv2
import numpy as np
import pymupdf
from music21 import converter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from app.engines import registry  # noqa: E402
from app.postprocessing import score_musicxml_quality  # noqa: E402
from app.preprocessing import preprocess_sheet_image  # noqa: E402


def render_pdf_page1(pdf_path: Path, out_png: Path, dpi: int = 300) -> Path:
    doc = pymupdf.open(str(pdf_path))
    doc[0].get_pixmap(matrix=pymupdf.Matrix(dpi / 72, dpi / 72), alpha=False).save(str(out_png))
    doc.close()
    return out_png


def make_skewed_photo(src_png: Path, out_jpg: Path, angle_deg: float, dark_factor: float = 0.60) -> Path:
    src = cv2.imread(str(src_png))
    h, w = src.shape[:2]
    mat = cv2.getRotationMatrix2D((w / 2, h / 2), angle_deg, 0.95)
    tilted = cv2.warpAffine(src, mat, (w, h), borderValue=(215, 210, 200))
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    grad = dark_factor + (1.0 - dark_factor) * ((xx / w) * 0.55 + (yy / h) * 0.45)
    photo = np.clip(tilted.astype(np.float32) * grad[..., None], 0, 255).astype(np.uint8)
    cv2.imwrite(str(out_jpg), photo, [cv2.IMWRITE_JPEG_QUALITY, 82])
    return out_jpg


def get_midi_pitches(path: Path, limit: int = 80) -> list[int]:
    s = converter.parse(str(path))
    nums: list[int] = []
    for el in s.flatten().notes:
        if hasattr(el, "pitch"):
            nums.append(el.pitch.midi)
        else:
            for p in el.pitches:
                nums.append(p.midi)
    return nums[:limit]


def get_note_names(path: Path, limit: int = 16) -> list[str]:
    s = converter.parse(str(path))
    names: list[str] = []
    for el in s.flatten().notes:
        if hasattr(el, "pitch"):
            names.append(el.pitch.nameWithOctave)
        else:
            for p in el.pitches:
                names.append(p.nameWithOctave)
    return names[:limit]


def run_case(label: str, img_path: Path, orig_midi: Path | None, out_xml: Path) -> None:
    print(f"\n================ {label} ================", flush=True)
    tmp_clean = out_xml.with_suffix(".clean.png")
    pre = preprocess_sheet_image(img_path, tmp_clean)
    print(f"Preprocessing: {pre}", flush=True)

    t0 = time.perf_counter()
    try:
        registry.get("hybrid").recognize(img_path, out_xml)
        dt = round(time.perf_counter() - t0, 1)
        q = score_musicxml_quality(out_xml)
        names = get_note_names(out_xml, 15)
        print(f"Hybrid finished in {dt}s | QualityScore={q['score']}/100 | Measures={q['measures']} | Notes={q['notes']}", flush=True)
        print(f"Recognized first 15 notes: {names}", flush=True)
        if orig_midi and orig_midi.exists():
            orig = get_midi_pitches(orig_midi, 80)
            got = get_midi_pitches(out_xml, 80)
            sim = round(SequenceMatcher(None, orig, got).ratio() * 100, 1)
            print(f"Original MIDI first 15:    {get_note_names(orig_midi, 15)}", flush=True)
            print(f">>> EXACT MIDI PITCH MATCH (first 80 notes): {sim}% <<<", flush=True)
    except Exception as exc:
        dt = round(time.perf_counter() - t0, 1)
        print(f"Hybrid FAILED in {dt}s: {exc}", flush=True)


def main() -> None:
    bench = Path(__file__).resolve().parent / "test_scans" / "bench"

    # 1. Bach BWV 846 skewed (+4.8 deg) + shadow
    bach_p1 = render_pdf_page1(bench / "bach_bwv846.pdf", bench / "bach_bwv846_p1.png")
    bach_skew = make_skewed_photo(bach_p1, bench / "bach_bwv846_skewed.jpg", angle_deg=4.8, dark_factor=0.58)
    run_case("1) Bach BWV 846 (schief +4.8° + Schatten)", bach_skew, bench / "bach_bwv846_orig.mid", bench / "bach_bwv846_out.musicxml")

    # 2. Mozart K.545 skewed (-4.5 deg) + shadow
    moz_p1 = render_pdf_page1(bench / "mozart_k545.pdf", bench / "mozart_k545_p1.png")
    moz_skew = make_skewed_photo(moz_p1, bench / "mozart_k545_skewed.jpg", angle_deg=-4.5, dark_factor=0.62)
    run_case("2) Mozart K.545 (schief -4.5° + Schatten)", moz_skew, bench / "mozart_k545_orig.mid", bench / "mozart_k545_out.musicxml")

    # 3. Mozart K.525 real handwritten autograph (Wikimedia)
    hw = bench / "mozart_k525_handwritten.png"
    if hw.exists():
        run_case("3) Mozart K.525 (echte Handschrift / Autograph)", hw, None, bench / "mozart_k525_hw_out.musicxml")


if __name__ == "__main__":
    main()
