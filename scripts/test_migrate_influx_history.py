#!/usr/bin/env python3
"""Unit tests for scripts/migrate-influx-history.py (Python 3.10+, stdlib only).

Run from the repo root:

    python3 -m unittest scripts/test_migrate_influx_history.py -v
"""

import argparse
import csv
import importlib.util
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "migrate-influx-history.py"

spec = importlib.util.spec_from_file_location("migrate_influx_history", SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def block(value_datatype, rows, tags=("thingId", "parent")):
    """Build one annotated-CSV block (the shape `influx query --raw` emits).

    rows: list of dicts with keys time, value, field, and optionally measurement
    and each tag in tags.
    """
    named = ["result", "table", "_start", "_stop", "_time", "_value", "_field", "_measurement"] + list(tags)
    header = "," + ",".join(named)
    datatypes = ["string", "long", "dateTime:RFC3339", "dateTime:RFC3339", "dateTime:RFC3339",
                 value_datatype, "string", "string"] + ["string"] * len(tags)
    lines = ["#datatype," + ",".join(datatypes), header]
    for row in rows:
        fields = ["", "", "0", "1970-01-01T00:00:00Z", "2026-11-29T16:07:03.215033292Z",
                  row["time"], row["value"], row["field"], row.get("measurement", "mqtt_consumer")] + [row.get(t, "") for t in tags]
        buf = io.StringIO()
        csv.writer(buf, lineterminator="").writerow(fields)
        lines.append(buf.getvalue())
    return "\n".join(lines)


def csv_text(*blocks):
    return "\n\n".join(blocks) + "\n"


def row_timestamp(value_datatype, value, field, time, thing_id="org.openegiz:oven-01", parent="org.openegiz:plant", **extra):
    row = {"time": time, "value": value, "field": field,
           "thingId": thing_id, "parent": parent}
    row.update(extra)
    return row


def run_cli(args_list, stdin_text=None):
    """Call the module's main() capturing stdout/stderr. Returns (code, stdout, stderr)."""
    old_stdin, old_stdout, old_stderr = sys.stdin, sys.stdout, sys.stderr
    try:
        if stdin_text is not None:
            sys.stdin = io.StringIO(stdin_text)
        out, err = io.StringIO(), io.StringIO()
        sys.stdout, sys.stderr = out, err
        code = module.main(args_list)
        return code, out.getvalue(), err.getvalue()
    finally:
        sys.stdin, sys.stdout, sys.stderr = old_stdin, old_stdout, old_stderr


def parse_output(stdout_text):
    return list(csv.DictReader(io.StringIO(stdout_text)))


class MigrateInfluxHistoryTest(unittest.TestCase):
    def test_two_block_round_trip(self):
        # values (double block) and unit/state (string block) arrive in separate blocks
        text = csv_text(
            block("double", [
                row_timestamp("double", "182.5", "value_temperature_properties_value", "2026-11-20T10:00:00.123456789Z"),
                row_timestamp("double", "183.1", "value_temperature_properties_value", "2026-11-20T11:00:00Z"),
            ]),
            block("string", [
                row_timestamp("string", "°C", "value_temperature_properties_unit", "2026-11-20T10:00:00.123456789Z"),
                row_timestamp("string", "running", "value_state_properties_value", "2026-11-20T10:00:00.123456789Z"),
                row_timestamp("string", "2026-11-20T10:00:00.123456789Z", "value_temperature_properties_timestamp", "2026-11-20T10:00:00.123456789Z"),
            ]),
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.csv"
            path.write_text(text, encoding="utf-8")
            code, stdout, stderr = run_cli([str(path)])
        self.assertEqual(code, 0)
        rows = parse_output(stdout)
        by_feature_time = {(row["feature"], row["time"]): row for row in rows}
        temperature = by_feature_time[("temperature", "2026-11-20T10:00:00.123456789Z")]
        state = by_feature_time[("state", "2026-11-20T10:00:00.123456789Z")]
        self.assertEqual(len(rows), 3)
        self.assertEqual(temperature["value_num"], "182.5")
        self.assertEqual(temperature["unit"], "°C")
        self.assertEqual(temperature["parent"], "org.openegiz:plant")
        self.assertEqual(temperature["time"], "2026-11-20T10:00:00.123456789Z")
        self.assertEqual(temperature["value_str"], "")
        self.assertEqual(temperature["value_bool"], "")
        self.assertEqual(state["value_str"], "running")
        self.assertEqual(state["value_num"], "")
        self.assertEqual(state["time"], "2026-11-20T10:00:00.123456789Z")
        self.assertEqual(len({row["feature"] for row in rows}), 2)
        self.assertEqual(len({row["time"] for row in rows}), 2)
        # sorted by time, then thing_id, then feature
        sort_keys = [(row["time"], row["thing_id"], row["feature"]) for row in rows]
        self.assertEqual(sort_keys, sorted(sort_keys, key=lambda key: (module.parse_rfc3339(key[0]), key[1], key[2])))
        # source metadata is skipped, unit field applied
        self.assertIn("rows skipped as unnamed: 0", stderr)
        self.assertIn("source-metadata-timestamp: 1", stderr)
        self.assertIn("unit fields applied: 1", stderr)
        self.assertIn("records written: 3", stderr)

    def test_underscore_feature_name(self):
        text = csv_text(
            block("double", [
                row_timestamp("double", "7.0", "value_tonnes_total_properties_value", "2026-11-20T10:00:00Z"),
            ]),
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.csv"
            path.write_text(text, encoding="utf-8")
            code, stdout, stderr = run_cli([str(path)])
        self.assertEqual(code, 0)
        rows = parse_output(stdout)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["feature"], "tonnes_total")
        self.assertEqual(rows[0]["value_num"], "7.0")

    def test_other_property_split_at_last_separator(self):
        text = csv_text(
            block("double", [
                row_timestamp("double", "0.95", "value_tonnes_total_properties_quality", "2026-11-20T10:00:00Z"),
            ]),
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.csv"
            path.write_text(text, encoding="utf-8")
            code, stdout, stderr = run_cli([str(path)])
        self.assertEqual(code, 0)
        rows = parse_output(stdout)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["feature"], "tonnes_total/quality")
        self.assertEqual(rows[0]["value_num"], "0.95")

    def test_bare_value_field_skipped_as_unnamed(self):
        text = csv_text(
            block("long", [
                row_timestamp("long", "7", "value", "2026-11-20T10:00:00Z"),
                row_timestamp("long", "8", "something_properties_quality", "2026-11-20T10:00:00Z"),
            ]),
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.csv"
            path.write_text(text, encoding="utf-8")
            code, stdout, stderr = run_cli([str(path)])
        self.assertEqual(code, 0)
        self.assertEqual(parse_output(stdout), [])
        self.assertIn("rows skipped as unnamed: 2", stderr)

    def test_boolean_block(self):
        text = csv_text(
            block("boolean", [
                row_timestamp("boolean", "true", "value_online_properties_value", "2026-11-20T10:00:00Z"),
                row_timestamp("boolean", "false", "value_online_properties_value", "2026-11-20T11:00:00Z"),
            ]),
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.csv"
            path.write_text(text, encoding="utf-8")
            code, stdout, stderr = run_cli([str(path)])
        self.assertEqual(code, 0)
        rows = parse_output(stdout)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["value_bool"], "true")
        self.assertEqual(rows[1]["value_bool"], "false")
        self.assertEqual(rows[0]["value_str"], "")
        self.assertEqual(rows[0]["value_num"], "")

    def test_units_in_different_block_than_values(self):
        # units come first (one file), values second (another file)
        with tempfile.TemporaryDirectory() as directory:
            units_path = Path(directory) / "units.csv"
            values_path = Path(directory) / "values.csv"
            units_path.write_text(csv_text(
                block("string", [
                    row_timestamp("string", "°C", "value_temperature_properties_unit", "2026-11-20T10:00:00Z"),
                    row_timestamp("string", "kW", "value_power_properties_unit", "2026-11-20T10:00:00Z"),
                ]),
            ), encoding="utf-8")
            values_path.write_text(csv_text(
                block("double", [
                    row_timestamp("double", "182.5", "value_temperature_properties_value", "2026-11-20T10:00:00Z"),
                    row_timestamp("double", "3.25", "value_power_properties_value", "2026-11-20T10:00:00Z"),
                ]),
            ), encoding="utf-8")
            code, stdout, stderr = run_cli([str(units_path), str(values_path)])
        self.assertEqual(code, 0)
        rows = parse_output(stdout)
        self.assertEqual(len(rows), 2)
        by_feature = {row["feature"]: row for row in rows}
        self.assertEqual(by_feature["temperature"]["unit"], "°C")
        self.assertEqual(by_feature["power"]["unit"], "kW")
        self.assertIn("unit fields applied: 2", stderr)

    def test_quoted_strings_containing_commas(self):
        text = csv_text(
            block("string", [
                row_timestamp("string", "running, hot", "value_state_properties_value", "2026-11-20T10:00:00Z"),
            ]),
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.csv"
            path.write_text(text, encoding="utf-8")
            code, stdout, stderr = run_cli([str(path)])
        self.assertEqual(code, 0)
        rows = parse_output(stdout)
        self.assertEqual(rows[0]["value_str"], "running, hot")

    def test_quoted_string_with_newline_and_empty_string(self):
        text = csv_text(
            block("string", [
                row_timestamp("string", "line one\nline two", "value_state_properties_value", "2026-11-20T10:00:00Z"),
                row_timestamp("string", "", "value_note_properties_value", "2026-11-20T10:00:00Z"),
            ]),
        )
        code, stdout, stderr = run_cli(["-"], stdin_text=text)
        self.assertEqual(code, 0, stderr)
        self.assertIn(',"",', stdout)  # empty string, not NULL, for \copy
        rows = parse_output(stdout)
        by_feature = {row["feature"]: row for row in rows}
        self.assertEqual(by_feature["state"]["value_str"], "line one\nline two")
        self.assertEqual(by_feature["note"]["value_str"], "")
        self.assertEqual(by_feature["note"]["value_num"], "")

    def test_block_without_thing_id_is_skipped(self):
        text = csv_text(
            block("double", [{"time": "2026-11-20T10:00:00Z", "value": "1", "field": "value_x_properties_value"}], tags=()),
            block("double", [row_timestamp("double", "2.5", "value_t_properties_value", "2026-11-20T10:00:00Z")]),
        )
        code, stdout, stderr = run_cli(["-"], stdin_text=text)
        self.assertEqual(code, 0, stderr)
        rows = parse_output(stdout)
        self.assertEqual([row["feature"] for row in rows], ["t"])
        self.assertIn("missing-thing-id", stderr)

    def test_stdin_input(self):
        text = csv_text(
            block("double", [
                row_timestamp("double", "42.0", "value_temperature_properties_value", "2026-11-20T10:00:00Z"),
            ]),
        )
        code, stdout, stderr = run_cli(["-"], stdin_text=text)
        self.assertEqual(code, 0)
        rows = parse_output(stdout)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["value_num"], "42.0")

    def test_malformed_input_exit_code(self):
        # no header at all (only data-looking lines)
        code, stdout, stderr = run_cli(["-"], stdin_text=",,0,1970-01-01T00:00:00Z,2026-11-29T16:07:03.215033292Z\n")
        self.assertEqual(code, 1)
        self.assertIn("malformed input", stderr)
        self.assertEqual(stdout, "")
        # header missing a required column
        code, stdout, stderr = run_cli(
            ["-"], stdin_text="#datatype,string,long,dateTime:RFC3339\n,result,table,_start\n,,0,1970-01-01T00:00:00Z\n")
        self.assertEqual(code, 1)
        self.assertIn("malformed input", stderr)
        # missing file
        code, stdout, stderr = run_cli(["/nonexistent/export.csv"])
        self.assertEqual(code, 1)
        # real CLI exit code
        with tempfile.TemporaryDirectory() as directory:
            bad = Path(directory) / "bad.csv"
            bad.write_text("#datatype,string\n,result,table,_start\n,,0,1970-01-01T00:00:00Z\n", encoding="utf-8")
            result = subprocess.run([sys.executable, str(SCRIPT), str(bad)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn("malformed input", result.stderr)

    def test_sorted_output(self):
        text = csv_text(
            block("double", [
                row_timestamp("double", "1.0", "value_temperature_properties_value", "2026-11-20T12:00:00Z",
                              thing_id="org.openegiz:oven-02"),
                row_timestamp("double", "2.0", "value_temperature_properties_value", "2026-11-20T09:00:00Z",
                              thing_id="org.openegiz:oven-01"),
                row_timestamp("double", "3.0", "value_temperature_properties_value", "2026-11-20T09:00:00Z",
                              thing_id="org.openegiz:oven-01"),
            ]),
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.csv"
            path.write_text(text, encoding="utf-8")
            code, stdout, stderr = run_cli([str(path)])
        self.assertEqual(code, 0)
        rows = parse_output(stdout)
        keys = [(module.parse_rfc3339(row["time"]), row["thing_id"], row["feature"]) for row in rows]
        self.assertEqual(keys, sorted(keys))
        self.assertEqual([row["thing_id"] for row in rows],
                         ["org.openegiz:oven-01", "org.openegiz:oven-01", "org.openegiz:oven-02"])


if __name__ == "__main__":
    unittest.main()
