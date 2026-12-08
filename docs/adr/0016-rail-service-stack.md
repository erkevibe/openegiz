---
status: accepted
---

# Rail: Python for rail services, TypeScript stays platform-only

The platform is TypeScript (Extended API, Grafana plugins) with Go for the Identity Proxy backend and Starlark for Telegraf normalization. Rail brings computer vision, signal processing and research code, all of which live in the Python ecosystem. A second language in the repository is a real cost: two toolchains in CI, two dependency policies, two styles of testing.

## Decision

1. Rail domain services are Python 3.11+ with type hints and `unittest`: `rail-core` (ingestion, fusion, projection), `rail-api` (HTTP commands), `rail-geo` loaders, `rail-cv`, `rail-fingerprint`.
2. The platform side stays as it is: TypeScript for `rail-map` and the app pages, because they must build inside the existing Grafana plugin bundle, and Go only where Grafana forces it (the Identity Proxy already exists).
3. Cross-language contracts are the files in `contracts/rail/`. A Python service never imports TypeScript and vice versa; the only shared artefacts are JSON Schema, AsyncAPI and OpenAPI documents plus the MQTT topics they define.
4. Runtime dependencies are pinned per service (`requirements.txt`) and built into images that carry a `rail-` prefix. No rail Python package is installed into platform containers.
5. Tests that cross the boundary are contract tests: validate a produced payload against the schema, and validate that a mocked HTTP or MQTT call matches the documented shape. They run in CI without either service being up.

## Considered options

- **Everything in TypeScript**: rejected because the CV and research tracks would pull the whole Python ML stack in through child processes or a second runtime anyway, and the domain model is easier to test in Python where the numeric work happens.
- **Everything in Go**: rejected for the same reason plus slower iteration on numeric code; it remains the right choice for the small, security-sensitive proxy.
- **A shared protobuf/gRPC contract instead of JSON**: deferred. JSON Schema is enough for the event rates involved, and gRPC would add code generation to both toolchains before the message shapes have settled.

## Consequences

- CI gains a Python job with a pinned interpreter; the repository now needs a Python version policy in addition to the Node and Go ones already implied by the platform.
- Reviewers must watch for Python code creeping into platform paths and for TypeScript re-implementations of domain rules that belong in `rail-core`.
- Contract drift is the main risk: a schema change must land together with both sides' tests, or the two languages will diverge silently.
