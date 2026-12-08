# Rail ingestion service. Build context is this directory.
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY rail_core ./rail_core

RUN useradd --create-home --uid 10001 rail \
    && chown -R rail:rail /app
USER 10001

ENTRYPOINT ["python", "-m", "rail_core.service"]
