from __future__ import annotations

import json
import shutil
import uuid
from datetime import datetime
from pathlib import Path
from PIL import Image, ImageOps

from app.models import LibraryTaxonomy, PageInfo, ProjectInfo, SourceType

DATA_ROOT = Path(__file__).resolve().parent.parent / "data" / "projects"


class ProjectStorage:
    def __init__(self, root: Path = DATA_ROOT) -> None:
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)

    def _project_dir(self, project_id: str) -> Path:
        return self.root / project_id

    def _meta_path(self, project_id: str) -> Path:
        return self._project_dir(project_id) / "project.json"

    def pages_dir(self, project_id: str) -> Path:
        d = self._project_dir(project_id) / "pages"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def page_image_path(self, project_id: str, page_id: str) -> Path:
        return self.pages_dir(project_id) / f"{page_id}.png"

    def page_musicxml_path(self, project_id: str, page_id: str) -> Path:
        return self.pages_dir(project_id) / f"{page_id}.musicxml"

    def page_midi_path(self, project_id: str, page_id: str) -> Path:
        return self.pages_dir(project_id) / f"{page_id}.mid"

    def merged_musicxml_path(self, project_id: str) -> Path:
        return self._project_dir(project_id) / "merged.musicxml"

    def merged_midi_path(self, project_id: str) -> Path:
        return self._project_dir(project_id) / "merged.mid"

    def list_projects(self) -> list[ProjectInfo]:
        projects: list[ProjectInfo] = []
        if not self.root.exists():
            return projects
        for child in self.root.iterdir():
            meta = child / "project.json"
            if meta.exists():
                try:
                    projects.append(ProjectInfo.model_validate_json(meta.read_text(encoding="utf-8")))
                except Exception:
                    continue
        projects.sort(key=lambda p: p.updated_at, reverse=True)
        return projects

    def get_project(self, project_id: str) -> ProjectInfo | None:
        meta = self._meta_path(project_id)
        if not meta.exists():
            return None
        return ProjectInfo.model_validate_json(meta.read_text(encoding="utf-8"))

    def save_project(self, project: ProjectInfo) -> ProjectInfo:
        project.updated_at = datetime.now().isoformat(timespec="seconds")
        project.pages.sort(key=lambda p: p.order)
        proj_dir = self._project_dir(project.id)
        proj_dir.mkdir(parents=True, exist_ok=True)
        self._meta_path(project.id).write_text(
            project.model_dump_json(indent=2),
            encoding="utf-8",
        )
        return project

    def create_project(
        self,
        name: str,
        artist: str = "",
        genre: str = "",
        tags: list[str] | None = None,
        source_type: SourceType = "scan",
    ) -> ProjectInfo:
        project_id = uuid.uuid4().hex[:10]
        clean_tags = _normalize_tags(tags or [])
        project = ProjectInfo(
            id=project_id,
            name=name.strip() or "Neues Notenprojekt",
            artist=artist.strip(),
            genre=genre.strip(),
            tags=clean_tags,
            source_type=source_type,
        )
        self.pages_dir(project_id)
        return self.save_project(project)

    def get_taxonomy(self) -> LibraryTaxonomy:
        projects = self.list_projects()
        artists_map: dict[str, str] = {}
        genres_map: dict[str, str] = {
            g.lower(): g
            for g in ("Klassik", "Pop", "Jazz", "Filmmusik", "Etüde", "Volkslied", "Chor")
        }
        tags_map: dict[str, str] = {}

        for p in projects:
            if p.artist.strip():
                artists_map.setdefault(p.artist.strip().lower(), p.artist.strip())
            if p.genre.strip():
                genres_map.setdefault(p.genre.strip().lower(), p.genre.strip())
            for t in p.tags:
                clean = t.strip()
                if clean:
                    tags_map.setdefault(clean.lower(), clean)

        return LibraryTaxonomy(
            artists=sorted(artists_map.values(), key=str.lower),
            genres=sorted(genres_map.values(), key=str.lower),
            tags=sorted(tags_map.values(), key=str.lower),
        )

    def delete_project(self, project_id: str) -> bool:
        proj_dir = self._project_dir(project_id)
        if not proj_dir.exists():
            return False
        shutil.rmtree(proj_dir, ignore_errors=True)
        return True

    def add_image_page(self, project: ProjectInfo, filename: str, image_bytes: bytes) -> PageInfo:
        import io

        page_id = uuid.uuid4().hex[:8]
        out_path = self.page_image_path(project.id, page_id)
        with Image.open(io.BytesIO(image_bytes)) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode not in ("RGB", "L"):
                bg = Image.new("RGB", img.size, (255, 255, 255))
                if img.mode == "RGBA":
                    bg.paste(img, mask=img.split()[3])
                else:
                    bg.paste(img.convert("RGB"))
                img = bg
            width, height = img.size
            img.save(out_path, format="PNG")

        next_order = max((p.order for p in project.pages), default=-1) + 1
        page = PageInfo(
            id=page_id,
            filename=filename,
            order=next_order,
            width=width,
            height=height,
        )
        project.pages.append(page)
        self.save_project(project)
        return page

    def add_existing_png_page(
        self, project: ProjectInfo, filename: str, src_png: Path, width: int, height: int
    ) -> PageInfo:
        page_id = uuid.uuid4().hex[:8]
        out_path = self.page_image_path(project.id, page_id)
        shutil.move(str(src_png), str(out_path))
        next_order = max((p.order for p in project.pages), default=-1) + 1
        page = PageInfo(
            id=page_id,
            filename=filename,
            order=next_order,
            width=width,
            height=height,
        )
        project.pages.append(page)
        self.save_project(project)
        return page

    def delete_page(self, project: ProjectInfo, page_id: str) -> bool:
        before = len(project.pages)
        project.pages = [p for p in project.pages if p.id != page_id]
        if len(project.pages) == before:
            return False

        for path in (
            self.page_image_path(project.id, page_id),
            self.page_musicxml_path(project.id, page_id),
            self.page_midi_path(project.id, page_id),
        ):
            if path.exists():
                path.unlink(missing_ok=True)

        # Re-normalize page order
        for idx, p in enumerate(project.pages):
            p.order = idx
        self.save_project(project)
        return True


def _normalize_tags(tags: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for t in tags:
        clean = t.strip()
        if not clean:
            continue
        key = clean.lower()
        if key not in seen:
            seen.add(key)
            out.append(clean)
    return out


storage = ProjectStorage()
