# ClawLite

ClawLite is a small, deterministic Agent Harness built alongside an Obsidian learning path. The repository is intentionally narrow: it tests runtime contracts before adding a real model or tools that can change the host system.

The current scenario runs this loop entirely offline:

```text
Scripted Model -> add(2, 3) -> inline result(5)
               -> multiply(5, 4) -> inline result(20)
               -> final("20")
```

The same loop also exercises event ordering, budgets, cancellation, versioned tool resolution, argument validation, pre-execution governance, timeouts, result redaction, and size-bounded observations.

## Current status

ClawLite currently provides:

- A deterministic Agent Loop driven by a scripted model and fake clock.
- Run budgets for steps, model calls, tool calls, and wall time.
- A Store port that owns event sequence numbers, timestamps, terminal-state protection, and checkpoint commits.
- Versioned checkpoint state containing model observations, completed call IDs, and run metrics.
- `load(runId)` snapshots containing the complete event stream and latest checkpoint.
- A versioned Tool Registry with explicit handling for missing, ambiguous, and duplicate versions.
- Canonical tool-call fingerprints derived from the tool id, version, and JSON arguments.
- Structured tool outcomes for timeout, cancellation, invalid arguments, and internal failure.
- Explicit Policy, Approval, and Sandbox ports between validation and execution.
- Deny-all adapters for every governance port, with no permissive constructor defaults.
- Pre-execution rejection codes for policy, approval, and sandbox decisions.
- A result boundary that validates JSON, redacts known credential shapes, and measures the redacted payload in UTF-8 bytes.
- Inline envelopes for results within `maxResultBytes`.
- Artifact references for oversized results, backed by an in-memory ArtifactStore in the current scenario.
- A trace doctor that checks the event stream after a run.

There are 33 automated tests. They run without network access or production credentials.

## What a checkpoint contains

```text
RunCheckpoint
  -> schemaVersion
  -> committedSequence
  -> observations
  -> completedCallIds
  -> metrics
```

The Store accepts a checkpoint only immediately after `tool.completed`. It verifies that observations and completed call IDs agree with committed tool results, then writes `checkpoint.saved` and the state together. Direct checkpoint events through `append` are rejected. `load(runId)` returns deep-cloned snapshots so callers cannot mutate stored history.

Loading is not resuming. The current Runtime always starts a new run and does not yet restore its loop from a checkpoint.

## How a tool call becomes executable

```text
Model proposal
  -> version resolution and argument validation
  -> Policy: allow, deny, or require approval
  -> Approval when required
  -> Sandbox preparation
  -> tool.started
  -> SandboxSession.execute
```

`tool.started` is emitted only after all required governance decisions succeed. A rejected call records its fingerprint and does not increment the tool-call metric. Approved calls carry the approval id into the start event.

The arithmetic demo uses an exact allowlist and a deterministic in-process execution fixture. That fixture keeps offline tests reproducible, but it does not provide process, filesystem, or network isolation. The reusable adapters in the Tool Gateway are deny-all.

## How a tool result crosses the boundary

```text
Tool implementation
  -> JSON validation
  -> ResultRedactor
  -> canonical JSON and byte count
  -> inline result OR ArtifactStore write
  -> tool.completed event
  -> model observation
```

Redaction happens before the size check and before data reaches either the event log or the model observation. If a result is too large, those consumers receive an `ArtifactReference` instead of the payload.

This is a contract test, not a complete data-loss prevention system. The built-in redactor covers selected sensitive field names and credential-like strings. It does not replace policy checks, sandboxing, access control, or a production secret scanner.

## Repository layout

| Path | Responsibility |
|---|---|
| `packages/protocol` | Shared decisions, manifests, outcomes, result envelopes, events, errors, budgets, and ports |
| `packages/core` | Agent Loop, scripted model, checkpoint-aware Store port, in-memory Store, and trace doctor |
| `packages/tool-gateway` | Versioned registry, governance ports, validation, fingerprints, deadlines, cancellation, result boundary, and arithmetic fixtures |
| `apps/cli` | Demo and trace validation commands |
| `scenarios` | Reproducible runtime fixtures |
| `tests` | Contract, failure-injection, and end-to-end tests |
| `docs/adr` | Architecture decisions and their validation evidence |

## Run it locally

The repository uses the pnpm version declared in `package.json`.

```bash
pnpm install
pnpm check
pnpm demo
pnpm trace:doctor
```

`pnpm check` runs TypeScript checking, ESLint, and the full Vitest suite. `pnpm demo` prints the complete 11-event arithmetic trace. `pnpm trace:doctor` exits after validating the scenario trace.

## Contracts worth preserving

- The model proposes actions. It does not execute tools directly.
- The Runtime never infers tool state from exception text.
- Tool versions are resolved explicitly when more than one version exists.
- Equivalent JSON arguments produce the same fingerprint.
- A tool implementation cannot run before policy, approval, and sandbox preparation succeed.
- Missing, thrown, or malformed governance decisions fail closed.
- Events and observations contain the same bounded, redacted result envelope.
- Timeout retryability and side-effect safety remain separate decisions.
- The Store, not the Runtime, assigns event ordering metadata.
- The Store accepts checkpoints only at a completed tool-result boundary.
- `load(runId)` returns an isolated snapshot rather than mutable Store state.

## Deliberate omissions

ClawLite does not yet include a real model, Shell execution, filesystem tools, SQLite, durable artifacts, production policy rules, an approval interface, a production sandbox, memory, a user interface, or multi-agent execution.

These omissions are part of the build order. The next slice adds session lease and fencing-token contracts. SQLite, restart recovery, and duplicate-delivery protection remain separate later slices. Tools with real side effects still wait for durable state and a production sandbox.

## Architecture decisions

- [ADR-001: deterministic Fake Model](docs/adr/0001-m0-deterministic-loop.md)
- [ADR-002: Store-owned event ordering](docs/adr/0002-store-owned-event-ordering.md)
- [ADR-003: versioned Tool Gateway contracts](docs/adr/0003-versioned-tool-gateway-contracts.md)
- [ADR-004: bounded and redacted tool results](docs/adr/0004-bounded-redacted-tool-results.md)
- [ADR-005: default-deny governance ports](docs/adr/0005-default-deny-governance-ports.md)
- [ADR-006: checkpoint state and load snapshots](docs/adr/0006-checkpoint-state-and-load.md)

Implementation progress and continuation notes are tracked in [GitHub Issue #2](https://github.com/EasyingFreeman/clawlite/issues/2). Development uses stacked draft pull requests so each contract change can be reviewed on top of its direct dependency.
