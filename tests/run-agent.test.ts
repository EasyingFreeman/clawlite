import { describe, expect, it, vi } from "vitest";
import { FakeClock, ScriptedModel } from "../packages/core/src/fakes.ts";
import { runAgent } from "../packages/core/src/run-agent.ts";
import { InMemoryRunStore } from "../packages/core/src/store.ts";
import { assertValidTrace, diagnoseTrace } from "../packages/core/src/trace-doctor.ts";
import type { Tool } from "../packages/protocol/src/index.ts";
import { HarnessError } from "../packages/protocol/src/index.ts";
import {
  createAddTool,
  createMultiplyTool,
} from "../packages/tool-gateway/src/arithmetic.ts";
import { ToolRegistry } from "../packages/tool-gateway/src/registry.ts";
import { arithmeticScenario } from "../scenarios/arithmetic-happy-path.ts";

describe("runAgent", () => {
  it("completes a two-tool task", async () => {
    const result = await runAgent(arithmeticScenario());

    expect(result.status).toBe("succeeded");
    expect(result.output).toBe("20");
    expect(result.metrics.toolCalls).toBe(2);
    expect(result.events.map((event) => event.type)).toEqual([
      "run.started",
      "model.decision",
      "tool.started",
      "tool.completed",
      "checkpoint.saved",
      "model.decision",
      "tool.started",
      "tool.completed",
      "checkpoint.saved",
      "model.decision",
      "run.completed",
    ]);
    expect(() => assertValidTrace(result.events)).not.toThrow();
  });

  it("terminates when maxSteps is exhausted", async () => {
    const base = arithmeticScenario();
    const result = await runAgent({
      ...base,
      budget: { ...base.budget, maxSteps: 1 },
    });

    expect(result.status).toBe("failed");
    expect(result.error).toBe("budget_exceeded");
    expect(result.metrics.toolCalls).toBe(1);
    expect(() => assertValidTrace(result.events)).not.toThrow();
  });

  it("can return final after using the exact tool-call budget", async () => {
    const base = arithmeticScenario();
    const result = await runAgent({
      ...base,
      budget: { ...base.budget, maxToolCalls: 2 },
    });

    expect(result.status).toBe("succeeded");
    expect(result.output).toBe("20");
    expect(result.metrics.toolCalls).toBe(2);
  });

  it("does not call the next tool after abort", async () => {
    const controller = new AbortController();
    const multiply = createMultiplyTool();
    const multiplyExecute = vi.fn(multiply.execute);
    const abortingAdd: Tool<{ a: number; b: number }, number> = {
      name: "add",
      version: "1.0.0",
      effect: "read",
      validate(input) {
        return input as { a: number; b: number };
      },
      async execute() {
        controller.abort();
        controller.signal.throwIfAborted();
        return 5;
      },
    };
    const tools = new ToolRegistry()
      .register(abortingAdd)
      .register({ ...multiply, execute: multiplyExecute });
    const result = await runAgent({
      ...arithmeticScenario(),
      tools,
      signal: controller.signal,
    });

    expect(result.status).toBe("cancelled");
    expect(result.error).toBe("aborted");
    expect(multiplyExecute).not.toHaveBeenCalled();
    expect(result.events.some((event) => event.type === "tool.cancelled")).toBe(true);
    expect(() => assertValidTrace(result.events)).not.toThrow();
  });

  it("rejects a duplicate callId without executing twice", async () => {
    const execute = vi.fn(async ({ a, b }: { a: number; b: number }) => a + b);
    const add: Tool<{ a: number; b: number }, number> = {
      name: "add",
      version: "1.0.0",
      effect: "read",
      validate(input) {
        return input as { a: number; b: number };
      },
      execute,
    };
    const clock = new FakeClock();
    const result = await runAgent({
      runId: "duplicate-call-id",
      model: new ScriptedModel([
        { kind: "tool_call", callId: "c1", name: "add", args: { a: 2, b: 3 } },
        { kind: "tool_call", callId: "c1", name: "add", args: { a: 5, b: 4 } },
      ]),
      tools: new ToolRegistry().register(add),
      budget: {
        maxSteps: 4,
        maxModelCalls: 4,
        maxToolCalls: 4,
        maxWallTimeMs: 10_000,
      },
      signal: new AbortController().signal,
      clock,
      store: new InMemoryRunStore(clock),
    });

    expect(result.status).toBe("failed");
    expect(result.error).toBe("duplicate_call_id");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(() => assertValidTrace(result.events)).not.toThrow();
  });

  it("records a structured tool.failed event", async () => {
    const failingTool: Tool<{ value: number }, number> = {
      name: "fail",
      version: "1.0.0",
      effect: "read",
      validate(input) {
        return input as { value: number };
      },
      async execute() {
        throw new HarnessError("tool_failed", "Injected failure");
      },
    };
    const clock = new FakeClock();
    const result = await runAgent({
      runId: "tool-failure",
      model: new ScriptedModel([
        { kind: "tool_call", callId: "c1", name: "fail", args: { value: 1 } },
      ]),
      tools: new ToolRegistry().register(failingTool),
      budget: {
        maxSteps: 2,
        maxModelCalls: 2,
        maxToolCalls: 2,
        maxWallTimeMs: 10_000,
      },
      signal: new AbortController().signal,
      clock,
      store: new InMemoryRunStore(clock),
    });

    expect(result.status).toBe("failed");
    expect(result.error).toBe("tool_failed");
    expect(result.events.some((event) => event.type === "tool.failed")).toBe(true);
    expect(() => assertValidTrace(result.events)).not.toThrow();
  });

  it("records an unknown tool as a structured rejection", async () => {
    const clock = new FakeClock();
    const result = await runAgent({
      runId: "unknown-tool",
      model: new ScriptedModel([
        { kind: "tool_call", callId: "c1", name: "missing", args: {} },
      ]),
      tools: new ToolRegistry(),
      budget: {
        maxSteps: 2,
        maxModelCalls: 2,
        maxToolCalls: 2,
        maxWallTimeMs: 10_000,
      },
      signal: new AbortController().signal,
      clock,
      store: new InMemoryRunStore(clock),
    });

    expect(result.status).toBe("failed");
    expect(result.error).toBe("unknown_tool");
    expect(result.metrics.toolCalls).toBe(0);
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool.rejected",
        callId: "c1",
        name: "missing",
        error: "unknown_tool",
      }),
    );
    expect(() => assertValidTrace(result.events)).not.toThrow();
  });

  it("records invalid arguments without starting the tool", async () => {
    const clock = new FakeClock();
    const result = await runAgent({
      runId: "invalid-arguments",
      model: new ScriptedModel([
        {
          kind: "tool_call",
          callId: "c1",
          name: "add",
          args: { a: "2", b: 3 },
        },
      ]),
      tools: new ToolRegistry().register(createAddTool()),
      budget: {
        maxSteps: 2,
        maxModelCalls: 2,
        maxToolCalls: 2,
        maxWallTimeMs: 10_000,
      },
      signal: new AbortController().signal,
      clock,
      store: new InMemoryRunStore(clock),
    });

    expect(result.status).toBe("failed");
    expect(result.error).toBe("invalid_tool_arguments");
    expect(result.events.some((event) => event.type === "tool.started")).toBe(false);
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool.rejected",
        callId: "c1",
        name: "add",
        error: "invalid_tool_arguments",
      }),
    );
    expect(() => assertValidTrace(result.events)).not.toThrow();
  });

  it("lets the Store own sequence assignment and terminal protection", async () => {
    const store = new InMemoryRunStore(new FakeClock());
    await store.append("store-invariants", {
      type: "run.started",
      runId: "store-invariants",
    });
    await store.append("store-invariants", {
      type: "run.completed",
      status: "succeeded",
      output: "done",
    });

    await expect(
      store.append("store-invariants", {
        type: "model.decision",
        kind: "final",
      }),
    ).rejects.toMatchObject({ code: "store_invariant_violation" });
    const events = await store.read("store-invariants");
    expect(events.map((event) => event.sequence)).toEqual([1, 2]);
  });

  it("detects malformed traces", () => {
    const diagnosis = diagnoseTrace([]);
    expect(diagnosis.ok).toBe(false);
    expect(diagnosis.problems).toHaveLength(2);
  });
});
