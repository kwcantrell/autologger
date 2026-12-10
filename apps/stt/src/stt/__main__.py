"""Run the server: python -m stt (STT_HOST / STT_PORT, default 0.0.0.0:8090)."""

import logging

import uvicorn

from .api import create_app
from .config import settings


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # One process: the worker thread owns the GPU models.
    uvicorn.run(create_app(settings), host=settings.host, port=settings.port, log_level="info")


if __name__ == "__main__":
    main()
