---
status: accepted
---

# Rail: fork and upstream policy

The rail project is developed on a fork (`erkevibe/openegiz`) with `openegiz-io/openegiz` configured as a fetch-only `upstream`. The platform is young: v2.0.0 was released days before this work started, the monorepo has three open issues and a single maintainer group, so upstream will keep moving and may change APIs that rail depends on.

## Decision

1. `origin` is the fork and accepts pushes; `upstream` has `pushurl=no_push` so a stray `git push` cannot fail against a repository we do not own.
2. Rail work happens on branches named `rail/<milestone>-<topic>`. `main` mirrors upstream and is only fast-forwarded.
3. Core changes are minimal and separable. Any edit to a file that exists upstream is done in its own commit with a `rail:` subject prefix, so it can be cherry-picked into an upstream pull request. Rail-only files live in new paths and never force a rewrite of upstream code.
4. Every upstream sync is a task with an explicit checklist: `git fetch upstream`, rebase the active rail branch, `make lint`, `make up`, `make smoke`, rail end-to-end scenario. A sync that breaks the rail scenario blocks further rail merges until fixed.
5. Numbering continues from `0010`; the rail ADRs use the same front matter, the same `Considered options` section and the same glossary terms.
6. Attribution stays intact: `NOTICE`, `LICENSES/Apache-2.0.txt` and the ERTIS/OpenTwins references are never removed. A rail attribution block is appended, not substituted.
7. Releases are tagged `rail-v<major>.<minor>` on top of a pinned upstream release tag, and the Compose and Helm overlays pin the same upstream image versions, per the upstream rule that both deployment definitions stay aligned.

## Consequences

- Upstream contributions cost extra review time but keep the diff small; the alternative — a deeply patched fork — makes every upstream release a merge project.
- Because `main` is upstream-only, rail builds always state the upstream commit they are based on in the image labels and in `CHANGELOG`.
- Divergence is measurable: a CI job reports the number of rail commits touching upstream-owned files. Growth in that number is a design smell.
