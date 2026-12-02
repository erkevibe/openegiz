FROM python:3.12.10-slim

WORKDIR /app

COPY sdk/python /tmp/openegiz-sdk
RUN pip install --no-cache-dir "/tmp/openegiz-sdk[mqtt]" psycopg[binary]==3.2.6 \
    && rm -rf /tmp/openegiz-sdk

COPY examples/hydro/pipeline /app/examples/hydro/pipeline
COPY examples/hydro/portal /app/examples/hydro/portal
COPY examples/hydro/twin /app/examples/hydro/twin
COPY examples/hydro/fixtures /app/examples/hydro/fixtures

RUN mkdir -p /app/examples && touch /app/examples/__init__.py /app/examples/hydro/__init__.py

ENV PYTHONPATH=/app

USER nobody

CMD ["python", "-m", "examples.hydro.twin.simulator"]
