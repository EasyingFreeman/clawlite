import type {
  Clock,
  ErrorCode,
  HarnessEvent,
  HarnessEventInput,
  ModelAdapter,
  ModelDecision,
  RunBudget,
  RunMetrics,
  RunResult,
  RunStatus,
  ToolObservation,
} from "../../protocol/src/index.ts";
import { HarnessError } from "../../protocol/src/index.ts";
import type { ToolRegistry } from "../../tool-gateway/src/registry.ts";

export interface PreparedRun {
  runId: string;
  model: ModelAdapter;
  tools: ToolRegistry;
  budget: RunBudget;
  signal: AbortSignal;
  clock: Clock;
}

function errorCode(error: unknown): ErrorCode {
  if (error instanceof HarnessError) {
    return error.code;
  }
  if (error instanceof DOMException && error.name === "AbortError") {
    return "aborted";
  }
  return "tool_failed";
}

export async function runAgent(input: PreparedRun): Promise<RunResult> {
  const events: HarnessEvent[] = [];
  const observations: ToolObservation[] = [];
  const completedCallIds = new Set<string>();
  const metrics: RunMetrics = { steps: 0, modelCalls: 0, toolCalls: 0 };
  const startedAt = input.clock.now();

  const emit = (event: HarnessEventInput): void => {
    events.push({ ...event, sequence: events.length + 1, ts: input.clock.now() } as HarnessEvent);
  };

  const finish = (status: RunStatus, output?: string, error?: ErrorCode): RunResult => {
    const terminalEvent: HarnessEventInput = {
      type: "run.completed",
      status,
      ...(output === undefined ? {} : { output }),
      ...(error === undefined ? {} : { error }),
    };
    emit(terminalEvent);
    return {
      runId: input.runId,
      status,
      ...(output === undefined ? {} : { output }),
      ...(error === undefined ? {} : { error }),
      events,
      metrics,
    };
  };

  const assertBudget = (): void => {
    const wallTimeMs = input.clock.now() - startedAt;
    if (
      metrics.steps >= input.budget.maxSteps ||
      metrics.modelCalls >= input.budget.maxModelCalls ||
      wallTimeMs > input.budget.maxWallTimeMs
    ) {
      throw new HarnessError("budget_exceeded", "Run budget exceeded");
    }
  };

  emit({ type: "run.started", runId: input.runId });

  while (true) {
    let decision: ModelDecision;
    try {
      input.signal.throwIfAborted();
      assertBudget();
      metrics.steps += 1;
      metrics.modelCalls += 1;
      decision = await input.model.decide(
        { runId: input.runId, observations },
        input.signal,
      );
    } catch (error) {
      const code = errorCode(error);
      return finish(code === "aborted" ? "cancelled" : "failed", undefined, code);
    }

    emit({
      type: "model.decision",
      kind: decision.kind,
      ...(decision.kind === "tool_call"
        ? { callId: decision.callId, name: decision.name }
        : {}),
    });

    if (decision.kind === "final") {
      return finish("succeeded", decision.text);
    }
    if (decision.kind === "yield") {
      return finish("suspended", decision.reason);
    }
    if (completedCallIds.has(decision.callId)) {
      return finish("failed", undefined, "duplicate_call_id");
    }

    let toolName = decision.name;
    try {
      if (metrics.toolCalls >= input.budget.maxToolCalls) {
        throw new HarnessError("budget_exceeded", "Tool call budget exceeded");
      }
      const tool = input.tools.resolve(decision.name);
      toolName = tool.name;
      const args = tool.validate(decision.args);
      emit({ type: "tool.started", callId: decision.callId, name: tool.name });
      metrics.toolCalls += 1;
      const result = await tool.execute(args, {
        runId: input.runId,
        callId: decision.callId,
        signal: input.signal,
      });
      input.signal.throwIfAborted();
      emit({
        type: "tool.completed",
        callId: decision.callId,
        name: tool.name,
        result,
      });
      completedCallIds.add(decision.callId);
      observations.push({ callId: decision.callId, name: tool.name, result });
      emit({ type: "checkpoint.saved", committedSequence: events.length });
    } catch (error) {
      const code = errorCode(error);
      const wasStarted = events.some(
        (event) => event.type === "tool.started" && event.callId === decision.callId,
      );
      if (wasStarted) {
        emit(
          code === "aborted"
            ? { type: "tool.cancelled", callId: decision.callId, name: toolName }
            : {
                type: "tool.failed",
                callId: decision.callId,
                name: toolName,
                error: code,
              },
        );
      }
      return finish(code === "aborted" ? "cancelled" : "failed", undefined, code);
    }
  }
}
