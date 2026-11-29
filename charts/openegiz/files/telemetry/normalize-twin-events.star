# Normalizes Ditto Twin Events into Telemetry records (ADR-0009).
#
# Single source of truth for Docker Compose (mounted from this chart) and the
# Helm chart (ConfigMap via .Files.Get). Input: one metric per MQTT message
# from inputs.mqtt_consumer with data_format = "value" / data_type = "string",
# so the raw Twin Event JSON is in the "value" field. Output: one metric named
# "telemetry" per measured property, written to the `telemetry` hypertable:
#
#   tags:   thing_id, feature, parent (optional), unit (optional)
#   fields: exactly one of value_num (float), value_str (string),
#           value_bool (bool)
#   time:   the Twin Event's timestamp, or the receive time if it has none
#
# Feature naming (reversible): a property's JSON path below "properties" is
# appended to the feature ID with "/", except that a root-level "value" is
# the feature itself. So properties.value -> "F", properties.quality ->
# "F/quality", properties.value.x -> "F/value/x", properties.pos.x ->
# "F/pos/x". Ditto forbids "/" in feature IDs and JSON keys, so names never
# collide. The nearest "unit" string (the property's own, then an enclosing
# one) is the record's unit; when the event carries none (a merge patch that
# only sets the value), the unit comes from the Twin's current state, which
# the mosquitto-target connection adds to every event as
# extra.features.<feature>.properties.unit. "timestamp" at the properties root
# or beside a "value" is source metadata, not a measurement. NUL characters,
# which PostgreSQL text cannot store, are removed from strings.
#
# Events that do not touch features (attributes, policy, definition, deletes)
# and live messages/commands produce no records.

load("json.star", "json")
load("time.star", "time")
load("logging.star", "log")

MEASURED_ACTIONS = ["created", "modified", "merged"]
MAX_DEPTH = 8
MAX_NODES = 2000


def _parent(extra):
    attributes = extra.get("attributes")
    if type(attributes) != "dict":
        return None
    parents = attributes.get("_parents")
    if type(parents) == "string":
        return parents if parents else None
    if type(parents) == "list":
        names = [p for p in parents if type(p) == "string" and p]
        return ",".join(names) if names else None
    if type(parents) == "dict":
        names = sorted([k for k in parents.keys() if k])
        return ",".join(names) if names else None
    return None


def _twin_units(extra):
    units = {}
    features = extra.get("features")
    if type(features) != "dict":
        return units
    for feature, body in features.items():
        if type(body) != "dict" or type(body.get("properties")) != "dict":
            continue
        unit = body["properties"].get("unit")
        if type(unit) == "string" and unit:
            units[feature] = unit
    return units


def _features_from_path(path, value):
    """Return a {featureId: featureJson} map for the event path, or None."""
    # JSON Pointer (RFC 6901): Ditto escapes "~" as "~0" (and "/" as "~1").
    segments = [s.replace("~1", "/").replace("~0", "~") for s in path.split("/") if s]
    if len(segments) == 0:
        if type(value) != "dict":
            return None
        return value.get("features")
    if segments[0] != "features":
        return None
    if len(segments) == 1:
        return value
    feature = segments[1]
    if len(segments) == 2:
        return {feature: value}
    if segments[2] != "properties":
        # desiredProperties and definition are not Telemetry.
        return None
    nested = value
    for key in reversed(segments[3:]):
        nested = {key: nested}
    return {feature: {"properties": nested}}


def _clean(text):
    return text.replace("\x00", "")


def _record(base, feature, unit, value, ts):
    kind = type(value)
    if kind == "NoneType":
        return None
    m = Metric("telemetry")
    m.tags["thing_id"] = base["thing_id"]
    m.tags["feature"] = _clean(feature)
    if base["parent"]:
        m.tags["parent"] = _clean(base["parent"])
    if type(unit) == "string" and unit:
        m.tags["unit"] = _clean(unit)
    if kind == "bool":
        m.fields["value_bool"] = value
    elif kind == "int" or kind == "float":
        m.fields["value_num"] = float(value)
    elif kind == "string":
        m.fields["value_str"] = _clean(value)
    else:
        # Arrays keep their JSON text.
        m.fields["value_str"] = _clean(json.encode(value))
    m.time = ts
    return m


def _walk(base, feature, properties, ts):
    out = []
    # An explicit properties.unit applies to the value and, when there is no
    # value, to the sibling properties. The Twin's unit from extraFields only
    # stands in for a missing unit on properties.value itself, so it never
    # leaks onto other properties in a partial update.
    explicit_unit = properties.get("unit")
    if type(explicit_unit) != "string":
        explicit_unit = None
    root_unit = explicit_unit or base["units"].get(feature)

    # Starlark has no recursion or while: walk an explicit stack of
    # (feature name, JSON node, unit, depth, is properties root, in a value).
    # A unit applies to its sibling "value" subtree; on a node without
    # "value" it applies to all of that node's children.
    stack = [(feature, properties, root_unit, 0, True, False)]
    for _ in range(MAX_NODES):
        if not stack:
            break
        name, node, unit, depth, is_root, in_value = stack.pop()
        if type(node) != "dict":
            rec = _record(base, name, unit, node, ts)
            if rec:
                out.append(rec)
            continue
        own_unit = node.get("unit")
        if type(own_unit) != "string":
            own_unit = None
        if is_root:
            own_unit = unit
        has_value = "value" in node
        for key in sorted(node.keys()):
            if key == "unit" and type(node.get("unit")) == "string":
                continue
            if key == "timestamp" and (is_root or has_value):
                continue
            if depth >= MAX_DEPTH:
                log.warn("normalize-twin-events: %s %s/%s exceeds depth %d, skipped" % (base["thing_id"], name, key, MAX_DEPTH))
                continue
            if in_value:
                child_unit = own_unit or unit
            elif key == "value":
                child_unit = own_unit
            elif not has_value:
                child_unit = explicit_unit if is_root else own_unit
            else:
                child_unit = None
            scalar_value = is_root and key == "value" and type(node[key]) != "dict"
            child = name if scalar_value else name + "/" + key
            stack.append((child, node[key], child_unit, depth + 1, False, in_value or key == "value"))
    if stack:
        log.warn("normalize-twin-events: %s feature %s exceeds %d nodes, rest skipped" % (base["thing_id"], feature, MAX_NODES))
    return out


def apply(metric):
    raw = metric.fields.get("value")
    if type(raw) != "string" or not raw:
        return None
    event = json.decode(raw)
    if type(event) != "dict":
        return None
    topic = event.get("topic")
    if type(topic) != "string":
        return None
    parts = topic.split("/")
    # <namespace>/<name>/things/twin/events/<action>
    if len(parts) != 6 or parts[2] != "things" or parts[3] != "twin" or parts[4] != "events":
        return None
    if parts[5] not in MEASURED_ACTIONS:
        return None

    extra = event.get("extra")
    if type(extra) != "dict":
        extra = {}
    thing_id = extra.get("thingId")
    if type(thing_id) != "string" or not thing_id:
        thing_id = parts[0] + ":" + parts[1]

    path = event.get("path")
    if type(path) != "string":
        return None
    features = _features_from_path(path, event.get("value"))
    if type(features) != "dict":
        return None

    ts = metric.time
    stamp = event.get("timestamp")
    # Starlark cannot catch a parse error, which would drop the whole event:
    # only parse an ISO-8601 UTC instant as Ditto writes it.
    if type(stamp) == "string" and len(stamp) >= 20 and stamp[4] == "-" and stamp[10] == "T" and stamp.endswith("Z"):
        ts = time.parse_time(stamp, format = "2006-01-02T15:04:05.999999999Z07:00").unix_nano

    base = {"thing_id": thing_id, "parent": _parent(extra), "units": _twin_units(extra)}
    out = []
    for feature in sorted(features.keys()):
        body = features[feature]
        if type(body) != "dict":
            continue
        properties = body.get("properties")
        if type(properties) != "dict":
            continue
        out.extend(_walk(base, feature, properties, ts))
    return out
