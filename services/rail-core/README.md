# rail-core: pure domain logic

Scoring, identity resolution and Twin state projection for the rail wagon
digital twin. The domain modules carry no database, MQTT, HTTP, filesystem or
network code; transports live only in `rail_core/adapters/`. Everything over
validated observations is deterministic and clock-free.

The binding decisions are [ADR-0011](../../docs/adr/0011-rail-observations-vs-twin-state.md)
(observations are the source of truth, the Twin is a projection) and
[ADR-0015](../../docs/adr/0015-rail-twin-naming-and-access.md) (wagon numbering,
check digit, namespace). The wire formats are
`contracts/rail/observation-1.0.schema.json` and
`contracts/rail/wagon-twin-1.0.schema.json`.

## Layout

| Module | Responsibility |
|---|---|
| `rail_core/observation.py` | validate a raw payload and build a typed `Observation` |
| `rail_core/wagon_number.py` | OSJD check digit, `is_valid`, OCR claim normalisation, resolution |
| `rail_core/dedup.py` | dedup key and an in-memory windowed deduplicator |
| `rail_core/fusion.py` | evidence weight, presence score, identity votes |
| `rail_core/state.py` | status projection, conflict detection, Twin payload |
| `rail_core/explain.py` | factor breakdown behind the confidence value |
| `rail_core/pipeline.py` | ingest orchestration: store, resolve, assess, publish |
| `rail_core/ports.py` | `ObservationStore`, `ProjectionPublisher`, `Clock` protocols |
| `rail_core/adapters/` | psycopg 3 store, MQTT publisher, Twin bootstrap |
| `tests/` | unittest suites and an in-repo projection validator |

## Pipeline

`rail_core/pipeline.py` orchestrates one delivered observation and performs no
I/O of its own: the store, publisher and clock are injected through the
protocols in `rail_core/ports.py`. `ObservationPipeline.handle_observation(raw,
received_at)` runs a fixed sequence:

1. validate the payload with `load_observation`;
2. derive the dedup key with `dedup.dedup_key`;
3. store the observation, idempotent on that key;
4. resolve claimed and candidate numbers to eight-digit wagon numbers;
5. append identity links;
6. take the claimed wagon as the affected wagon;
7. load that wagon's 24 h window from the store;
8. assess the state with `state.assess_state`;
9. build the projection and publish it when the throttle allows.

Outcomes are `accepted`, `duplicate`, `invalid` and `stale_ingest`. An
observation older than 26 h relative to the injected `received_at` is stored and
linked, reported as `stale_ingest`, and never projected.

Throttling: at most one publish per wagon per two seconds of observation time,
unless the status changes, which always publishes. The comparison uses
`observed_at`, never the wall clock.

Process-local state, lost on restart: the throttle table (last published status
and observation time per wagon) and the projection version counter. After a
restart one extra publish per wagon may happen, and versions restart at 1, so a
Twin written before the restart carries a higher `projection_version` than a
rebuilt one until the counter catches up. Nothing else is cached: the
observation log is the source of truth and replay rebuilds every projection.

Adapters: `rail_core/adapters/postgres.py` (`psycopg[binary]`) writes
`rail.observation` and `rail.observation_link` using the schema column names;
`rail_core/adapters/mqtt.py` (`paho-mqtt`) publishes the six features as plain
JSON at QoS 1 and can create a missing Twin through the Extended API with
urllib. Both imports are optional. The PostGIS schema has no column for
`location.station_code` or `heading_deg`, so the Postgres adapter keeps them in
the open `attributes` jsonb under the reserved key `_rail_core_location` and
strips it again on load.

## Observation loading

`load_observation(payload)` enforces the required keys, enums, ranges, patterns
and timezone-aware instants of the observation contract. Unknown keys at every
typed level are rejected. The single exception is `evidence.attributes`, which
the contract defines as open; those keys are copied into
`Observation.evidence_attributes` and never interpreted by fusion.

A seven-digit claim is a stem. An eight-digit claim carries an OSJD control
digit and is accepted only when that digit matches. `wagon_number.resolved_number`
returns the seven-digit identity stem, or `None` for an invalid control digit.
Per ADR-0015 an invalid claim stays in the evidence and never becomes a Twin
identity.

## Scoring model

### Evidence weights

For one observation with age `a` at time `now`:

```
freshness     = clamp(exp(-a / 21600), 0, 1)          # 6 h time constant
consistency   = 1.0 default
                0.5 when the track contradicts the last known track
                    and the implied speed exceeds 160 km/h
                0.0 when the observation contradicts itself
identity_conf = subject.identity_confidence, or 0 when anonymous

w_presence = reliability * freshness * consistency
w_identity = w_presence * identity_conf
```

`reliability` comes from `source.reliability`; a missing value defaults to 0.5.
A missing `subject.identity_confidence` is 0.

Deviation from the brief, and the only one: the brief writes a single weight
`w = reliability * identity_confidence * freshness * consistency`. Presence
must include anonymous detections, and anonymous detections have
`identity_confidence = 0`, so applying the identity factor to presence would
erase them. The implementation therefore keeps two channels. `w_identity` is
exactly the brief's `w`; `w_presence` drops the identity factor. This split is
required for requirement 2 ("anonymous observations contribute to presence but
not to identity") to be satisfiable at all.

Internal inconsistency means a positive `speed_kmh` with no point, track,
chainage or station code. A track contradiction is judged by the distance
between the current fix and the last fixing observation divided by elapsed
time: chainage when both fixes carry it, otherwise point distance. A negative
age (a source clock ahead of `now`) is treated as fresh and clamped to 1.

### Presence

```
L = sum over observations with age <= 24 h of log(w_presence / (1 - w_presence))
L = clamp(L, -6, +6)
probability = 1 / (1 + exp(-L))
```

Weights are clamped to `[1e-9, 1 - 1e-9]` before the logarithm so the endpoints
stay finite. An observation at or beyond 24 h contributes nothing.

### Identity

```
V(n) = sum over observations of w_identity * candidate_confidence
identity_confidence = V(top) / (V(top) + V(second) + 0.25)
```

The constant 0.25 is prior mass for an unknown wagon, so one weak read cannot
reach certainty: a single 0.99/0.99/0.99 read yields about 0.80, not 0.99.

A candidate receives weight only when at least one observation in the window
carries a check-digit-valid claim for that same stem. This is how ADR-0015's
"a Twin is created only after the first number that validates" is enforced
without discarding the candidate lists that correct misreads. A validated
observation without a candidate list votes with
`subject.identity_confidence` as the candidate confidence.

Anonymous elimination rule: when the window contains exactly one distinct
candidate number and at least one anonymous observation, the anonymous
presence weight is added to that candidate at half weight:

```
V(n) += 0.5 * sum(w_presence of anonymous observations)
```

The identity `method` is derived from the source that contributed most to the
winning candidate: `cv -> number_ocr`, `rfid -> rfid`, `manual -> manual`,
`legacy -> legacy`, anything else `unknown`; a winner supported only by the
anonymous rule is `elimination`.

### Status projection

`state.assess_state(observations, now)` computes the state. Precedence:

1. `CONFLICT` when an open contradiction exists in the presence window.
2. `UNKNOWN` when there is no observation at all.
3. `STALE` when observations exist but the newest is older than 24 h.
4. `CONFIRMED` when identity confidence is at least 0.9, the best observation
   is younger than 900 s and its consistency is greater than 0.
5. `OBSERVED` when identity confidence is at least 0.4 and the newest
   observation is younger than 24 h.
6. `UNKNOWN` otherwise, for example presence with no resolved identity.

### Conflicts

A sensor conflict exists when two observations from different sources claim
different top candidates within 120 s at the same site, inside the 24 h
presence window. A site is: the same station code, or the same track within
250 m of chainage, or points within 250 m. Both observations are listed.

An identity collapse exists when the identity confidence computed from the
24 h window ending at `now - 3600` was at least 0.4, the confidence computed
from the recent hour is below 0.4, and identity-bearing reads keep arriving.
A recent hour that contains only anonymous reads is not a collapse, because
anonymous evidence does not contradict an identity. The recent observations
are listed, newest first, capped at 8.

Conflict records carry `source_id`, `claim` and `observed_at`. The projection's
`conflicts.properties.value` is the full count; `conflicts.properties.open`
carries at most 8 entries because that is the contract limit.

## Twin projection

`state.build_projection(assessment, wagon_number=...)` returns a dictionary
with exactly `policyId`, `attributes` and `features`, and the feature set
`status`, `position`, `identity`, `last_seen`, `confidence`, `conflicts`. No
other fields are invented.

- `wagon_number` is required because a stale projection has no live identity
  confidence; it is the stable seven-digit Twin identity.
- `position` is taken from the newest observation that carries a point. If no
  observation ever did, `fallback_point=(lat, lon)` is required.
- `last_seen` is the newest observation, even when stale. With no observation
  at all it is `now`.
- `confidence.value` is `presence_probability * identity_confidence`.
- `confidence.properties.factors` is the explainability breakdown: per
  observation reliability, freshness, consistency and weights, the presence
  log-odds and probability, the vote table, the prior mass and the conflict
  records.

The in-repo validator `tests/twin_validator.py` mirrors the contract's closed
objects and enums. When `jsonschema` is installed the test suite also runs the
real contract file.

## Invariants covered by tests

| Invariant | Test |
|---|---|
| invalid check digit never becomes the resolved number | `test_state.ConflictTests.test_invalid_check_digit_never_becomes_the_resolved_number`, `test_fusion.IdentityTests.test_invalid_claim_alone_produces_no_identity` |
| a duplicate `event_id` is dropped once and only once | `test_dedup.WindowedDeduplicatorTests.test_duplicate_is_dropped_once_and_only_once` |
| two sources with different numbers at one site inside 120 s produce a conflict listing both | `test_state.ConflictTests.test_two_sources_at_one_site_with_different_numbers_conflict` |
| one weak anonymous observation cannot confirm | `test_state.StatusProjectionTests.test_single_weak_anonymous_observation_cannot_confirm` |
| no observation for 25 h is `STALE`, not `OBSERVED` | `test_state.StatusProjectionTests.test_wagon_without_observation_for_25_hours_is_stale` |
| a clock-skewed observation weighs less than a fresh one, asserted numerically | `test_fusion.FreshnessTests.test_clock_skew_reduces_weight_with_an_exact_numeric_order` |
| the projection matches the Twin contract structure without `jsonschema` | `test_projection.ProjectionStructureTests.test_confirmed_projection_matches_the_contract` |
| recomputing twice from the same observations and `now` is byte-identical | `test_projection.DeterminismTests.test_recomputing_produces_byte_identical_output` |

## Running the tests

From the repository root:

```
python -m unittest discover -s services/rail-core/tests -v
```

Standard library only. Python 3.11 or newer. `jsonschema` is optional and only
adds the real-contract check. The adapters need `requirements.txt`
(`psycopg[binary]`, `paho-mqtt`) but the tests use fakes for both ports.

## Determinism

- No scoring function reads the wall clock; `now` is always an argument.
- Observations are sorted by `(observed_at, event_id)` before scoring, so
  delivery order does not change the result.
- Duplicate keys keep the earliest `(observed_at, event_id)`.
- All dictionaries that reach the payload are built in sorted order, and float
  values in factors are rounded to six decimals.
- `assess_state` rejects a naive `now`.

## Known limitations

- The check-digit gate means a wagon observed exclusively through misreads
  never resolves, even when the candidate stem is correct.
- Site co-location is a 250 m radius heuristic; a long platform can be split
  into several sites, and a dense yard can merge distinct sensors into one.
- A stale wagon keeps its number only in the Twin attributes: the identity
  feature is recomputed from the 24 h window and falls to confidence 0 once the
  window is empty.
