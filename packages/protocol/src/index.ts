export type RunStatus = "succeeded" | "failed" | "cancelled" | "suspended";

export type ErrorCode =
  | "aborted"
  | "budget_exceeded"
  | "duplicate_call_id"
  | "invalid_tool_arguments"
  | "store_invariant_violation"
  | "tool_failed"
  | "unknown_tool";

export class HarnessError extends Error {
  readonly code: ErrorCode;

  constructor(
    code: ErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "HarnessError";
    this.code = code;
  }
}

export type ModelDecision =
  | { kind: "tool_call"; callId: string; name: string; args: unknown }
  | { kind: "final"; text: string }
  | { kind: "yield"; reason: string };

export interface ToolObservation {
  callId: string;
  name: string;
  result: unknown;
}

export interface ModelInput {
  runId: string;
  observations: readonly ToolObservation[];
}

export interface ModelAdapter {
  decide(input: ModelInput, signal: AbortSignal): Promise<ModelDecision>;
}

export interface ToolContext {
  runId: string;
  callId: string;
  signal: AbortSignal;
}

export interface Tool<I = unknown, O = unknown> {
  name: string;
  version: string;
  effect: "read" | "write" | "external_commit";
  validate(input: unknown): I;
  execute(input: I, context: ToolContext): Promise<O>;
}

export interface RunBudget {
  maxSteps: number;
  maxModelCalls: number;
  maxToolCalls: number;
  maxWallTimeMs: number;
}

interface EventBase {
  sequence: number;
  ts: number;
}

export type HarnessEvent =
  | (EventBase & { type: "run.started"; runId: string })
  | (EventBase & {
      type: "model.decision";
      kind: ModelDecision["kind"];
      callId?: string;
      name?: string;
    })
  | (EventBase & { type: "tool.started"; callId: string; name: string })
  | (EventBase & { type: "tool.completed"; callId: string; name: string; result: unknown })
  | (EventBase & { type: "tool.failed"; callId: string; name: string; error: ErrorCode })
  | (EventBase & { type: "tool.cancelled"; callId: string; name: string })
  | (EventBase & { type: "tool.rejected"; callId: string; name: string; error: ErrorCode })
  | (EventBase & { type: "checkpoint.saved"; committedSequence: number })
  | (EventBase & {
      type: "run.completed";
      status: RunStatus;
      output?: string;
      error?: ErrorCode;
    });

type WithoutEventMetadata<T> = T extends EventBase
  ? Omit<T, keyof EventBase>
  : never;

export type HarnessEventInput = WithoutEventMetadata<HarnessEvent>;

export interface RunMetrics {
  steps: number;
  modelCalls: number;
  toolCalls: number;
}

export interface RunResult {
  runId: string;
  status: RunStatus;
  output?: string;
  error?: ErrorCode;
  events: readonly HarnessEvent[];
  metrics: RunMetrics;
}

export interface Clock {
  now(): number;
}
