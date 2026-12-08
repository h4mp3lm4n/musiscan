from __future__ import annotations

import tempfile
import time
import zipfile
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from music21 import converter

from app.engines import registry
from app.models import (
    CreateProjectRequest,
    EngineMode,
    LibraryTaxonomy,
    PageInfo,
    ProjectInfo,
    RecognizeRequest,
    SystemCapabilities,
    UpdateProjectRequest,
)
from app.music_utils import analyze_musicxml, merge_musicxml_pages, musicxml_to_midi
from app.pdf_utils import pdf_bytes_to_pngs
from app.storage import _normalize_tags, storage

app = FastAPI(
    title="MusiScan OMR API",
    description="Modulare Optical Music Recognition API mit Mehrseiten-Projekten, MusicXML & MIDI Export.",
    version="0.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _rebuild_merged_exports(project: ProjectInfo) -> ProjectInfo:
    """Re-merge all completed pages in project order into unified MusicXML & MIDI."""
    project.pages.sort(key=lambda p: p.order)
    done_xmls = [
        storage.page_musicxml_path(project.id, p.id)
        for p in project.pages
        if p.status == "done" and storage.page_musicxml_path(project.id, p.id).exists()
    ]
    merged_xml = storage.merged_musicxml_path(project.id)
    merged_mid = storage.merged_midi_path(project.id)

    if not done_xmls:
        merged_xml.unlink(missing_ok=True)
        merged_mid.unlink(missing_ok=True)
        project.has_merged_musicxml = False
        project.has_merged_midi = False
        project.total_measures = 0
        project.total_notes = 0
        return storage.save_project(project)

    stats = merge_musicxml_pages(
        page_musicxml_paths=done_xmls,
        output_musicxml_path=merged_xml,
        output_midi_path=merged_mid,
        project_title=project.name,
    )
    project.has_merged_musicxml = merged_xml.exists()
    project.has_merged_midi = merged_mid.exists()
    project.total_measures = stats["measure_count"]
    project.total_notes = stats["note_count"]
    return storage.save_project(project)


def _recognize_single_page(project: ProjectInfo, page: PageInfo, engine_mode: EngineMode) -> PageInfo:
    engine = registry.get(engine_mode)
    available, status_msg = engine.is_available()
    if not available:
        raise HTTPException(status_code=400, detail=f"Engine '{engine_mode}' nicht verfügbar: {status_msg}")

    img_path = storage.page_image_path(project.id, page.id)
    if not img_path.exists():
        raise HTTPException(status_code=404, detail="Bilddatei der Seite nicht gefunden.")

    page.status = "processing"
    page.error_message = None
    storage.save_project(project)

    xml_path = storage.page_musicxml_path(project.id, page.id)
    midi_path = storage.page_midi_path(project.id, page.id)

    t0 = time.perf_counter()
    try:
        engine.recognize(img_path, xml_path)
        musicxml_to_midi(xml_path, midi_path)
        stats = analyze_musicxml(xml_path)
        page.status = "done"
        page.engine_used = engine_mode
        page.duration_sec = round(time.perf_counter() - t0, 2)
        page.measure_count = stats["measure_count"]
        page.note_count = stats["note_count"]
        page.has_musicxml = xml_path.exists()
        page.has_midi = midi_path.exists()
        page.error_message = None
    except Exception as exc:
        page.status = "error"
        page.engine_used = engine_mode
        page.duration_sec = round(time.perf_counter() - t0, 2)
        page.error_message = str(exc)
    finally:
        storage.save_project(project)

    return page


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/system/capabilities", response_model=SystemCapabilities)
def get_capabilities() -> SystemCapabilities:
    return registry.get_capabilities()


@app.get("/api/library/taxonomy", response_model=LibraryTaxonomy)
def get_taxonomy() -> LibraryTaxonomy:
    return storage.get_taxonomy()


@app.get("/api/projects", response_model=list[ProjectInfo])
def list_projects() -> list[ProjectInfo]:
    return storage.list_projects()


@app.post("/api/projects", response_model=ProjectInfo)
def create_project(req: CreateProjectRequest) -> ProjectInfo:
    return storage.create_project(
        name=req.name,
        artist=req.artist,
        genre=req.genre,
        tags=req.tags,
        source_type=req.source_type,
    )


@app.get("/api/projects/{project_id}", response_model=ProjectInfo)
def get_project(project_id: str) -> ProjectInfo:
    project = storage.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Projekt nicht gefunden.")
    return project


@app.patch("/api/projects/{project_id}", response_model=ProjectInfo)
def update_project(project_id: str, req: UpdateProjectRequest) -> ProjectInfo:
    project = storage.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Projekt nicht gefunden.")

    reordered = False
    if req.name is not None:
        project.name = req.name.strip() or project.name
    if req.artist is not None:
        project.artist = req.artist.strip()
    if req.genre is not None:
        project.genre = req.genre.strip()
    if req.tags is not None:
        project.tags = _normalize_tags(req.tags)

    if req.page_order is not None:
        order_map = {pid: idx for idx, pid in enumerate(req.page_order)}
        for p in project.pages:
            if p.id in order_map:
                p.order = order_map[p.id]
        project.pages.sort(key=lambda p: p.order)
        for idx, p in enumerate(project.pages):
            p.order = idx
        reordered = True

    storage.save_project(project)
    if reordered and any(p.status == "done" for p in project.pages):
        project = _rebuild_merged_exports(project)
    return project


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: str) -> dict[str, bool]:
    if not storage.delete_project(project_id):
        raise HTTPException(status_code=404, detail="Projekt nicht gefunden.")
    return {"deleted": True}


@app.post("/api/projects/{project_id}/pages", response_model=ProjectInfo)
async def upload_pages(project_id: str, files: list[UploadFile] = File(...)) -> ProjectInfo:
    project = storage.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Projekt nicht gefunden.")

    for upload in files:
        filename = upload.filename or "scan.png"
        raw = await upload.read()
        if not raw:
            continue

        is_pdf = filename.lower().endswith(".pdf") or upload.content_type == "application/pdf"
        if is_pdf:
            with tempfile.TemporaryDirectory(prefix="musiscan_pdf_") as tmp:
                rendered = pdf_bytes_to_pngs(raw, Path(tmp), filename, dpi=250)
                for display_name, png_path, width, height in rendered:
                    storage.add_existing_png_page(project, display_name, png_path, width, height)
        else:
            try:
                storage.add_image_page(project, filename, raw)
            except Exception as exc:
                raise HTTPException(
                    status_code=400,
                    detail=f"Datei '{filename}' konnte nicht als Bild gelesen werden: {exc}",
                )

    return storage.get_project(project_id) or project


@app.post("/api/projects/{project_id}/import-score", response_model=ProjectInfo)
async def import_score(project_id: str, file: UploadFile = File(...)) -> ProjectInfo:
    """Import an existing MusicXML (.musicxml/.mxl/.xml) or MIDI (.mid/.midi) file into a project."""
    project = storage.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Projekt nicht gefunden.")

    filename = (file.filename or "import.musicxml").lower()
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Leere Datei.")

    merged_xml = storage.merged_musicxml_path(project.id)
    merged_mid = storage.merged_midi_path(project.id)
    merged_xml.parent.mkdir(parents=True, exist_ok=True)

    try:
        if filename.endswith(".mxl"):
            with tempfile.NamedTemporaryFile(suffix=".mxl", delete=False) as tf:
                tf.write(raw)
                tmp_mxl = Path(tf.name)
            try:
                with zipfile.ZipFile(tmp_mxl, "r") as zf:
                    xml_names = [
                        n for n in zf.namelist()
                        if n.lower().endswith((".xml", ".musicxml")) and not n.startswith("META-INF/")
                    ]
                    if not xml_names:
                        raise ValueError("Kein MusicXML im .mxl Archiv gefunden.")
                    merged_xml.write_bytes(zf.read(xml_names[0]))
            finally:
                tmp_mxl.unlink(missing_ok=True)
            musicxml_to_midi(merged_xml, merged_mid)
        elif filename.endswith((".musicxml", ".xml")):
            merged_xml.write_bytes(raw)
            musicxml_to_midi(merged_xml, merged_mid)
        elif filename.endswith((".mid", ".midi")):
            merged_mid.write_bytes(raw)
            score = converter.parse(str(merged_mid))
            score.write("musicxml", fp=str(merged_xml))
        else:
            raise HTTPException(
                status_code=400,
                detail="Unterstützte Import-Formate: .musicxml, .mxl, .xml, .mid, .midi",
            )

        stats = analyze_musicxml(merged_xml)
        project.has_merged_musicxml = merged_xml.exists()
        project.has_merged_midi = merged_mid.exists()
        project.total_measures = stats["measure_count"]
        project.total_notes = stats["note_count"]
        if len(project.pages) == 0:
            project.source_type = "import"
        return storage.save_project(project)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Import fehlgeschlagen: {exc}")


@app.get("/api/projects/{project_id}/pages/{page_id}/image")
def get_page_image(project_id: str, page_id: str) -> FileResponse:
    img_path = storage.page_image_path(project_id, page_id)
    if not img_path.exists():
        raise HTTPException(status_code=404, detail="Seitenbild nicht gefunden.")
    return FileResponse(img_path, media_type="image/png")


@app.delete("/api/projects/{project_id}/pages/{page_id}", response_model=ProjectInfo)
def delete_page(project_id: str, page_id: str) -> ProjectInfo:
    project = storage.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Projekt nicht gefunden.")
    if not storage.delete_page(project, page_id):
        raise HTTPException(status_code=404, detail="Seite nicht gefunden.")
    return _rebuild_merged_exports(project)


@app.post("/api/projects/{project_id}/pages/{page_id}/recognize", response_model=ProjectInfo)
def recognize_page(project_id: str, page_id: str, req: RecognizeRequest) -> ProjectInfo:
    project = storage.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Projekt nicht gefunden.")
    page = next((p for p in project.pages if p.id == page_id), None)
    if not page:
        raise HTTPException(status_code=404, detail="Seite nicht gefunden.")

    _recognize_single_page(project, page, req.engine)
    return _rebuild_merged_exports(project)


@app.post("/api/projects/{project_id}/recognize", response_model=ProjectInfo)
def recognize_project(project_id: str, req: RecognizeRequest) -> ProjectInfo:
    project = storage.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Projekt nicht gefunden.")

    project.pages.sort(key=lambda p: p.order)
    for page in project.pages:
        if req.force or page.status != "done" or page.engine_used != req.engine:
            _recognize_single_page(project, page, req.engine)

    return _rebuild_merged_exports(project)


@app.get("/api/projects/{project_id}/pages/{page_id}/musicxml")
def get_page_musicxml(project_id: str, page_id: str) -> FileResponse:
    xml_path = storage.page_musicxml_path(project_id, page_id)
    if not xml_path.exists():
        raise HTTPException(status_code=404, detail="MusicXML für diese Seite noch nicht vorhanden.")
    return FileResponse(
        xml_path,
        media_type="application/vnd.recordare.musicxml+xml",
        filename=f"{project_id}_{page_id}.musicxml",
    )


@app.get("/api/projects/{project_id}/pages/{page_id}/midi")
def get_page_midi(project_id: str, page_id: str) -> FileResponse:
    midi_path = storage.page_midi_path(project_id, page_id)
    if not midi_path.exists():
        raise HTTPException(status_code=404, detail="MIDI für diese Seite noch nicht vorhanden.")
    return FileResponse(
        midi_path,
        media_type="audio/midi",
        filename=f"{project_id}_{page_id}.mid",
    )


@app.get("/api/projects/{project_id}/export/musicxml")
def export_merged_musicxml(project_id: str) -> FileResponse:
    project = storage.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Projekt nicht gefunden.")
    xml_path = storage.merged_musicxml_path(project_id)
    if not xml_path.exists():
        raise HTTPException(status_code=404, detail="Noch keine zusammengeführte MusicXML vorhanden.")
    safe_name = "".join(c if c.isalnum() or c in ("-", "_", " ") else "_" for c in project.name).strip() or "MusiScan"
    return FileResponse(
        xml_path,
        media_type="application/vnd.recordare.musicxml+xml",
        filename=f"{safe_name}.musicxml",
    )


@app.get("/api/projects/{project_id}/export/midi")
def export_merged_midi(project_id: str) -> FileResponse:
    project = storage.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Projekt nicht gefunden.")
    midi_path = storage.merged_midi_path(project_id)
    if not midi_path.exists():
        raise HTTPException(status_code=404, detail="Noch keine zusammengeführte MIDI-Datei vorhanden.")
    safe_name = "".join(c if c.isalnum() or c in ("-", "_", " ") else "_" for c in project.name).strip() or "MusiScan"
    return FileResponse(
        midi_path,
        media_type="audio/midi",
        filename=f"{safe_name}.mid",
    )


# Serve built PWA frontend if available
FRONTEND_DIST = Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"
if FRONTEND_DIST.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIST), html=True), name="frontend")
