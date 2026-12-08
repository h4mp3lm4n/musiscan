from __future__ import annotations

from pathlib import Path
import pymupdf


def pdf_bytes_to_pngs(pdf_bytes: bytes, output_dir: Path, base_name: str, dpi: int = 250) -> list[tuple[str, Path, int, int]]:
    """
    Render each page of a PDF into a crisp PNG image for OMR.
    Returns list of (display_filename, saved_path, width, height).
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    results: list[tuple[str, Path, int, int]] = []
    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    try:
        zoom = dpi / 72.0
        matrix = pymupdf.Matrix(zoom, zoom)
        for i, page in enumerate(doc):
            pix = page.get_pixmap(matrix=matrix, alpha=False)
            stem = Path(base_name).stem
            display_name = f"{stem}_Seite_{i + 1}.png"
            out_path = output_dir / f"pdf_page_{i + 1}_{id(pix)}.png"
            pix.save(str(out_path))
            results.append((display_name, out_path, pix.width, pix.height))
    finally:
        doc.close()
    return results
