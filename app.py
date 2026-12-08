"""Hugging Face Spaces (Free Gradio SDK) entrypoint for the MusiScan OMR FastAPI backend."""
from __future__ import annotations

import sys
from pathlib import Path

import gradio as gr
import uvicorn

sys.path.insert(0, str(Path(__file__).resolve().parent / "backend"))
from app.main import app as fastapi_app  # noqa: E402

with gr.Blocks(title="MusiScan OMR Backend") as demo:
    gr.Markdown(
        "# MusiScan OMR Backend aktiv\n\n"
        "Dieses Backend stellt die **MusiScan Hybrid Engine (`OpenCV + homr ONNX`)** "
        "für deine [MusiScan PWA](https://h4mp3lm4n.github.io/musiscan/) bereit.\n\n"
        "Trage die URL dieses Spaces oben rechts in MusiScan unter den Einstellungen (Zahnrad) ein."
    )

app = gr.mount_gradio_app(fastapi_app, demo, path="/")

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=7860)
