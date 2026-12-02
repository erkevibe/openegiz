"""Offline EN / KZ localization completeness tests for the OpenEgiz Hydro Portal."""

from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

STATIC_DIR = Path(__file__).resolve().parent.parent / "portal" / "static"
I18N_DIR = STATIC_DIR / "i18n"
EN_PATH = I18N_DIR / "en.json"
KZ_PATH = I18N_DIR / "kz.json"

CYRILLIC_RE = re.compile(r"[\u0400-\u04FF]")
PLACEHOLDER_RE = re.compile(r"\{[a-zA-Z0-9_]+\}")
HTML_I18N_RE = re.compile(r'data-i18n(?:-[a-z]+)?="([a-zA-Z0-9_.-]+)"')
JS_T_CALL_RE = re.compile(r"""\bt\(\s*['"]([a-zA-Z0-9_.-]+)['"]""")

# Keys whose display string is an international unit/acronym/brand shared across EN & KZ
SHARED_SYMBOL_KEYS = {
    "app.brand",
    "lang.en",
    "lang.kz",
    "unit.mw",
    "unit.m",
    "unit.km",
    "unit.m3s",
    "unit.usd_mwh",
    "unit.usd_kw",
    "unit.percent",
    "camera.mode_2d",
    "camera.mode_3d",
    "turbine.pelton",
    "turbine.turgo",
    "turbine.francis",
    "turbine.kaplan",
    "status.missing",
}


class TestHydroPortalI18n(unittest.TestCase):
    def _load_catalogs(self) -> tuple[dict[str, str], dict[str, str]]:
        self.assertTrue(EN_PATH.is_file(), f"Missing EN catalog: {EN_PATH}")
        self.assertTrue(KZ_PATH.is_file(), f"Missing KZ catalog: {KZ_PATH}")
        en = json.loads(EN_PATH.read_text(encoding="utf-8"))
        kz = json.loads(KZ_PATH.read_text(encoding="utf-8"))
        self.assertIsInstance(en, dict)
        self.assertIsInstance(kz, dict)
        return en, kz

    def test_exact_en_kz_key_parity_and_placeholders(self) -> None:
        en, kz = self._load_catalogs()
        self.assertGreaterEqual(len(en), 60, "Expected comprehensive UI translation catalog")
        self.assertEqual(
            set(en.keys()),
            set(kz.keys()),
            f"Key mismatch EN-KZ={set(en) - set(kz)}, KZ-EN={set(kz) - set(en)}",
        )

        for key, en_val in en.items():
            kz_val = kz[key]
            self.assertIsInstance(en_val, str)
            self.assertIsInstance(kz_val, str)
            self.assertTrue(en_val.strip(), f"Empty EN value for key '{key}'")
            self.assertTrue(kz_val.strip(), f"Empty KZ value for key '{key}'")
            self.assertNotEqual(en_val.strip(), key, f"Raw key leaked in EN: '{key}'")
            self.assertNotEqual(kz_val.strip(), key, f"Raw key leaked in KZ: '{key}'")
            self.assertEqual(
                set(PLACEHOLDER_RE.findall(en_val)),
                set(PLACEHOLDER_RE.findall(kz_val)),
                f"Placeholder mismatch for key '{key}': EN={en_val!r} KZ={kz_val!r}",
            )
            if key not in SHARED_SYMBOL_KEYS:
                self.assertTrue(
                    CYRILLIC_RE.search(kz_val),
                    f"Expected natural Kazakh Cyrillic text for '{key}', got {kz_val!r}",
                )

    def test_every_ui_key_in_html_and_js_exists_in_en_and_kz(self) -> None:
        en, kz = self._load_catalogs()
        index_html = STATIC_DIR / "index.html"
        self.assertTrue(index_html.is_file(), f"Missing frontend entrypoint: {index_html}")

        referenced_keys: set[str] = set()
        referenced_keys.update(HTML_I18N_RE.findall(index_html.read_text(encoding="utf-8")))

        js_dir = STATIC_DIR / "js"
        if js_dir.is_dir():
            for js_file in sorted(js_dir.glob("*.js")):
                referenced_keys.update(JS_T_CALL_RE.findall(js_file.read_text(encoding="utf-8")))

        self.assertGreater(len(referenced_keys), 20, "Expected UI to reference i18n keys")
        missing_en = sorted(referenced_keys - set(en.keys()))
        missing_kz = sorted(referenced_keys - set(kz.keys()))
        self.assertEqual(missing_en, [], f"UI keys missing in en.json: {missing_en}")
        self.assertEqual(missing_kz, [], f"UI keys missing in kz.json: {missing_kz}")


if __name__ == "__main__":
    unittest.main()
