"""Canonical Kazakhstan hydrographic basin classification for OpenEgiz Hydro."""

from __future__ import annotations

BASIN_CODES: tuple[str, ...] = (
    "ili_balkhash",
    "irtysh",
    "syr_darya",
    "chu_talas",
    "ishim_nura",
    "ural_tobol",
)

BASIN_LABELS: dict[str, dict[str, str]] = {
    "ili_balkhash": {
        "en": "Ili–Balkhash (Tian Shan & Dzungarian Alatau)",
        "kz": "Іле–Балқаш (Тянь-Шань және Жоңғар Алатауы)",
    },
    "irtysh": {
        "en": "Irtysh (Altai & Tarbagatai)",
        "kz": "Ертіс (Алтай және Тарбағатай)",
    },
    "syr_darya": {
        "en": "Syr Darya (Western Tian Shan)",
        "kz": "Сырдария (Батыс Тянь-Шань)",
    },
    "chu_talas": {
        "en": "Chu–Talas",
        "kz": "Шу–Талас",
    },
    "ishim_nura": {
        "en": "Ishim–Nura (Central Steppe)",
        "kz": "Есіл–Нұра (Орталық дала)",
    },
    "ural_tobol": {
        "en": "Ural–Tobol (Western Steppe)",
        "kz": "Жайық–Тобыл (Батыс дала)",
    },
}

_NAME_MAP: dict[str, str] = {
    "ili": "ili_balkhash",
    "illi": "ili_balkhash",
    "ili-balkhash": "ili_balkhash",
    "balkhash": "ili_balkhash",
    "irtysh": "irtysh",
    "ertis": "irtysh",
    "syr darya": "syr_darya",
    "syrdarya": "syr_darya",
    "syr-darya": "syr_darya",
    "chu": "chu_talas",
    "shu": "chu_talas",
    "talas": "chu_talas",
    "chu-talas": "chu_talas",
    "ishym": "ishim_nura",
    "ishim": "ishim_nura",
    "esil": "ishim_nura",
    "nura-sarysu": "ishim_nura",
    "nura": "ishim_nura",
    "ural": "ural_tobol",
    "tobol": "ural_tobol",
    "zhaiyk": "ural_tobol",
}


def classify_basin(
    lon: float | None,
    lat: float | None,
    basin_name: str | None = None,
) -> str:
    """Classify a Kazakhstan river segment, candidate site, or plant into a canonical basin."""
    if basin_name:
        normalized = basin_name.strip().lower()
        if normalized in _NAME_MAP:
            return _NAME_MAP[normalized]
        for key, code in _NAME_MAP.items():
            if key in normalized:
                return code

    if lon is None or lat is None or lon < -180.0 or lat < -90.0:
        return "ili_balkhash"

    if lon < 65.0:
        return "ural_tobol"
    if lat >= 46.8 and lon >= 76.5:
        return "irtysh"
    if lat < 46.8 and lon >= 74.5:
        return "ili_balkhash"
    if lat < 45.8 and 71.5 <= lon < 74.5:
        return "chu_talas"
    if lat < 46.5 and 65.0 <= lon < 71.5:
        return "syr_darya"
    return "ishim_nura"
