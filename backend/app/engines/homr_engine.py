from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from PIL import Image, ImageOps

from app.engines.base import OMREngine, ProgressCallback


class HomrEngine(OMREngine):
    id = "standard"
    name = "Standard / Schnell (homr ONNX)"
    short_label = "Standard (homr)"
    description = (
        "Schnelle Deep-Learning-Engine auf ONNX-Basis (U-Net + Transformer). "
        "Ideal für gedruckte Noten, PDF-Scans und Kamera-Fotos – läuft zuverlässig auch ohne GPU."
    )
    supports_handwriting = False
    recommended_for = "Gedruckte Noten, PDFs & Smartphone-Fotos"

    def _find_homr_executable(self) -> list[str] | None:
        # Prefer the homr CLI installed in the same virtual environment as this Python interpreter
        venv_scripts = Path(sys.executable).parent
        for candidate in ("homr.exe", "homr"):
            exe = venv_scripts / candidate
            if exe.exists():
                return [str(exe)]
        which = shutil.which("homr")
        if which:
            return [which]
        try:
            import homr  # noqa: F401
            return [sys.executable, "-m", "homr.main"]
        except ImportError:
            return None

    def is_available(self) -> tuple[bool, str]:
        cmd = self._find_homr_executable()
        if cmd:
            return True, "Bereit (ONNX Runtime aktiv)"
        return False, "homr nicht installiert (bitte 'uv sync' im Backend ausführen)"

    def _prepare_image(self, src_path: Path, work_dir: Path) -> Path:
        """Normalize EXIF orientation, color mode, and extreme camera sizes."""
        out_path = work_dir / "input.png"
        with Image.open(src_path) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode not in ("RGB", "L"):
                # Composite transparency onto white background
                bg = Image.new("RGB", img.size, (255, 255, 255))
                if img.mode == "RGBA":
                    bg.paste(img, mask=img.split()[3])
                else:
                    bg.paste(img.convert("RGB"))
                img = bg
            elif img.mode == "L":
                img = img.convert("RGB")

            # Cap gigantic phone photos to keep CPU inference crisp and fast
            max_dim = 2600
            if max(img.size) > max_dim:
                img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)

            img.save(out_path, format="PNG")
        return out_path

    def recognize(
        self,
        image_path: Path,
        output_musicxml_path: Path,
        progress_cb: ProgressCallback | None = None,
    ) -> Path:
        cmd = self._find_homr_executable()
        if not cmd:
            raise RuntimeError("homr Engine ist nicht verfügbar.")

        with tempfile.TemporaryDirectory(prefix="musiscan_homr_") as tmp:
            work_dir = Path(tmp)
            if progress_cb:
                progress_cb(15, "Bild wird für die Erkennung optimiert…")
            prepared_img = self._prepare_image(image_path, work_dir)

            if progress_cb:
                progress_cb(30, "Notenlinien, Schlüssel & Notenköpfe werden erkannt (homr)…")
            full_cmd = [*cmd, str(prepared_img)]
            proc = subprocess.run(
                full_cmd,
                cwd=str(work_dir),
                capture_output=True,
                text=True,
                timeout=300,
            )

            if proc.returncode != 0:
                err_tail = (proc.stderr or proc.stdout or "").strip()[-1200:]
                raise RuntimeError(f"homr Erkennung fehlgeschlagen (Exit {proc.returncode}): {err_tail}")

            candidates = list(work_dir.glob("*.musicxml")) + list(work_dir.glob("*.xml"))
            if not candidates:
                out_tail = (proc.stdout or proc.stderr or "").strip()[-800:]
                raise RuntimeError(f"homr hat keine MusicXML-Datei erzeugt. Log: {out_tail}")

            if progress_cb:
                progress_cb(85, "Notensatz (MusicXML) wird zusammengestellt…")
            generated = candidates[0]
            output_musicxml_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(generated, output_musicxml_path)
            return output_musicxml_path
