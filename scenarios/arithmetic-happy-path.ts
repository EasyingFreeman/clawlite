import { FakeClock, ScriptedModel } from "../packages/core/src/fakes.ts";
import type { PreparedRun } from "../packages/core/src/run-agent.ts";
import { InMemoryRunStore } from "../packages/core/src/store.ts";
import { ToolGateway } from "../packages/tool-gateway/src/gateway.ts";
import {
  createAddTool,
  createMultiplyTool,
} from "../packages/tool-gateway/src/arithmetic.ts";
import { ToolRegistry } from "../packages/tool-gateway/src/registry.ts";
import {
  InMemoryArtifactStore,
  JsonResultRedactor,
} from "../packages/tool-gateway/src/result-boundary.ts";
import { createDeterministicTestGovernance } from "./deterministic-test-governance.ts";

export function arithmeticScenario(
  overrides: Partial<Pick<PreparedRun, "budget" | "signal">> = {},
): PreparedRun {
  const registry = new ToolRegistry()
    .register(createAddTool())
    .register(createMultiplyTool());
  const clock = new FakeClock();
  return {
    runId: "arithmetic-happy-path",
    model: new ScriptedModel([
      { kind: "tool_call", callId: "c1", name: "add", args: { a: 2, b: 3 } },
      { kind: "tool_call", callId: "c2", name: "multiply", args: { a: 5, b: 4 } },
      { kind: "final", text: "20" },
    ]),
    toolGateway: new ToolGateway(registry, {
      artifactStore: new InMemoryArtifactStore(),
      redactor: new JsonResultRedactor(),
      ...createDeterministicTestGovernance([
        { id: "add", version: "1.0.0" },
        { id: "multiply", version: "1.0.0" },
      ]),
    }),
    budget: {
      maxSteps: 8,
      maxModelCalls: 8,
      maxToolCalls: 4,
      maxWallTimeMs: 10_000,
    },
    signal: new AbortController().signal,
    clock,
    store: new InMemoryRunStore(clock),
    ...overrides,
  };
}
