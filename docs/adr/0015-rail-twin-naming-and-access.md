---
status: accepted
---

# Rail: Twin naming, access and the wagon identity model

Rail Twins have to sit next to existing industrial Twins in one Ditto, one search index and one Policy system. Names must be stable for the lifetime of a wagon, must not encode mutable facts, and must let Policies separate access by role, polygon and operator.

## Decision

### Namespace and identifiers

Rail objects live under `org.openegiz.rail:` in the Twin ID's namespace position, matching the `org.openegiz.<project>:` pattern already used by the reference examples.

| Object | Twin ID | Stable key |
|---|---|---|
| Wagon | `org.openegiz.rail:wagon-<number>` | Eight-digit wagon number including the OSJD control digit, leading zeros preserved |
| Sensor | `org.openegiz.rail:sensor-<source_id>` | deployment-assigned source ID, never a hostname |
| Track | `org.openegiz.rail:track-<network_code>` | network code from the topology import |
| Station | `org.openegiz.rail:station-<code>` | official station code |

The wagon number is the identity anchor because it is the only identifier every source can produce. Owner, operator, depot and position are mutable and live in attributes or features, never in the ID.

### Number validity

A wagon number is eight digits: a seven-digit body plus a control digit computed by the OSJD method. The eight-digit number, not the seven-digit stem, is the identity, because it is what is stencilled on the wagon and what КТЖ systems exchange. Ingestion validates the control digit before it treats a claim as a number:

- invalid check digit → the claim is kept as `claimed_number` in the evidence, never in the ID;
- a number outside the assigned ranges is flagged but not rejected, because the range tables change;
- a wagon Twin is created only after the first number that validates, or by manual confirmation for a wagon with a damaged marking.

### Twin features

The projection keeps the Twin small and stable. Features are `status`, `position`, `identity`, `last_seen`, `conflicts`, `fingerprint`. Each carries `value` plus, where relevant, `unit` and `properties.confidence`. Nothing in the Twin is an array of history; history stays in the rail store per [ADR-0011](0011-rail-observations-vs-twin-state.md). Feature names avoid `/`, which Ditto forbids.

### Access

- The projection writer is a dedicated service subject (`nginx:ditto` in shared mode, a client-credentials service account in OIDC mode) with WRITE on `thing:/` for the rail namespace only.
- Operators receive `READ` through `oidc:group:rail-viewers`, `READ/WRITE` on state through `oidc:group:rail-dispatchers`, and polygon-scoped Policies `rail:polygon-<code>` grant READ on the wagons whose `attributes.polygon` matches.
- Evidence (images, raw frames) is not in Ditto. `rail-api` checks the same group membership before serving a media reference, so a Policy mistake cannot leak a camera frame.

## Considered options

- **`kz.ktz.rail:` namespace**: rejected — the platform, not the customer, owns the naming scheme, and a future second operator would need a second namespace. КТЖ appears in attributes and Policies instead.
- **Wagon ID derived from a hash of the physical fingerprint**: rejected as the primary key — not every wagon has a registered fingerprint yet, and operators need to read the number off the ID.
- **One Twin per observation**: rejected; it would recreate the scaling problem [ADR-0011](0011-rail-observations-vs-twin-state.md) removes.

## Consequences

- A mistyped number creates a wrong Twin. Mitigation: manual merges are observations, and a merge operation must be auditable and reversible.
- Renumbering a wagon (rare but real) means a new Twin plus an alias attribute, not an ID change.
- Policies grow with the number of polygons; they are generated from the topology import, not written by hand.
