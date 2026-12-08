from __future__ import annotations

from pathlib import Path
from app.engines.base import OMREngine, ProgressCallback


class SmtEngine(OMREngine):
    """
    Pro / Handwriting OMR engine backed by Sheet Music Transformer (SMT / SMT++).
    Requires optional dependencies: `uv sync --extra pro` (PyTorch + HuggingFace Transformers).
    """

    id = "pro"
    name = "Tiefenanalyse / Handschrift (SMT++)"
    short_label = "Handschrift / Pro (SMT)"
    description = (
        "End-to-End Vision-Transformer (Sheet Music Transformer / PRAIG). "
        "Speziell geeignet für handgeschriebene Noten, Manuskripte und komplexe Klavier-Partituren."
    )
    supports_handwriting = True
    recommended_for = "Handgeschriebene Noten & komplexe Klavier-Partituren"

    def __init__(self, model_id: str = "PRAIG/smt-fp-grandstaff") -> None:
        self.model_id = model_id
        self._model = None

    def is_available(self) -> tuple[bool, str]:
        try:
            import torch  # noqa: F401
            import transformers  # noqa: F401
        except ImportError:
            return (
                False,
                "Optionales Pro-Modul nicht installiert (aktivierbar per 'uv sync --extra pro')",
            )

        import torch
        if torch.cuda.is_available():
            return True, f"Bereit auf GPU ({torch.cuda.get_device_name(0)})"
        return True, "Bereit auf CPU (Hinweis: ohne GPU deutlich langsamer als Standard)"

    def recognize(
        self,
        image_path: Path,
        output_musicxml_path: Path,
        progress_cb: ProgressCallback | None = None,
    ) -> Path:
        available, msg = self.is_available()
        if not available:
            raise RuntimeError(msg)
        if progress_cb:
            progress_cb(25, "Handschrift-Modell (SMT++) analysiert die Seite…")

        import cv2
        import numpy as np
        import torch
        from PIL import Image, ImageOps
        from music21 import converter
        from transformers import AutoModelForCausalLM

        device = "cuda" if torch.cuda.is_available() else "cpu"

        if self._model is None:
            self._model = AutoModelForCausalLM.from_pretrained(
                self.model_id,
                trust_remote_code=True,
            ).to(device)
            self._model.eval()

        with Image.open(image_path) as img:
            img = ImageOps.exif_transpose(img).convert("RGB")
            img_np = np.array(img)

        # SMT expects BGR/RGB numpy array depending on checkpoint; predict returns **kern string
        with torch.no_grad():
            predictions, _ = self._model.predict(
                img_np,
                convert_to_str=True,
            )

        kern_text = predictions if isinstance(predictions, str) else "\n".join(predictions)
        if not kern_text.strip():
            raise RuntimeError("SMT-Modell hat keine Notensymbole erkannt.")

        # Convert **kern output into standard MusicXML using music21
        score = converter.parseData(kern_text, format="humdrum")
        output_musicxml_path.parent.mkdir(parents=True, exist_ok=True)
        score.write("musicxml", fp=str(output_musicxml_path))
        return output_musicxml_path
