from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional
from pydantic import BaseModel, Field

EngineMode = Literal["hybrid", "audiveris", "standard", "pro"]
PageStatus = Literal["pending", "processing", "done", "error"]
SourceType = Literal["scan", "import"]


class EngineInfo(BaseModel):
    id: EngineMode
    name: str
    short_label: str
    description: str
    supports_handwriting: bool
    available: bool
    status_message: str
    recommended_for: str


class SystemCapabilities(BaseModel):
    has_gpu: bool
    gpu_name: Optional[str] = None
    recommended_engine: EngineMode = "hybrid"
    engines: list[EngineInfo]


class LibraryTaxonomy(BaseModel):
    artists: list[str] = Field(default_factory=list)
    genres: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)


class PageInfo(BaseModel):
    id: str
    filename: str
    order: int
    status: PageStatus = "pending"
    engine_used: Optional[EngineMode] = None
    error_message: Optional[str] = None
    duration_sec: Optional[float] = None
    note_count: int = 0
    measure_count: int = 0
    has_musicxml: bool = False
    has_midi: bool = False
    width: int = 0
    height: int = 0
    created_at: str = Field(default_factory=lambda: datetime.now().isoformat(timespec="seconds"))


class ProjectInfo(BaseModel):
    id: str
    name: str
    artist: str = ""
    genre: str = ""
    tags: list[str] = Field(default_factory=list)
    source_type: SourceType = "scan"
    created_at: str = Field(default_factory=lambda: datetime.now().isoformat(timespec="seconds"))
    updated_at: str = Field(default_factory=lambda: datetime.now().isoformat(timespec="seconds"))
    pages: list[PageInfo] = Field(default_factory=list)
    has_merged_musicxml: bool = False
    has_merged_midi: bool = False
    total_measures: int = 0
    total_notes: int = 0


class CreateProjectRequest(BaseModel):
    name: str = Field(default="Neues Notenprojekt", min_length=1, max_length=120)
    artist: str = Field(default="", max_length=120)
    genre: str = Field(default="", max_length=80)
    tags: list[str] = Field(default_factory=list)
    source_type: SourceType = "scan"


class UpdateProjectRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    artist: Optional[str] = Field(default=None, max_length=120)
    genre: Optional[str] = Field(default=None, max_length=80)
    tags: Optional[list[str]] = None
    page_order: Optional[list[str]] = None


class RecognizeRequest(BaseModel):
    engine: EngineMode = "hybrid"
    force: bool = False
