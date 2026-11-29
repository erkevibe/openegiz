FROM python:3.12.10-slim
WORKDIR /app
COPY examples/mine/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY sdk/python ./sdk/python
RUN pip install --no-cache-dir --no-deps ./sdk/python
COPY examples/mine/simulator.py examples/mine/setup_twins.py examples/mine/twins.json ./
USER nobody
CMD ["python", "simulator.py"]
