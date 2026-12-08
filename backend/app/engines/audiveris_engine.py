from __future__ import annotations

import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path
from PIL import Image, ImageOps

from app.engines.base import OMREngine, ProgressCallback


class AudiverisEngine(OMREngine):
    id = "audiveris"
    name = "Präzision / Druck (Audiveris)"
    short_label = "Präzision (Audiveris)"
    description = (
        "Hochpräzise Open-Source-OMR-Engine (Audiveris). Deutlich höhere Tonhöhen-, Takt- und "
        "Vorzeichen-Genauigkeit bei gedruckten Noten, Scans und PDFs (auch mehrstimmig)."
    )
    supports_handwriting = False
    recommended_for = "Gedruckte Noten, PDFs & mehrstimmige Partituren (höchste Genauigkeit)"

    def _find_executable(self) -> Path | None:
        which = shutil.which("Audiveris") or shutil.which("audiveris")
        if which:
            return Path(which)
        candidates = [
            Path(r"C:\Program Files\Audiveris\Audiveris.exe"),
            Path(r"C:\Program Files\Audiveris\bin\Audiveris.bat"),
            Path(r"C:\Program Files (x86)\Audiveris\Audiveris.exe"),
            Path.home() / "AppData" / "Local" / "Programs" / "Audiveris" / "Audiveris.exe",
        ]
        for c in candidates:
            if c.exists():
                return c
        return None

    def is_available(self) -> tuple[bool, str]:
        exe = self._find_executable()
        if exe:
            return True, f"Bereit ({exe.name})"
        return (
            False,
            "Audiveris nicht installiert (installierbar per 'winget install audiveris.org.Audiveris')",
        )

    def _prepare_image(self, src_path: Path, work_dir: Path) -> Path:
        out_path = work_dir / "score.png"
        with Image.open(src_path) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode not in ("RGB", "L"):
                bg = Image.new("RGB", img.size, (255, 255, 255))
                if img.mode == "RGBA":
                    bg.paste(img, mask=img.split()[3])
                else:
                    bg.paste(img.convert("RGB"))
                img = bg
            img.save(out_path, format="PNG")
        return out_path

    def _extract_mxl_to_musicxml(self, mxl_path: Path, output_musicxml_path: Path) -> Path:
        with zipfile.ZipFile(mxl_path, "r") as zf:
            xml_names = [
                n for n in zf.namelist()
                if n.lower().endswith((".xml", ".musicxml")) and not n.startswith("META-INF/")
            ]
            if not xml_names:
                raise RuntimeError("Audiveris .mxl Archiv enthält keine MusicXML-Datei.")
            data = zf.read(xml_names[0])
            output_musicxml_path.parent.mkdir(parents=True, exist_ok=True)
            output_musicxml_path.write_bytes(data)
            return output_musicxml_path

    def recognize(
        self,
        image_path: Path,
        output_musicxml_path: Path,
        progress_cb: ProgressCallback | None = None,
    ) -> Path:
        exe = self._find_executable()
        if not exe:
            raise RuntimeError("Audiveris ist nicht installiert.")

        with tempfile.TemporaryDirectory(prefix="musiscan_audiveris_") as tmp:
            work_dir = Path(tmp)
            if progress_cb:
                progress_cb(15, "Vorlage wird für Audiveris vorbereitet…")
            in_img = self._prepare_image(image_path, work_dir)
            out_dir = work_dir / "out"
            out_dir.mkdir(parents=True, exist_ok=True)

            if progress_cb:
                progress_cb(30, "Partitur-Layout, Stimmen & Symbole werden erkannt (Audiveris)…")
            cmd = [
                str(exe),
                "-batch",
                "-export",
                "-output",
                str(out_dir),
                str(in_img),
            ]
            proc = subprocess.run(
                cmd,
                cwd=str(work_dir),
                capture_output=True,
                text=True,
                timeout=300,
            )

            mxl_files = list(out_dir.rglob("*.mxl"))
            xml_files = list(out_dir.rglob("*.musicxml")) + list(out_dir.rglob("*.xml"))

            if progress_cb:
                progress_cb(85, "MusicXML wird exportiert…")
            if mxl_files:
                return self._extract_mxl_to_musicxml(mxl_files[0], output_musicxml_path)
            if xml_files:
                output_musicxml_path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(xml_files[0], output_musicxml_path)
                return output_musicxml_path

            err_tail = (proc.stderr or proc.stdout or "").strip()[-1200:]
            raise RuntimeError(
                f"Audiveris hat keine MusicXML-Datei erzeugt (Exit {proc.returncode}): {err_tail}"
            )
