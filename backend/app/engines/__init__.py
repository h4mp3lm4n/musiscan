from __future__ import annotations

import shutil
import subprocess
from app.engines.audiveris_engine import AudiverisEngine
from app.engines.base import OMREngine
from app.engines.homr_engine import HomrEngine
from app.engines.hybrid_engine import HybridEngine
from app.engines.smt_engine import SmtEngine
from app.models import EngineInfo, EngineMode, SystemCapabilities


class EngineRegistry:
    def __init__(self) -> None:
        homr = HomrEngine()
        audiveris = AudiverisEngine()
        self._engines: dict[EngineMode, OMREngine] = {
            "hybrid": HybridEngine(homr=homr, audiveris=audiveris),
            "standard": homr,
            "audiveris": audiveris,
            "pro": SmtEngine(),
        }

    def get(self, mode: EngineMode) -> OMREngine:
        return self._engines[mode]

    def detect_gpu(self) -> tuple[bool, str | None]:
        try:
            import torch
            if torch.cuda.is_available():
                return True, torch.cuda.get_device_name(0)
        except Exception:
            pass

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
        for mode in ("hybrid", "standard", "audiveris", "pro"):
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
        hybrid_ok = any(i.id == "hybrid" and i.available for i in infos)
        recommended: EngineMode = "hybrid" if hybrid_ok else "standard"
        return SystemCapabilities(
            has_gpu=has_gpu,
            gpu_name=gpu_name,
            recommended_engine=recommended,
            engines=infos,
        )


registry = EngineRegistry()
