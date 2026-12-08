from __future__ import annotations

import shutil
import subprocess
from app.engines.base import OMREngine
from app.engines.homr_engine import HomrEngine
from app.engines.smt_engine import SmtEngine
from app.models import EngineInfo, EngineMode, SystemCapabilities


class EngineRegistry:
    def __init__(self) -> None:
        self._engines: dict[EngineMode, OMREngine] = {
            "standard": HomrEngine(),
            "pro": SmtEngine(),
        }

    def get(self, mode: EngineMode) -> OMREngine:
        return self._engines[mode]

    def detect_gpu(self) -> tuple[bool, str | None]:
        # 1. Try torch if installed
        try:
            import torch
            if torch.cuda.is_available():
                return True, torch.cuda.get_device_name(0)
        except Exception:
            pass

        # 2. Fallback to nvidia-smi
        if shutil.which("nvidia-smi"):
            try:
                out = subprocess.check_output(
                    ["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"],
                    text=True,
                    timeout=3,
                ).strip()
                if out:
                    return True, out.splitlines()[0].strip()
            except Exception:
                pass
        return False, None

    def get_capabilities(self) -> SystemCapabilities:
        has_gpu, gpu_name = self.detect_gpu()
        infos: list[EngineInfo] = []
        for mode in ("standard", "pro"):
            eng = self._engines[mode]
            avail, status_msg = eng.is_available()
            infos.append(
                EngineInfo(
                    id=eng.id,
                    name=eng.name,
                    short_label=eng.short_label,
                    description=eng.description,
                    supports_handwriting=eng.supports_handwriting,
                    available=avail,
                    status_message=status_msg,
                    recommended_for=eng.recommended_for,
                )
            )
        return SystemCapabilities(
            has_gpu=has_gpu,
            gpu_name=gpu_name,
            recommended_engine="standard",
            engines=infos,
        )


registry = EngineRegistry()
