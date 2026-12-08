# MusiScan OMR Backend – Ready for Hugging Face Spaces (Docker, 2 vCPU / 16 GB RAM free)
# Uses OpenCV + homr (ONNX Runtime) + music21 + PyMuPDF (zero PyTorch bloat!)

FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_SYSTEM_PYTHON=1 \
    HOME=/home/user \
    XDG_CACHE_HOME=/home/user/.cache

# Minimal system libraries for OpenCV & PyMuPDF
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Create non-root user (required by Hugging Face Spaces)
RUN useradd -m -u 1000 user
WORKDIR /app

# Install uv for fast dependency installation
RUN pip install --no-cache-dir uv

COPY backend/pyproject.toml backend/uv.lock /app/backend/
RUN uv pip install --system --no-cache \
    "homr" \
    "fastapi>=0.115.0" \
    "uvicorn[standard]>=0.32.0" \
    "python-multipart>=0.0.12" \
    "pymupdf>=1.24.0" \
    "music21>=9.1.0" \
    "pillow>=10.4.0" \
    "pydantic>=2.9.0"

COPY backend/app /app/backend/app
RUN mkdir -p /app/backend/data /home/user/.cache && chown -R user:user /app /home/user

USER user
WORKDIR /app/backend

# Pre-download homr ONNX weights during build so container cold-starts instantly
RUN python -c "from homr.main import download_weights; download_weights()" || true

EXPOSE 7860

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "7860"]
