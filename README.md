# ClawLite M0

ClawLite M0 is the smallest deterministic Agent Harness described by the Obsidian learning path in `Agent Harness 工程`.

It proves one loop:

```text
Fake Model -> add(2, 3) -> observation(5) -> multiply(5, 4) -> final(20)
```

## Commands

```bash
pnpm install
pnpm check
pnpm demo
pnpm trace:doctor
```

## Boundaries

- `packages/protocol`: decisions, versioned tool manifests, outcomes, events, errors, budgets, and ports.
- `packages/core`: deterministic loop, Fake Model, Store port, in-memory Store, and trace doctor.
- `packages/tool-gateway`: versioned registry, validation, canonical fingerprints, deadlines, outcome normalization, and arithmetic fixtures.
- `apps/cli`: one demo and one trace validation command.
- `scenarios`: reproducible fixtures.

## Explicit non-goals

M0 has no real model, network access, shell tool, database, UI, sandbox, memory, approval flow, or multi-agent execution. Those capabilities are intentionally deferred until the loop invariants are stable.
