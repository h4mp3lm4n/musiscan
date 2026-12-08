from __future__ import annotations

import shutil
import tempfile
from pathlib import Path

from app.engines.audiveris_engine import AudiverisEngine
from app.engines.base import OMREngine, ProgressCallback
from app.engines.homr_engine import HomrEngine
from app.postprocessing import postprocess_musicxml, score_musicxml_quality
from app.preprocessing import preprocess_sheet_image


class HybridEngine(OMREngine):
    """
    MusiScan Hybrid OMR Engine:
    1. Smart OpenCV preprocessing (deskew + shadow/lighting normalization)
    2. Primary recognition via homr (ONNX) with quality scoring
    3. Automatic fallback/comparison with Audiveris if quality score is below threshold
    4. Music-theory XML post-processing for clean OSMD/MuseScore/MIDI compatibility
    """

    id = "hybrid"
    name = "MusiScan Hybrid (Auto · Empfohlen)"
    short_label = "Hybrid (Auto)"
    description = (
        "Eigene MusiScan-Pipeline: automatische Foto-Entzerrung & Schattenkorrektur (OpenCV), "
        "Qualitätsprüfung mit automatischem Fallback (homr ↔ Audiveris) und Musiktheorie-Bereinigung."
    )
    supports_handwriting = False
    recommended_for = "Alle gedruckten Noten, PDFs & Smartphone-Fotos (beste Gesamtqualität)"

    def __init__(self, homr: HomrEngine, audiveris: AudiverisEngine) -> None:
        self._homr = homr
        self._audiveris = audiveris

    def is_available(self) -> tuple[bool, str]:
        h_ok, _ = self._homr.is_available()
        a_ok, _ = self._audiveris.is_available()
        if h_ok and a_ok:
            return True, "Bereit (OpenCV + homr + Audiveris Fallback aktiv)"
        if h_ok:
            return True, "Bereit (OpenCV + homr aktiv)"
        if a_ok:
            return True, "Bereit (OpenCV + Audiveris aktiv)"
        return False, "Keine Basis-OMR-Engine installiert."

    def recognize(
        self,
        image_path: Path,
        output_musicxml_path: Path,
        progress_cb: ProgressCallback | None = None,
    ) -> Path:
        h_ok, _ = self._homr.is_available()
        a_ok, _ = self._audiveris.is_available()
        if not h_ok and not a_ok:
            raise RuntimeError("Weder homr noch Audiveris verfügbar.")

        with tempfile.TemporaryDirectory(prefix="musiscan_hybrid_") as tmp:
            work_dir = Path(tmp)
            cleaned_img = work_dir / "preprocessed.png"

            if progress_cb:
                progress_cb(10, "Foto wird ausgerichtet & Schatten werden bereinigt…")
            pre = preprocess_sheet_image(image_path, cleaned_img)
            details = []
            if pre.get("shadow_normalized"):
                details.append("Belichtung geglättet")
            if abs(float(pre.get("skew_corrected_deg", 0))) >= 0.35:
                details.append(f"Schieflage ({pre['skew_corrected_deg']}°) korrigiert")
            if progress_cb and details:
                progress_cb(20, f"Vorverarbeitung fertig: {', '.join(details)}")

            candidates: list[tuple[float, Path]] = []

            if h_ok:
                if progress_cb:
                    progress_cb(30, "Notenlinien, Takte & Tonhöhen werden erkannt (homr)…")
                homr_xml = work_dir / "homr.musicxml"
                try:
                    self._homr.recognize(cleaned_img, homr_xml)
                    if progress_cb:
                        progress_cb(65, "Ergebnis wird musiktheoretisch geprüft & bereinigt…")
                    postprocess_musicxml(homr_xml)
                    q = score_musicxml_quality(homr_xml)
                    candidates.append((float(q["score"]), homr_xml))
                except Exception:
                    pass

            best_score = candidates[0][0] if candidates else 0.0

            if a_ok and (not candidates or best_score < 72.0):
                if progress_cb:
                    progress_cb(72, "Zweitprüfung mit Audiveris für höhere Genauigkeit läuft…")
                aud_xml = work_dir / "audiveris.musicxml"
                try:
                    self._audiveris.recognize(cleaned_img, aud_xml)
                    postprocess_musicxml(aud_xml)
                    q = score_musicxml_quality(aud_xml)
                    candidates.append((float(q["score"]), aud_xml))
                except Exception:
                    pass

            if not candidates:
                raise RuntimeError("Hybrid-Engine konnte keine Noten auf der Seite erkennen.")

            candidates.sort(key=lambda item: item[0], reverse=True)
            winner_path = candidates[0][1]

            if progress_cb:
                progress_cb(88, f"Bestes Ergebnis gewählt (Qualität {candidates[0][0]}/100)…")
            output_musicxml_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(winner_path, output_musicxml_path)
            return output_musicxml_path
