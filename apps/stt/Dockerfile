# Build with this directory (apps/stt after the move) as the context:
#   docker build -t stt .
#   docker run --gpus all -p 8090:8090 -e STT_TOKEN=... -v stt-data:/data -v hf-cache:/root/.cache/huggingface stt
# GPU access needs the NVIDIA Container Toolkit on the host. Torch wheels bundle the CUDA
# runtime, so the base image needs no CUDA. Works on x86_64 and aarch64 (DGX Spark / GB10).
FROM python:3.12-slim-bookworm

COPY --from=ghcr.io/astral-sh/uv:0.9.5 /uv /usr/local/bin/uv

# libsndfile for NeMo's audio utilities; build tools for the few sdists NeMo pulls in.
RUN apt-get update && apt-get install -y --no-install-recommends \
        libsndfile1 build-essential git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV UV_LINK_MODE=copy UV_COMPILE_BYTECODE=1 UV_PYTHON_DOWNLOADS=never \
    PYTHONUNBUFFERED=1 STT_DATA_DIR=/data STT_PORT=8090

# Dependencies first (cached layer), then the code.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY src ./src
COPY schema ./schema
RUN uv sync --frozen --no-dev

EXPOSE 8090
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import urllib.request,sys; urllib.request.urlopen('http://127.0.0.1:8090/healthz')" || exit 1
CMD ["/app/.venv/bin/python", "-m", "stt"]
