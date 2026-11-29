"""OpenEgiz lightweight Python SDK and CLI."""

from .client import OpenEgizClient, OpenEgizError
from .telemetry import (
    MqttConfig,
    TelemetryPublisher,
    build_ditto_modify_envelope,
    plain_json_topic,
)

__all__ = [
    "MqttConfig",
    "OpenEgizClient",
    "OpenEgizError",
    "TelemetryPublisher",
    "build_ditto_modify_envelope",
    "plain_json_topic",
]

__version__ = "2.1.0"
