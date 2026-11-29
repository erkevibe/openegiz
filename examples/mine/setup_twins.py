#!/usr/bin/env python3
"""Create or update Reference Example Twins in Ditto using the OpenEgiz Python SDK."""

import os
import sys

_REPO_SDK = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "sdk", "python"))
if os.path.isdir(_REPO_SDK) and _REPO_SDK not in sys.path:
    sys.path.insert(0, _REPO_SDK)

from openegiz import OpenEgizClient, OpenEgizError  # noqa: E402

DITTO_URL = os.environ.get("DITTO_URL", "http://localhost:8080").rstrip("/")
DITTO_USER = os.environ.get("DITTO_USER", "ditto")
DITTO_PASSWORD = os.environ["DITTO_PASSWORD"]
DITTO_CA_CERT = os.environ.get("DITTO_CA_CERT", "")
TWINS_FILE = os.environ.get(
    "TWINS_FILE",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "twins.json"),
)


def main() -> int:
    client = OpenEgizClient(
        ditto_url=DITTO_URL,
        username=DITTO_USER,
        password=DITTO_PASSWORD,
        ca_cert=DITTO_CA_CERT,
        retries=20,
        retry_delay=3.0,
    )
    try:
        results = client.apply_twins_file(TWINS_FILE, use_ditto=True)
    except (OpenEgizError, OSError) as exc:
        print(f"FAILED   {exc}", file=sys.stderr)
        return 1

    for thing_id, status in results.items():
        print(f"{'created' if status == 201 else 'updated'}  {thing_id}")
    print(f"{len(results)} twins ready in {DITTO_URL}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
