from __future__ import annotations

from abc import ABC, abstractmethod
from pathlib import Path
from typing import Callable, Optional
from app.models import EngineMode

ProgressCallback = Callable[[int, str], None]


class OMREngine(ABC):
    id: EngineMode
    name: str
    short_label: str
    description: str
    supports_handwriting: bool
    recommended_for: str

    @abstractmethod
    def is_available(self) -> tuple[bool, str]:
        """Return (available, human_readable_status)."""

    @abstractmethod
    def recognize(
        self,
        image_path: Path,
        output_musicxml_path: Path,
        progress_cb: Optional[ProgressCallback] = None,
    ) -> Path:
        """Run OMR on image_path and write valid MusicXML to output_musicxml_path."""
