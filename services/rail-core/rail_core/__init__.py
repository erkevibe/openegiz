"""Pure domain logic for the rail wagon digital twin.

This package contains no database, MQTT, HTTP or filesystem code. Every
scoring function is deterministic and receives ``now`` explicitly, so a
projection can be rebuilt from an observation log byte for byte.
"""

from __future__ import annotations

from . import dedup, explain, fusion, observation, state, wagon_number
from .observation import Observation, ObservationError, load_observation

__version__ = "1.0.0"
MODEL_VERSION = fusion.MODEL_VERSION

__all__ = [
    "MODEL_VERSION",
    "Observation",
    "ObservationError",
    "__version__",
    "dedup",
    "explain",
    "fusion",
    "load_observation",
    "observation",
    "state",
    "wagon_number",
]
