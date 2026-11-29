#!/usr/bin/env python3
"""Convert an OpenEgiz v2.0.0 InfluxDB 2 ``--raw`` export into a CSV ready for TimescaleDB.

Usage:
    python3 scripts/migrate-influx-history.py INPUT.csv [INPUT2.csv ...] > telemetry.csv
    python3 scripts/migrate-influx-history.py - > telemetry.csv        # read from stdin

Input is the annotated-CSV output of

    influx query --raw 'from(bucket: "default") |> range(start: 0) |> filter(fn: (r) => r._measurement == "mqtt_consumer")'

and the output CSV has header

    time,thing_id,feature,parent,unit,value_num,value_str,value_bool

ready for:

    \\copy telemetry (time, thing_id, feature, parent, unit, value_num, value_str, value_bool) FROM STDIN WITH (FORMAT csv, HEADER true)

Mapping (v2.0.0 flattened Ditto features into fields):

- ``value_<feature>_properties_value`` -> feature ``<feature>`` (feature may itself contain
  underscores: strip the ``value_`` prefix and the ``_properties_value`` suffix).
- ``value_<feature>_properties_unit`` (string) is not a record; it is the ``unit`` for the
  record with the same (``_time``, ``thingId``, ``<feature>``). Units are applied only after
  all input files are read, because a unit may appear in a different block (or file) than the
  value it belongs to.
- ``value_<feature>_properties_timestamp`` is source metadata: skipped.
- any other ``value_<X>_properties_<P>`` -> feature ``<X>/<P>`` (split at the LAST occurrence
  of ``_properties_``).
- exactly ``value`` (single-property updates whose feature name was lost) and any field not
  starting with ``value_`` that contains ``_properties_`` are skipped as "unnamed".

Value typing comes from the block's ``_value`` #datatype:

- double/long/unsignedLong -> value_num (``str(float(x))``)
- boolean -> value_bool (``true``/``false``)
- string -> value_str

Other datatypes are skipped. Exactly one of value_num/value_str/value_bool is set per record;
the others are left empty, which ``\\copy`` imports as NULL.

Tags kept: ``thingId`` (required) and ``parent`` (optional). ``originator``, ``correlationId``
and ``idSimulationRun`` are ignored. ``time`` is written exactly as it appears in the export
(RFC3339), which PostgreSQL accepts for timestamptz.

Rows are sorted by (time, thing_id, feature). Empty parent/unit is written as an empty CSV
field. A summary is printed to stderr; the script exits 1 with a clear message on malformed
input (no header, missing ``_time``/``_value``/``_field``/``thingId`` column, missing
``#datatype``, or unreadable input).
"""

import argparse
import csv
import io
import re
import sys
from collections import Counter
from datetime import datetime, timezone

VALUE_SUFFIX = "_properties_value"
UNIT_SUFFIX = "_properties_unit"
TIMESTAMP_SUFFIX = "_properties_timestamp"

COLUMNS = ["time", "thing_id", "feature", "parent", "unit", "value_num", "value_str", "value_bool"]


class MalformedInput(Exception):
    """Raised for structural input problems; main() turns it into exit code 1."""


def split_blocks(text):
    """Split annotated CSV into blocks of parsed CSV records.

    Records are parsed over the whole text, so quoted values may contain
    newlines and commas. An empty record (a blank line) ends a block.
    """
    blocks = []
    current = []
    try:
        for record in csv.reader(io.StringIO(text)):
            if not record or all(not field.strip() for field in record):
                if current:
                    blocks.append(current)
                    current = []
                continue
            current.append(record)
    except csv.Error as exc:
        raise MalformedInput(f"unreadable CSV: {exc}") from exc
    if current:
        blocks.append(current)
    return blocks


def parse_rfc3339(raw):
    text = raw.strip()
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    parsed = datetime.fromisoformat(text)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def parse_blocks(text, source_name):
    blocks = []
    for block_no, raw_lines in enumerate(split_blocks(text), start=1):
        annotations = {}
        pending = []
        for record in raw_lines:
            if record[0].startswith("#"):
                annotations[record[0][1:]] = record[1:]
            else:
                pending.append(record)
        if not pending:
            raise MalformedInput(f"{source_name}: block {block_no}: no header")
        header_raw = pending[0]
        named = [(idx, name) for idx, name in enumerate(header_raw) if name.strip()]
        named_names = [name for _, name in named]
        name_set = set(named_names)
        # A block without a thingId column (a v2.0.0 message that was not a
        # Twin Event) is not fatal: its rows are skipped as missing-thing-id.
        for col in ("_time", "_value", "_field"):
            if col not in name_set:
                raise MalformedInput(f"{source_name}: block {block_no}: header is missing required column {col!r}")
        datatypes = annotations.get("datatype")
        if datatypes is None:
            raise MalformedInput(f"{source_name}: block {block_no}: missing #datatype annotation")
        if len(datatypes) == len(named_names):
            dt_by_name = dict(zip(named_names, datatypes))
        elif len(datatypes) == len(header_raw):
            dt_by_name = {name: datatypes[idx] for idx, name in enumerate(header_raw) if name.strip()}
        else:
            raise MalformedInput(
                f"{source_name}: block {block_no}: #datatype has {len(datatypes)} entries "
                f"for {len(named_names)} named columns"
            )
        rows = []
        for values in pending[1:]:
            if len(values) < len(header_raw):
                values = values + [""] * (len(header_raw) - len(values))
            rows.append(values)
        blocks.append(
            {
                "block_no": block_no,
                "named_idx": named,
                "dt_by_name": dt_by_name,
                "value_dtype": dt_by_name.get("_value", "").strip().lower(),
                "rows": rows,
            }
        )
    return blocks


def classify_field(field):
    """Return (kind, payload) where kind is:

    - 'unnamed': exactly `value`, or a non-value_ field containing `_properties_`
    - 'timestamp-metadata': value_<X>_properties_timestamp (skipped)
    - 'unit': value_<X>_properties_unit -> payload is feature X
    - 'value': value_<X>_properties_value -> payload is feature X
    - 'property': any other value_<X>_properties_<P> -> payload is "<X>/<P>"
    - 'other': anything else -> payload is a reason string
    """
    if field == "value":
        return "unnamed", None
    if not field.startswith("value_"):
        if "_properties_" in field:
            return "unnamed", None
        return "other", "field-not-value"
    rest = field[len("value_"):]
    if rest.endswith(UNIT_SUFFIX):
        return "unit", rest[: -len(UNIT_SUFFIX)]
    if rest.endswith(TIMESTAMP_SUFFIX):
        return "timestamp-metadata", None
    if rest.endswith(VALUE_SUFFIX):
        return "value", rest[: -len(VALUE_SUFFIX)]
    if "_properties_" in rest:
        x, _, p = rest.rpartition("_properties_")
        return "property", f"{x}/{p}" if x and p else ""
    return "other", "field-not-value"


def convert(sources):
    """sources: iterable of (source_name, text). Returns (records, stats)."""
    records = []
    units = {}
    unit_field_rows = 0
    unnamed = 0
    other = Counter()

    for source_name, text in sources:
        for block in parse_blocks(text, source_name):
            named_idx = block["named_idx"]
            value_dtype = block["value_dtype"]
            for values in block["rows"]:
                row_values = {name: (values[idx] if idx < len(values) else "") for idx, name in named_idx}
                if all(not v for v in row_values.values()):
                    other["empty-row"] += 1
                    continue
                thing_id = row_values.get("thingId", "").strip()
                if not thing_id:
                    other["missing-thing-id"] += 1
                    continue
                time_raw = row_values.get("_time", "").strip()
                if not time_raw:
                    other["missing-time"] += 1
                    continue
                try:
                    time_parsed = parse_rfc3339(time_raw)
                except ValueError:
                    other["bad-time"] += 1
                    continue
                field = row_values.get("_field", "").strip()
                if not field:
                    other["missing-field"] += 1
                    continue
                value_raw = row_values.get("_value", "")

                kind, payload = classify_field(field)
                if kind == "unnamed":
                    unnamed += 1
                    continue
                if kind == "timestamp-metadata":
                    other["source-metadata-timestamp"] += 1
                    continue
                if kind == "unit":
                    feature = payload
                    if not feature:
                        other["empty-feature"] += 1
                        continue
                    unit_value = value_raw.strip()
                    if not unit_value:
                        other["empty-unit"] += 1
                        continue
                    units[(time_raw, thing_id, feature)] = unit_value
                    unit_field_rows += 1
                    continue
                if kind == "other":
                    other[payload] += 1
                    continue
                # kind == 'value' or 'property': build a record
                feature = payload
                if not feature:
                    other["empty-feature"] += 1
                    continue
                # An empty string is a valid string value; for other types it
                # means the field is missing.
                if not value_raw.strip() and block["value_dtype"] != "string":
                    other["missing-value"] += 1
                    continue
                record = {
                    "time": time_raw,
                    "thing_id": thing_id,
                    "feature": feature,
                    "parent": row_values.get("parent", "").strip(),
                    "unit": "",
                    "value_num": "",
                    "value_str": None,
                    "value_bool": "",
                    "_parsed": time_parsed,
                }
                if value_dtype in ("double", "long", "unsignedlong"):
                    try:
                        record["value_num"] = str(float(value_raw))
                    except ValueError:
                        other["bad-number"] += 1
                        continue
                elif value_dtype == "boolean":
                    lowered = value_raw.strip().lower()
                    if lowered in ("true", "false"):
                        record["value_bool"] = lowered
                    else:
                        other["bad-bool"] += 1
                        continue
                elif value_dtype == "string":
                    record["value_str"] = value_raw
                else:
                    other[f"unknown-datatype-{value_dtype or 'unknown'}"] += 1
                    continue
                records.append(record)

    record_keys = {(r["time"], r["thing_id"], r["feature"]) for r in records}
    unit_fields_applied = 0
    for record in records:
        key = (record["time"], record["thing_id"], record["feature"])
        if key in units:
            record["unit"] = units[key]
            unit_fields_applied += 1
    unmatched_units = sum(1 for key in units if key not in record_keys)
    if unmatched_units:
        other["unit-without-value"] = unmatched_units

    records.sort(key=lambda r: (r["_parsed"], r["thing_id"], r["feature"]))
    for record in records:
        del record["_parsed"]

    stats = {
        "records_written": len(records),
        "unit_fields_applied": unit_fields_applied,
        "unit_field_rows": unit_field_rows,
        "unnamed": unnamed,
        "other": other,
    }
    return records, stats


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "inputs",
        nargs="+",
        metavar="INPUT",
        help="InfluxDB 2 annotated-CSV exports to convert ('-' for stdin)",
    )
    args = parser.parse_args(argv)

    sources = []
    for path in args.inputs:
        if path == "-":
            sources.append(("<stdin>", sys.stdin.read()))
            continue
        try:
            with open(path, "r", encoding="utf-8") as handle:
                sources.append((path, handle.read()))
        except OSError as exc:
            print(f"error: cannot read input {path!r}: {exc.strerror or exc}", file=sys.stderr)
            return 1

    try:
        records, stats = convert(sources)
    except MalformedInput as exc:
        print(f"error: malformed input: {exc}", file=sys.stderr)
        return 1

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="strict")
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(COLUMNS)
    for record in records:
        line = io.StringIO()
        csv.writer(line, lineterminator="").writerow(
            [record["time"], record["thing_id"], record["feature"], record["parent"],
             record["unit"], record["value_num"], record["value_str"] or "", record["value_bool"]])
        text = line.getvalue()
        if record["value_str"] == "":
            # In PostgreSQL CSV an unquoted empty field is NULL; a real empty
            # string must be written as "". value_str is the 7th column and
            # is empty here, so the row ends with ",,<value_bool>" -> ',"",'.
            head, _, tail = text.rpartition(",,")
            text = f'{head},"",{tail}'
        out.write(text + "\n")
    sys.stdout.write(out.getvalue())

    total_other = sum(stats["other"].values())
    reasons = ", ".join(f"{reason}: {count}" for reason, count in sorted(stats["other"].items()))
    print(f"records written: {stats['records_written']}", file=sys.stderr)
    print(f"unit fields applied: {stats['unit_fields_applied']}", file=sys.stderr)
    print(f"rows skipped as unnamed: {stats['unnamed']}", file=sys.stderr)
    print(f"rows skipped for other reasons: {total_other}" + (f" ({reasons})" if reasons else ""), file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
