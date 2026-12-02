FROM python:3.12.10-slim

WORKDIR /app

COPY examples/hydro/portal/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY examples/hydro/pipeline /app/examples/hydro/pipeline
COPY examples/hydro/portal /app/examples/hydro/portal
COPY examples/hydro/fixtures /app/examples/hydro/fixtures

RUN mkdir -p /app/examples && touch /app/examples/__init__.py /app/examples/hydro/__init__.py

ENV PYTHONPATH=/app
ENV HYDRO_PORTAL_PORT=8088

EXPOSE 8088

USER nobody

CMD ["uvicorn", "examples.hydro.portal.app:get_asgi_app", "--factory", "--host", "0.0.0.0", "--port", "8088"]
