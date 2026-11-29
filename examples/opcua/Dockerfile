FROM python:3.12.10-slim
WORKDIR /app
COPY examples/opcua/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY sdk/python ./sdk/python
RUN pip install --no-cache-dir --no-deps ./sdk/python
COPY examples/opcua/opcua_simulator.py examples/opcua/twins.json ./
COPY examples/mine/setup_twins.py ./
USER nobody
EXPOSE 4840
CMD ["python", "opcua_simulator.py"]
