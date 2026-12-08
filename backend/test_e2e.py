"""End-to-end verification of MusiScan multi-page OMR server, PDF splitting, PWA serving, and MusicXML/MIDI merging."""
from __future__ import annotations

import io
import subprocess
import sys
import time
from pathlib import Path
import pymupdf
import requests


def make_two_page_pdf(img_path: Path) -> bytes:
    """Create a 2-page PDF from a real sheet music scan to verify PDF splitting + multi-page merge."""
    doc = pymupdf.open()
    for _ in range(2):
        img_doc = pymupdf.open(str(img_path))
        pdf_bytes = img_doc.convert_to_pdf()
        img_pdf = pymupdf.open("pdf", pdf_bytes)
        doc.insert_pdf(img_pdf)
        img_pdf.close()
        img_doc.close()
    out = doc.tobytes()
    doc.close()
    return out


def main() -> None:
    backend_dir = Path(__file__).resolve().parent
    scan = backend_dir / "test_scans" / "bach_fuga.jpg"
    assert scan.exists(), f"Test scan not found: {scan}"

    port = 8765
    base = f"http://127.0.0.1:{port}"
    server = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "app.main:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--app-dir",
            str(backend_dir),
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )

    try:
        # Wait for server to come up
        for _ in range(40):
            try:
                r = requests.get(f"{base}/api/health", timeout=1)
                if r.status_code == 200:
                    break
            except Exception:
                time.sleep(0.25)
        else:
            raise RuntimeError("Server did not start in time")

        # 0. Verify PWA frontend & manifest are served
        idx = requests.get(f"{base}/", timeout=5)
        assert idx.status_code == 200 and "MusiScan" in idx.text
        mf = requests.get(f"{base}/manifest.webmanifest", timeout=5)
        assert mf.status_code == 200 and "MusiScan" in mf.text
        print("PWA frontend + manifest.webmanifest verified!")

        # 1. Check capabilities
        caps = requests.get(f"{base}/api/system/capabilities", timeout=5)
        assert caps.status_code == 200, caps.text
        caps_data = caps.json()
        print("Capabilities:", caps_data["recommended_engine"], "| GPU:", caps_data["has_gpu"])
        assert any(e["id"] == "standard" and e["available"] for e in caps_data["engines"])

        # 2. Create a multi-page project
        proj_res = requests.post(f"{base}/api/projects", json={"name": "Bach Fuga (2-Seiten-Demo)"}, timeout=5)
        assert proj_res.status_code == 200, proj_res.text
        proj = proj_res.json()
        pid = proj["id"]
        print("Created project:", pid, proj["name"])

        # 3. Upload a 2-page PDF (tests PDF splitting into 2 individual project pages)
        pdf_bytes = make_two_page_pdf(scan)
        up_res = requests.post(
            f"{base}/api/projects/{pid}/pages",
            files=[("files", ("bach_2seiten.pdf", io.BytesIO(pdf_bytes), "application/pdf"))],
            timeout=30,
        )
        assert up_res.status_code == 200, up_res.text
        proj = up_res.json()
        assert len(proj["pages"]) == 2, f"Expected 2 pages, got {len(proj['pages'])}"
        print("Uploaded 2-page PDF -> pages:", [p["filename"] for p in proj["pages"]])

        # 4. Run OMR across the full 2-page project using 'standard' (homr)
        rec_res = requests.post(
            f"{base}/api/projects/{pid}/recognize",
            json={"engine": "standard", "force": False},
            timeout=300,
        )
        assert rec_res.status_code == 200, rec_res.text
        proj = rec_res.json()
        for p in proj["pages"]:
            print(
                f"  Page '{p['filename']}': status={p['status']}, "
                f"measures={p['measure_count']}, notes={p['note_count']}, sec={p['duration_sec']}"
            )
            assert p["status"] == "done", f"Page failed: {p['error_message']}"

        assert proj["has_merged_musicxml"], "Merged MusicXML missing"
        assert proj["has_merged_midi"], "Merged MIDI missing"
        print(
            f"Merged project: {proj['total_measures']} total measures, {proj['total_notes']} total notes!"
        )
        assert proj["total_measures"] >= 40, "Expected merged measures from both pages"

        # 5. Verify downloads work
        xml_dl = requests.get(f"{base}/api/projects/{pid}/export/musicxml", timeout=10)
        assert xml_dl.status_code == 200 and b"<score-partwise" in xml_dl.content
        mid_dl = requests.get(f"{base}/api/projects/{pid}/export/midi", timeout=10)
        assert mid_dl.status_code == 200 and mid_dl.content.startswith(b"MThd")
        print(f"Downloads verified: MusicXML={len(xml_dl.content)} bytes, MIDI={len(mid_dl.content)} bytes")

        # 6. Verify page reorder works
        reversed_ids = [p["id"] for p in reversed(proj["pages"])]
        reord_res = requests.patch(f"{base}/api/projects/{pid}", json={"page_order": reversed_ids}, timeout=15)
        assert reord_res.status_code == 200
        assert [p["id"] for p in reord_res.json()["pages"]] == reversed_ids
        print("Page reorder verified!")

        print("\nALL E2E CHECKS PASSED!")
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except Exception:
            server.kill()


if __name__ == "__main__":
    main()
