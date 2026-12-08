# Example Rail

*Русская версия: [README.ru.md](README.ru.md)*

A synthetic wagon network near Almaty and a simulator that turns wagon movement into canonical rail observations. This is the ingest side of the rail project: the simulator publishes evidence, not Twin state, so `rail-core` can normalize, fuse and project it.

```text
network.geojson (2 stations, 1 yard, 4 track segments, 1.99 km)
        │
simulator.py ──cv / rfid / weight──▶ rail/obs/{source_type}/{source_id}
        │                                   │
        └──jsonl file (offline replay)      └──rail-core (out of scope here)
```

## Run it

Python 3.10 or newer. From this directory:

```bash
python checkdigit.py
python simulator.py --mode jsonl --out observations.jsonl --seed 42 --wagon-count 40 --duration-s 600
```

`--mode jsonl` writes one observation per line and needs no broker. Inspect the result:

```bash
python -c "import json,sys; [print(json.dumps(json.loads(l)['subject'], ensure_ascii=False)) for l in list(open('observations.jsonl'))[:5]]"
```

To publish to MQTT, install the one optional dependency and point the simulator at the Dev Profile broker:

```bash
python -m pip install -r requirements.txt
python simulator.py --mode mqtt --mqtt-host 127.0.0.1 --mqtt-port 1883 --seed 42
```

The broker is part of the main compose stack, so `make up` must have run at least once. The simulator uses QoS 1 and topic `rail/obs/{source_type}/{source_id}`, as defined in `contracts/rail/asyncapi.yaml`. It does not talk to Ditto or PostgreSQL.

## What the scenario demonstrates

The fixture has two stations (`ST-ALM-A`, `ST-ALM-B`) and one yard (`YD-ALM-01`) on four track segments between 43.20 N and 43.21 N. Forty wagons with valid OSJD numbers move along it, stop at stations and the yard, and change direction at the ends. Six sources observe them:

| Source | Type | Chainage, m | Behaviour |
|---|---|---|---|
| `cam-alm-a-01` | cv | 35 | OCR of the wagon number, 18 percent of reads corrupt one digit |
| `cam-alm-b-01` | cv | 1560 | OCR of the wagon number, same misread rate |
| `cam-yard-01` | cv | 1850 | OCR in the yard, clock is 37 s ahead of the true time |
| `rfid-alm-a-01` | rfid | 120 | Direct tag read, reliability 0.99 |
| `rfid-alm-b-01` | rfid | 1620 | Tag read, clock is 9 s behind, 3 percent corrupted reads |
| `scale-yard-01` | weight | 1750 | Axle loads and gross weight; identifies only registered wagons |

What the stream contains:

- `subject.claimed_number`, `check_digit_valid` and `candidates` with confidences below 1, including misreads where the check digit is wrong.
- anonymous weight detections for wagons outside the registry, which carry mass and position but no number.
- phantom CV detections at about 2 percent of camera events.
- `observed_at` skewed relative to `provenance.received_at` for the three sources with a bad clock, and `clock_quality` set accordingly.
- duplicate deliveries with the same `event_id` at about 1 percent, and out-of-order deliveries at about 5 percent.
- per-source `sequence` numbers and evidence references (image key plus sha256, raw payload key, axle loads).

`candidates[].number` carries the seven-digit stem, as the contract requires; the control digit is recomputed by the consumer. A valid read of `12345674` therefore appears as `claimed_number: "12345674"` with candidate `"1234567"`.

A fixed seed makes the run reproducible: the same `--seed` and options produce byte-identical output, including UUIDs. Delivery noise is applied after generation, so duplicates and reordering do not change the observation content.

## Noise knobs

The constants are at the top of `simulator.py`; the source table, including chainage, reliability and clock skew, is `SENSORS`.

| Knob | Default | Effect |
|---|---|---|
| `--seed` | 42 | Scenario, IDs and delivery noise |
| `--wagon-count` | 40 | Fleet size |
| `--duration-s` | 600 | Simulated seconds, generated as fast as the machine allows |
| `--rate` | 20 | Cap on observations per simulated second; excess detections are dropped and logged |
| `CV_MISREAD_RATE` | 0.18 | Share of camera reads with a corrupted digit |
| `CV_FALSE_POSITIVE_RATE` | 0.02 | Phantom camera detections at each crossing |
| `RFID_MISREAD_RATE` | 0.03 | Corrupted RFID reads, which also produce invalid check digits |
| `DUPLICATE_RATE` | 0.01 | Messages republished with the same `event_id` |
| `REORDER_RATE` | 0.05 | Messages delivered up to three positions late |
| registered share | 0.65 | Wagons the scale can name; the rest become anonymous detections |
| `SENSORS[].skew_s` | 0, 0, 37, 0, -9, 2 | Clock offset per source |

## Validation

Every generated message is checked before it is written or published. `validate_observation` mirrors `contracts/rail/observation-1.0.schema.json`: required keys, forbidden extra keys, enums, ranges, patterns and date-times. When the `jsonschema` package happens to be installed, the real schema is applied on top; without it the in-repo checks run alone. Both paths were exercised on the reference run, and `twins.json` was checked against `contracts/rail/wagon-twin-1.0.schema.json`.

## Twins

`twins.json` holds three example projected wagons in the shape `rail-core` writes: `policyId: rail:basic_policy`, `attributes.wagon_number` (seven digits), and the six features `status`, `position`, `identity`, `last_seen`, `confidence`, `conflicts`. The numbers are valid per `checkdigit.py`. The file is a fixture, not the simulator's output: nothing here writes to Ditto.

## Files

| File | Purpose |
|---|---|
| `network.geojson` | Track, station and yard fixture with `track_id` and `length_m` |
| `checkdigit.py` | OSJD check digit, `is_valid` and `make_check_digit`, with a self-test |
| `simulator.py` | Fleet, sources, observation builder, delivery noise, jsonl and MQTT transports |
| `twins.json` | Three example wagon Twin projections |
| `requirements.txt` | Optional MQTT client dependency |

## What it deliberately leaves out

There is no real-time pacing: `--duration-s` is simulated time and the whole run is generated as fast as the machine allows. Wagons move alone, not as coupled trains, and there is no GNSS, DAS, X-ray or manual input. Axle loads are static per wagon. The MQTT transport has no TLS or authentication; both are broker configuration. The simulator emits observations only, so the Twin projection, deduplication and fusion are exercised elsewhere. There is no compose service or `make` target for this example; it runs from this directory by hand.
