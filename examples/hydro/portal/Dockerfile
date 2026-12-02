FROM python:3.12.10-slim

WORKDIR /app

COPY examples/hydro/portal/requirements.txt /app/requirements.txt
COPY sdk/python /tmp/openegiz-sdk
RUN pip install --no-cache-dir -r /app/requirements.txt /tmp/openegiz-sdk \
    && rm -rf /tmp/openegiz-sdk

COPY examples/hydro/pipeline /app/examples/hydro/pipeline
COPY examples/hydro/portal /app/examples/hydro/portal
COPY examples/hydro/twin /app/examples/hydro/twin
COPY examples/hydro/fixtures /app/examples/hydro/fixtures

# Vendor pinned frontend assets into the image with SHA-256 verification (ADR-0004: air-gapped runtime)
RUN python3 - <<'EOF'
import hashlib, pathlib, urllib.request

vendor = pathlib.Path("/app/examples/hydro/portal/static/vendor")
vendor.mkdir(parents=True, exist_ok=True)
assets = [
    (
        "maplibre-gl.js",
        "https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/maplibre-gl.js",
        "be9633c4d870e26fb37f1cfe5c5a77181667114003ea16207ac7850d8da8add1",
    ),
    (
        "maplibre-gl.css",
        "https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/maplibre-gl.css",
        "576b085fdd9487a65a19215328c1e086c07ce5bf6da09b666b3806d3d008dae9",
    ),
    (
        "three.min.js",
        "https://cdn.jsdelivr.net/npm/three@0.149.0/build/three.min.js",
        "8a5f7249903b54d30f79f708699d2fed2d6a1d0741a4cd41377d1f01bb5a2271",
    ),
]
for name, url, expected in assets:
    data = urllib.request.urlopen(url, timeout=60).read()
    actual = hashlib.sha256(data).hexdigest()
    assert actual == expected, f"SHA-256 mismatch for {name}: {actual} != {expected}"
    (vendor / name).write_bytes(data)
EOF

RUN mkdir -p /app/examples && touch /app/examples/__init__.py /app/examples/hydro/__init__.py

ENV PYTHONPATH=/app
ENV HYDRO_PORTAL_PORT=8088

EXPOSE 8088

USER nobody

CMD ["uvicorn", "examples.hydro.portal.app:get_asgi_app", "--factory", "--host", "0.0.0.0", "--port", "8088"]
