import { describe, expect, it, vi } from "vitest";
import { FakeClock, ScriptedModel } from "../packages/core/src/fakes.ts";
import type { PreparedRun } from "../packages/core/src/run-agent.ts";
import { runAgent } from "../packages/core/src/run-agent.ts";
import { InMemoryRunStore } from "../packages/core/src/store.ts";
import type { RunCheckpointState } from "../packages/core/src/store.ts";
import { assertValidTrace, diagnoseTrace } from "../packages/core/src/trace-doctor.ts";
import type {
  ModelDecision,
  ToolContext,
  ToolDefinition,
  ToolManifest,
  ToolOutcome,
} from "../packages/protocol/src/index.ts";
import { HarnessError } from "../packages/protocol/src/index.ts";
import {
  createAddTool,
  createMultiplyTool,
} from "../packages/tool-gateway/src/arithmetic.ts";
import { ToolGateway } from "../packages/tool-gateway/src/gateway.ts";
import type {
  ToolGatewayDependencies,
  ToolProposal,
} from "../packages/tool-gateway/src/gateway.ts";
import {
  DenyAllApproval,
  DenyAllPolicy,
  DenyAllSandbox,
} from "../packages/tool-gateway/src/governance.ts";
import { ToolRegistry } from "../packages/tool-gateway/src/registry.ts";
import {
  InMemoryArtifactStore,
  JsonResultRedactor,
} from "../packages/tool-gateway/src/result-boundary.ts";
import type {
  ArtifactStore,
  ResultRedactor,
} from "../packages/tool-gateway/src/result-boundary.ts";
import { arithmeticScenario } from "../scenarios/arithmetic-happy-path.ts";
import { createDeterministicTestGovernance } from "../scenarios/deterministic-test-governance.ts";

type GovernanceDependencies = Pick<
  ToolGatewayDependencies,
  "policy" | "approval" | "sandbox"
>;

function manifest(
  id: string,
  overrides: Partial<ToolManifest> = {},
): ToolManifest {
  return {
    id,
    version: "1.0.0",
    description: `Test tool ${id}`,
    inputSchema: { type: "object" },
    effect: "read",
    risk: "low",
    idempotency: "intrinsic",
    capabilities: [],
    timeoutMs: 1_000,
    maxResultBytes: 1_024,
    supportsCancellation: true,
    replay: "recordable",
    ...overrides,
  };
}

function gatewayWithBoundary(
  definitions: readonly ToolDefinition[],
  artifactStore: ArtifactStore = new InMemoryArtifactStore(),
  redactor: ResultRedactor = new JsonResultRedactor(),
  governance: GovernanceDependencies = createDeterministicTestGovernance(
    definitions.map((definition) => definition.manifest),
  ),
): ToolGateway {
  const registry = new ToolRegistry();
  for (const definition of definitions) {
    registry.register(definition);
  }
  return new ToolGateway(registry, {
    artifactStore,
    redactor,
    ...governance,
  });
}

function gateway(...definitions: ToolDefinition[]): ToolGateway {
  return gatewayWithBoundary(definitions);
}

async function executeTool(
  toolGateway: ToolGateway,
  proposal: ToolProposal,
  context: ToolContext,
): Promise<ToolOutcome> {
  const prepared = toolGateway.prepare(proposal);
  const authorization = await toolGateway.authorize(prepared, context);
  if (!authorization.ok) {
    throw new Error(`Expected authorization; received ${authorization.code}`);
  }
  return toolGateway.execute(authorization.call, context);
}

function preparedRun(
  runId: string,
  script: readonly ModelDecision[],
  toolGateway: ToolGateway,
  signal = new AbortController().signal,
): PreparedRun {
  const clock = new FakeClock();
  return {
    runId,
    model: new ScriptedModel(script),
    toolGateway,
    budget: {
      maxSteps: 8,
      maxModelCalls: 8,
      maxToolCalls: 8,
      maxWallTimeMs: 10_000,
    },
    signal,
    clock,
    store: new InMemoryRunStore(clock),
  };
}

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
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool.started",
        name: "add",
        version: "1.0.0",
        fingerprint: expect.stringMatching(/^sha256:/),
      }),
    );
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool.completed",
        name: "add",
        result: { kind: "inline", value: 5 },
      }),
    );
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
    const multiplyExecute = vi.fn(multiply.implementation.execute);
    const abortingAdd: ToolDefinition<{ a: number; b: number }, number> = {
      manifest: createAddTool().manifest,
      implementation: {
        validate(input) {
          return input as { a: number; b: number };
        },
        async execute(_input, context) {
          controller.abort();
          context.signal.throwIfAborted();
          return 5;
        },
      },
    };
    const toolGateway = gateway(abortingAdd, {
      manifest: multiply.manifest,
      implementation: {
        ...multiply.implementation,
        execute: multiplyExecute,
      },
    });
    const result = await runAgent({
      ...arithmeticScenario(),
      toolGateway,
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
    const add: ToolDefinition<{ a: number; b: number }, number> = {
      manifest: manifest("add"),
      implementation: {
        validate(input) {
          return input as { a: number; b: number };
        },
        execute,
      },
    };
    const result = await runAgent(
      preparedRun(
        "duplicate-call-id",
        [
          { kind: "tool_call", callId: "c1", name: "add", args: { a: 2, b: 3 } },
          { kind: "tool_call", callId: "c1", name: "add", args: { a: 5, b: 4 } },
        ],
        gateway(add),
      ),
    );

    expect(result.status).toBe("failed");
    expect(result.error).toBe("duplicate_call_id");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(() => assertValidTrace(result.events)).not.toThrow();
  });

  it("normalizes a thrown tool error into tool.failed", async () => {
    const failingTool: ToolDefinition<{ value: number }, number> = {
      manifest: manifest("fail"),
      implementation: {
        validate(input) {
          return input as { value: number };
        },
        async execute() {
          throw new HarnessError("tool_failed", "Injected failure");
        },
      },
    };
    const result = await runAgent(
      preparedRun(
        "tool-failure",
        [{ kind: "tool_call", callId: "c1", name: "fail", args: { value: 1 } }],
        gateway(failingTool),
      ),
    );

    expect(result.status).toBe("failed");
    expect(result.error).toBe("tool_failed");
    expect(result.events.some((event) => event.type === "tool.failed")).toBe(true);
    expect(() => assertValidTrace(result.events)).not.toThrow();
  });

  it("records an unknown tool as a structured rejection", async () => {
    const result = await runAgent(
      preparedRun(
        "unknown-tool",
        [{ kind: "tool_call", callId: "c1", name: "missing", args: {} }],
        gateway(),
      ),
    );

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
    const result = await runAgent(
      preparedRun(
        "invalid-arguments",
        [
          {
            kind: "tool_call",
            callId: "c1",
            name: "add",
            args: { a: "2", b: 3 },
          },
        ],
        gateway(createAddTool()),
      ),
    );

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

  it("rejects an unknown requested tool version", async () => {
    const result = await runAgent(
      preparedRun(
        "unknown-version",
        [
          {
            kind: "tool_call",
            callId: "c1",
            name: "add",
            version: "2.0.0",
            args: { a: 2, b: 3 },
          },
        ],
        gateway(createAddTool()),
      ),
    );

    expect(result.status).toBe("failed");
    expect(result.error).toBe("unknown_tool_version");
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool.rejected",
        name: "add",
        version: "2.0.0",
        error: "unknown_tool_version",
      }),
    );
  });

  it("requires a version when multiple versions are registered", () => {
    const versionOne = createAddTool();
    const versionTwo: ToolDefinition = {
      manifest: { ...versionOne.manifest, version: "2.0.0" },
      implementation: versionOne.implementation,
    };
    const toolGateway = gateway(versionOne, versionTwo);

    expect(() =>
      toolGateway.prepare({ name: "add", args: { a: 2, b: 3 } }),
    ).toThrow(expect.objectContaining({ code: "tool_version_required" }));
  });

  it("rejects duplicate id and version registration", () => {
    const registry = new ToolRegistry().register(createAddTool());

    expect(() => registry.register(createAddTool())).toThrow(
      expect.objectContaining({ code: "duplicate_tool_registration" }),
    );
  });

  it("generates the same fingerprint for canonical argument order", () => {
    const toolGateway = gateway(createAddTool());
    const first = toolGateway.prepare({ name: "add", args: { a: 2, b: 3 } });
    const second = toolGateway.prepare({ name: "add", args: { b: 3, a: 2 } });

    expect(first.fingerprint).toBe(second.fingerprint);
    expect(first.fingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  it("returns timeout with distinct retryability semantics", async () => {
    const slow: ToolDefinition<unknown, never> = {
      manifest: manifest("slow", {
        timeoutMs: 5,
        idempotency: "keyed",
      }),
      implementation: {
        validate(input) {
          return input;
        },
        async execute(_input, context) {
          return new Promise<never>((_resolve, reject) => {
            context.signal.addEventListener(
              "abort",
              () => reject(context.signal.reason),
              { once: true },
            );
          });
        },
      },
    };
    const toolGateway = gateway(slow);
    const outcome = await executeTool(toolGateway, { name: "slow", args: {} }, {
      runId: "timeout",
      callId: "c1",
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({
      ok: false,
      code: "timeout",
      retryable: true,
      safeToRetry: false,
    });
  });

  it("maps a gateway timeout to a stable run error", async () => {
    const slow: ToolDefinition<unknown, never> = {
      manifest: manifest("slow", { timeoutMs: 5 }),
      implementation: {
        validate(input) {
          return input;
        },
        async execute(_input, context) {
          return new Promise<never>((_resolve, reject) => {
            context.signal.addEventListener(
              "abort",
              () => reject(context.signal.reason),
              { once: true },
            );
          });
        },
      },
    };
    const result = await runAgent(
      preparedRun(
        "timeout-run",
        [{ kind: "tool_call", callId: "c1", name: "slow", args: {} }],
        gateway(slow),
      ),
    );

    expect(result.status).toBe("failed");
    expect(result.error).toBe("tool_timeout");
    expect(result.events).toContainEqual(
      expect.objectContaining({ type: "tool.failed", error: "tool_timeout" }),
    );
    expect(() => assertValidTrace(result.events)).not.toThrow();
  });

  it("normalizes a non-JSON tool result into an internal outcome", async () => {
    const malformed: ToolDefinition<unknown, undefined> = {
      manifest: manifest("malformed"),
      implementation: {
        validate(input) {
          return input;
        },
        async execute() {
          return undefined;
        },
      },
    };
    const toolGateway = gateway(malformed);
    const outcome = await executeTool(toolGateway, { name: "malformed", args: {} }, {
      runId: "malformed",
      callId: "c1",
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ ok: false, code: "internal" });
  });

  it("redacts sensitive fields before returning an inline result", async () => {
    const credentials = "Bearer " + "sensitive-value-123";
    const secretTool: ToolDefinition<unknown, unknown> = {
      manifest: manifest("credentials", { maxResultBytes: 64 }),
      implementation: {
        validate(input) {
          return input;
        },
        async execute() {
          return { authorization: credentials };
        },
      },
    };
    const toolGateway = gateway(secretTool);
    const outcome = await executeTool(toolGateway, { name: "credentials", args: {} }, {
      runId: "redacted-inline",
      callId: "c1",
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({
      ok: true,
      result: {
        kind: "inline",
        value: { authorization: "[REDACTED]" },
      },
      meta: { redactions: 1 },
    });
    expect(JSON.stringify(outcome)).not.toContain(credentials);
  });

  it("externalizes an oversized redacted result as an artifact reference", async () => {
    const artifactStore = new InMemoryArtifactStore();
    const credential = "gh" + "p_" + "a".repeat(24);
    const largeTool: ToolDefinition<unknown, unknown> = {
      manifest: manifest("large", { maxResultBytes: 32 }),
      implementation: {
        validate(input) {
          return input;
        },
        async execute() {
          return {
            token: credential,
            payload: "x".repeat(128),
          };
        },
      },
    };
    const toolGateway = gatewayWithBoundary([largeTool], artifactStore);
    const result = await runAgent(
      preparedRun(
        "artifact-result",
        [
          { kind: "tool_call", callId: "c1", name: "large", args: {} },
          { kind: "final", text: "stored" },
        ],
        toolGateway,
      ),
    );
    const completed = result.events.find(
      (event) => event.type === "tool.completed",
    );

    expect(completed).toMatchObject({
      type: "tool.completed",
      result: {
        kind: "artifact",
        reference: {
          kind: "artifact_reference",
          mediaType: "application/json",
          sizeBytes: expect.any(Number),
          sha256: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
        },
      },
    });
    if (completed?.type !== "tool.completed" || completed.result.kind !== "artifact") {
      throw new Error("Expected an artifact result");
    }
    const stored = artifactStore.read(completed.result.reference.id);
    expect(stored).toContain('"token":"[REDACTED]"');
    expect(stored).not.toContain(credential);
    expect(JSON.stringify(result.events)).not.toContain(credential);
    expect(JSON.stringify(result.events)).not.toContain("x".repeat(128));
    expect(() => assertValidTrace(result.events)).not.toThrow();
  });

  it("normalizes an artifact write failure into an internal outcome", async () => {
    const artifactStore: ArtifactStore = {
      async write() {
        throw new Error("Injected artifact failure");
      },
    };
    const largeTool: ToolDefinition<unknown, string> = {
      manifest: manifest("large", { maxResultBytes: 8 }),
      implementation: {
        validate(input) {
          return input;
        },
        async execute() {
          return "x".repeat(64);
        },
      },
    };
    const toolGateway = gatewayWithBoundary([largeTool], artifactStore);
    const outcome = await executeTool(toolGateway, { name: "large", args: {} }, {
      runId: "artifact-failure",
      callId: "c1",
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ ok: false, code: "internal" });
  });

  it("fails closed when all governance ports use deny-all adapters", async () => {
    const add = createAddTool();
    const execute = vi.fn(add.implementation.execute);
    const guardedAdd: ToolDefinition = {
      manifest: add.manifest,
      implementation: { ...add.implementation, execute },
    };
    const toolGateway = gatewayWithBoundary(
      [guardedAdd],
      new InMemoryArtifactStore(),
      new JsonResultRedactor(),
      {
        policy: new DenyAllPolicy(),
        approval: new DenyAllApproval(),
        sandbox: new DenyAllSandbox(),
      },
    );
    const result = await runAgent(
      preparedRun(
        "default-deny",
        [{ kind: "tool_call", callId: "c1", name: "add", args: { a: 2, b: 3 } }],
        toolGateway,
      ),
    );

    expect(result.status).toBe("failed");
    expect(result.error).toBe("policy_denied");
    expect(result.metrics.toolCalls).toBe(0);
    expect(execute).not.toHaveBeenCalled();
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool.rejected",
        name: "add",
        version: "1.0.0",
        fingerprint: expect.stringMatching(/^sha256:/),
        error: "policy_denied",
      }),
    );
    expect(result.events.some((event) => event.type === "tool.started")).toBe(false);
    expect(() => assertValidTrace(result.events)).not.toThrow();
  });

  it("requires an explicit approval before preparing the sandbox", async () => {
    const add = createAddTool();
    const sandboxPrepare = vi.fn(async () => ({
      kind: "denied" as const,
      reason: "Sandbox should not be reached",
    }));
    const toolGateway = gatewayWithBoundary(
      [add],
      new InMemoryArtifactStore(),
      new JsonResultRedactor(),
      {
        policy: {
          async evaluate() {
            return { kind: "require_approval", reason: "Operator review" };
          },
        },
        approval: new DenyAllApproval(),
        sandbox: { prepare: sandboxPrepare },
      },
    );
    const result = await runAgent(
      preparedRun(
        "approval-denied",
        [{ kind: "tool_call", callId: "c1", name: "add", args: { a: 2, b: 3 } }],
        toolGateway,
      ),
    );

    expect(result.status).toBe("failed");
    expect(result.error).toBe("approval_denied");
    expect(result.metrics.toolCalls).toBe(0);
    expect(sandboxPrepare).not.toHaveBeenCalled();
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool.rejected",
        error: "approval_denied",
      }),
    );
  });

  it("executes only after policy, approval, and sandbox all permit the call", async () => {
    const add = createAddTool();
    const testGovernance = createDeterministicTestGovernance([add.manifest]);
    const approval = vi.fn(async () => ({
      kind: "approved" as const,
      approvalId: "approval-1",
    }));
    const toolGateway = gatewayWithBoundary(
      [add],
      new InMemoryArtifactStore(),
      new JsonResultRedactor(),
      {
        ...testGovernance,
        policy: {
          async evaluate() {
            return { kind: "require_approval", reason: "Operator review" };
          },
        },
        approval: { requestApproval: approval },
      },
    );
    const result = await runAgent(
      preparedRun(
        "approval-granted",
        [
          { kind: "tool_call", callId: "c1", name: "add", args: { a: 2, b: 3 } },
          { kind: "final", text: "5" },
        ],
        toolGateway,
      ),
    );

    expect(result.status).toBe("succeeded");
    expect(result.output).toBe("5");
    expect(result.metrics.toolCalls).toBe(1);
    expect(approval).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: "approval-granted",
        callId: "c1",
        reason: "Operator review",
      }),
    );
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool.started",
        approvalId: "approval-1",
      }),
    );
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool.completed",
        result: { kind: "inline", value: 5 },
      }),
    );
  });

  it("rejects the call when sandbox preparation is denied", async () => {
    const add = createAddTool();
    const execute = vi.fn(add.implementation.execute);
    const guardedAdd: ToolDefinition = {
      manifest: add.manifest,
      implementation: { ...add.implementation, execute },
    };
    const toolGateway = gatewayWithBoundary(
      [guardedAdd],
      new InMemoryArtifactStore(),
      new JsonResultRedactor(),
      {
        policy: {
          async evaluate() {
            return { kind: "allow" };
          },
        },
        approval: new DenyAllApproval(),
        sandbox: new DenyAllSandbox(),
      },
    );
    const result = await runAgent(
      preparedRun(
        "sandbox-denied",
        [{ kind: "tool_call", callId: "c1", name: "add", args: { a: 2, b: 3 } }],
        toolGateway,
      ),
    );

    expect(result.status).toBe("failed");
    expect(result.error).toBe("sandbox_denied");
    expect(result.metrics.toolCalls).toBe(0);
    expect(execute).not.toHaveBeenCalled();
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool.rejected",
        error: "sandbox_denied",
      }),
    );
  });

  it("fails closed when a policy port returns an invalid decision", async () => {
    const add = createAddTool();
    const execute = vi.fn(add.implementation.execute);
    const guardedAdd: ToolDefinition = {
      manifest: add.manifest,
      implementation: { ...add.implementation, execute },
    };
    const toolGateway = gatewayWithBoundary(
      [guardedAdd],
      new InMemoryArtifactStore(),
      new JsonResultRedactor(),
      {
        policy: {
          async evaluate() {
            return null as never;
          },
        },
        approval: new DenyAllApproval(),
        sandbox: new DenyAllSandbox(),
      },
    );
    const result = await runAgent(
      preparedRun(
        "invalid-policy-decision",
        [{ kind: "tool_call", callId: "c1", name: "add", args: { a: 2, b: 3 } }],
        toolGateway,
      ),
    );

    expect(result.status).toBe("failed");
    expect(result.error).toBe("policy_denied");
    expect(result.metrics.toolCalls).toBe(0);
    expect(execute).not.toHaveBeenCalled();
  });

  it("fails closed when a policy port throws", async () => {
    const add = createAddTool();
    const execute = vi.fn(add.implementation.execute);
    const guardedAdd: ToolDefinition = {
      manifest: add.manifest,
      implementation: { ...add.implementation, execute },
    };
    const toolGateway = gatewayWithBoundary(
      [guardedAdd],
      new InMemoryArtifactStore(),
      new JsonResultRedactor(),
      {
        policy: {
          async evaluate() {
            throw new Error("Injected policy failure");
          },
        },
        approval: new DenyAllApproval(),
        sandbox: new DenyAllSandbox(),
      },
    );
    const result = await runAgent(
      preparedRun(
        "policy-failure",
        [{ kind: "tool_call", callId: "c1", name: "add", args: { a: 2, b: 3 } }],
        toolGateway,
      ),
    );

    expect(result.status).toBe("failed");
    expect(result.error).toBe("policy_denied");
    expect(result.metrics.toolCalls).toBe(0);
    expect(execute).not.toHaveBeenCalled();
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

  it("loads the latest checkpoint together with the complete event stream", async () => {
    const scenario = arithmeticScenario();
    const result = await runAgent(scenario);
    const loaded = await scenario.store.load(result.runId);

    expect(loaded).toBeDefined();
    expect(loaded?.events).toEqual(result.events);
    expect(loaded?.checkpoint).toEqual({
      schemaVersion: 1,
      committedSequence: 8,
      completedCallIds: ["c1", "c2"],
      metrics: { steps: 2, modelCalls: 2, toolCalls: 2 },
      observations: [
        expect.objectContaining({
          callId: "c1",
          name: "add",
          result: { kind: "inline", value: 5 },
        }),
        expect.objectContaining({
          callId: "c2",
          name: "multiply",
          result: { kind: "inline", value: 20 },
        }),
      ],
    });
  });

  it("returns isolated snapshots from load", async () => {
    const scenario = arithmeticScenario();
    await runAgent(scenario);
    const first = await scenario.store.load("arithmetic-happy-path");
    if (first?.checkpoint === undefined) {
      throw new Error("Expected a stored checkpoint");
    }

    (first.events as unknown[]).pop();
    (first.checkpoint.completedCallIds as string[]).push("tampered");
    first.checkpoint.metrics.toolCalls = 99;

    const second = await scenario.store.load("arithmetic-happy-path");
    expect(second?.events).toHaveLength(11);
    expect(second?.checkpoint?.completedCallIds).toEqual(["c1", "c2"]);
    expect(second?.checkpoint?.metrics.toolCalls).toBe(2);
  });

  it("returns undefined when loading an unknown run", async () => {
    const store = new InMemoryRunStore(new FakeClock());

    await expect(store.load("missing")).resolves.toBeUndefined();
  });

  it("rejects a checkpoint that does not follow tool.completed", async () => {
    const store = new InMemoryRunStore(new FakeClock());
    await store.append("unsafe-checkpoint", {
      type: "run.started",
      runId: "unsafe-checkpoint",
    });
    const emptyState: RunCheckpointState = {
      schemaVersion: 1,
      completedCallIds: [],
      observations: [],
      metrics: { steps: 0, modelCalls: 0, toolCalls: 0 },
    };

    await expect(
      store.saveCheckpoint("unsafe-checkpoint", emptyState),
    ).rejects.toMatchObject({ code: "store_invariant_violation" });
  });

  it("rejects checkpoint events appended without checkpoint state", async () => {
    const store = new InMemoryRunStore(new FakeClock());
    await store.append("direct-checkpoint", {
      type: "run.started",
      runId: "direct-checkpoint",
    });

    await expect(
      store.append("direct-checkpoint", {
        type: "checkpoint.saved",
        committedSequence: 1,
      }),
    ).rejects.toMatchObject({ code: "store_invariant_violation" });
  });

  it("rejects checkpoint state that does not match the latest tool result", async () => {
    const store = new InMemoryRunStore(new FakeClock());
    const fingerprint = `sha256:${"a".repeat(64)}`;
    await store.append("checkpoint-mismatch", {
      type: "run.started",
      runId: "checkpoint-mismatch",
    });
    await store.append("checkpoint-mismatch", {
      type: "tool.started",
      callId: "c1",
      name: "add",
      version: "1.0.0",
      fingerprint,
    });
    await store.append("checkpoint-mismatch", {
      type: "tool.completed",
      callId: "c1",
      name: "add",
      version: "1.0.0",
      fingerprint,
      result: { kind: "inline", value: 5 },
    });
    const invalidState: RunCheckpointState = {
      schemaVersion: 1,
      completedCallIds: ["c1"],
      metrics: { steps: 1, modelCalls: 1, toolCalls: 1 },
      observations: [
        {
          callId: "c1",
          name: "add",
          version: "1.0.0",
          fingerprint,
          result: { kind: "inline", value: 6 },
        },
      ],
    };

    await expect(
      store.saveCheckpoint("checkpoint-mismatch", invalidState),
    ).rejects.toMatchObject({ code: "store_invariant_violation" });
    expect(await store.read("checkpoint-mismatch")).toHaveLength(3);
  });

  it("detects a checkpoint that does not commit the preceding event", async () => {
    const scenario = arithmeticScenario();
    const result = await runAgent(scenario);
    const events = structuredClone(result.events);
    const checkpoint = events.find(
      (event) => event.type === "checkpoint.saved",
    );
    if (checkpoint?.type !== "checkpoint.saved") {
      throw new Error("Expected a checkpoint event");
    }
    checkpoint.committedSequence -= 1;

    expect(diagnoseTrace(events)).toMatchObject({
      ok: false,
      problems: [expect.stringContaining("must commit sequence")],
    });
  });

  it("detects malformed traces", () => {
    const diagnosis = diagnoseTrace([]);
    expect(diagnosis.ok).toBe(false);
    expect(diagnosis.problems).toHaveLength(2);
  });
});
