"""Zenodo dataset manifest and SHA-256 verified downloader for OpenEgiz Hydro."""

from __future__ import annotations

import hashlib
import shutil
import urllib.request
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class ZenodoSource:
    key: str
    record_id: int
    filename: str
    url: str
    expected_bytes: int
    sha256: str
    license_name: str
    description: str


ZENODO_SOURCES: dict[str, ZenodoSource] = {
    "boku_hydro4u": ZenodoSource(
        key="boku_hydro4u",
        record_id=18258361,
        filename="hydropower_potential.gpkg",
        url="https://zenodo.org/api/records/18258361/files/hydropower_potential.gpkg/content",
        expected_bytes=98_271_232,
        sha256="019fba88a5f669e24cc5b0300e62da979ab2d9026bc3ff147fc2dcb167a2d2b1",
        license_name="CC-BY-4.0",
        description="BOKU/Hydro4U Central Asia River Segments (EPSG:4326, 194,036 KAZ segments)",
    ),
    "hp_ca": ZenodoSource(
        key="hp_ca",
        record_id=13320645,
        filename="HP_CA_v1.gpkg",
        url="https://zenodo.org/api/records/13320645/files/HP_CA_v1.gpkg/content",
        expected_bytes=212_992,
        sha256="4dfd925321f608bac90915c67198806f3cd194b26bb4712fc9988f8299ef9bc3",
        license_name="CC-BY-4.0",
        description="HP:CA Central Asia Hydropower Plants geodatabase (68 KAZ Existing Plants)",
    ),
}


def compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def verify_sha256(path: Path, expected_sha256: str) -> bool:
    if not path.is_file():
        return False
    return compute_sha256(path).lower() == expected_sha256.lower()


def ensure_zenodo_downloads(raw_dir: Path, force: bool = False) -> dict[str, Path]:
    """Download Zenodo GeoPackages into raw_dir if missing or checksum-invalid."""
    raw_dir.mkdir(parents=True, exist_ok=True)
    paths: dict[str, Path] = {}
    for key, src in ZENODO_SOURCES.items():
        dest = raw_dir / src.filename
        if not force and dest.is_file() and verify_sha256(dest, src.sha256):
            paths[key] = dest
            continue
        tmp = raw_dir / f".{src.filename}.part"
        req = urllib.request.Request(
            src.url,
            headers={"User-Agent": "openegiz-hydro-pipeline/1.0"},
        )
        with urllib.request.urlopen(req, timeout=180) as resp, tmp.open("wb") as out:
            shutil.copyfileobj(resp, out, length=1024 * 1024)
        actual = compute_sha256(tmp)
        if actual.lower() != src.sha256.lower():
            tmp.unlink(missing_ok=True)
            raise ValueError(
                f"SHA-256 mismatch for {src.filename}: expected {src.sha256}, got {actual}"
            )
        tmp.replace(dest)
        paths[key] = dest
    return paths
