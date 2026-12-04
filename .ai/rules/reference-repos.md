# Rule: Reference Repos
<!-- version: 3.0.0 -->
<!-- last-updated: 2026-12-04 -->

Reference repos are a shared research library, read through `.refs/`. They are never committed and must never
influence the shipped codebase directly.

`.refs/` is normally a **link to a central sources folder** that several projects share (e.g. `.refs` →
`../../sources`), so each reference is cloned once on a machine, with its own `index.yml`. A plain `.refs/` folder
with clones inside still works.

## The contract

| MUST | MUST NOT |
|------|----------|
| Read every `.refs/*/index.yml` before starting any plan | Commit `.refs` (it's gitignored, as a link or a folder) |
| Keep an `index.yml` per repo describing every subfolder | Copy files from `.refs/` into `src/` |
| Use tool calls (Read, grep) to read inside repos during research | Delete reference repos after research |
| Cite `<repo>/<path>:<line>` in plan docs for every borrowed pattern | Treat any reference repo as a dependency |
| Add new references to the central folder and its list, not into this repo | Reference `.refs/` absolute paths in docs |

## Before every plan

Read every index file; new references show up here without editing this rule:

```bash
for f in .refs/*/index.yml; do echo "== $f"; cat "$f"; done
```

## Adding a new reference repo

```bash
# Clone once into the central sources folder that .refs links to
git clone <url> .refs/<name>          # same as cloning into the central folder itself

# Write .refs/<name>/index.yml describing every subfolder
# (schema: name, url, brief, folders, optional files — copy from any existing index.yml)
```

Then add the repo to the owner's central list of references (what it is for, which projects use it). No change to
this rule or to the briefs is needed: the "Before every plan" loop picks it up.

## Researching inside a repo

```bash
# Read files directly — tool calls are allowed
cat .refs/<name>/src/core/agent-loop.ts

# Grep for patterns
grep -r "async function\*" .refs/<name>/src/
```

## Citing reference research

When a reference repo informs a design decision, cite the **repo-relative path and line number** in the plan or
feature doc. Use the form:

> `open-multi-agent/src/task/index.ts:87` — topological sort with cycle detection;
> adapted the same algorithm for our DAG executor.

Never use the `.refs/` absolute filesystem path in docs or plans.

## Why

agentfactory-harness is a novel, independent project. Reference repos answer "how does the community solve this?"
without creating coupling. One central library means every project on the machine shares the same clones and the
same list, the library grows over time, and every planning session can benefit from it. Keeping it in `.refs` and
out of git keeps the boundary explicit.
