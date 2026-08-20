export type RunStatus = "succeeded" | "failed" | "cancelled" | "suspended";

export type ErrorCode =
  | "aborted"
  | "approval_denied"
  | "budget_exceeded"
  | "duplicate_call_id"
  | "duplicate_tool_registration"
  | "invalid_tool_arguments"
  | "policy_denied"
  | "sandbox_denied"
  | "store_invariant_violation"
  | "tool_failed"
  | "tool_timeout"
  | "tool_version_required"
  | "unknown_tool"
  | "unknown_tool_version";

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
  | {
      kind: "tool_call";
      callId: string;
      name: string;
      version?: string;
      args: unknown;
    }
  | { kind: "final"; text: string }
  | { kind: "yield"; reason: string };

export interface ToolObservation {
  callId: string;
  name: string;
  version: string;
  fingerprint: string;
  result: ToolResult;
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

export interface ToolManifest {
  id: string;
  version: string;
  description: string;
  inputSchema: Readonly<Record<string, unknown>>;
  effect: "read" | "local_write" | "external_commit";
  risk: "low" | "medium" | "high" | "critical";
  idempotency: "intrinsic" | "keyed" | "none";
  capabilities: readonly string[];
  timeoutMs: number;
  maxResultBytes: number;
  supportsCancellation: boolean;
  replay: "recordable" | "stub_only" | "live_only";
}

export interface ToolImplementation<I = unknown, O = unknown> {
  validate(input: unknown): I;
  execute(input: I, context: ToolContext): Promise<O>;
}

export interface ToolDefinition<I = unknown, O = unknown> {
  manifest: ToolManifest;
  implementation: ToolImplementation<I, O>;
}

export type ToolOutcomeCode =
  | "cancelled"
  | "internal"
  | "invalid_arguments"
  | "timeout";

export interface ToolOutcomeMeta {
  toolId: string;
  version: string;
  fingerprint: string;
  resultBytes: number;
  redactions: number;
}

export interface ArtifactReference {
  kind: "artifact_reference";
  id: string;
  uri: string;
  mediaType: "application/json";
  sizeBytes: number;
  sha256: string;
}

export type ToolResult<T = unknown> =
  | { kind: "inline"; value: T }
  | { kind: "artifact"; reference: ArtifactReference };

export type ToolOutcome<T = unknown> =
  | { ok: true; result: ToolResult<T>; meta: ToolOutcomeMeta }
  | {
      ok: false;
      code: ToolOutcomeCode;
      retryable: boolean;
      safeToRetry: boolean;
      message: string;
      meta: ToolOutcomeMeta;
    };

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
      version?: string;
    })
  | (EventBase & {
      type: "tool.started";
      callId: string;
      name: string;
      version: string;
      fingerprint: string;
      approvalId?: string;
    })
  | (EventBase & {
      type: "tool.completed";
      callId: string;
      name: string;
      version: string;
      fingerprint: string;
      result: ToolResult;
    })
  | (EventBase & {
      type: "tool.failed";
      callId: string;
      name: string;
      version: string;
      fingerprint: string;
      error: ErrorCode;
    })
  | (EventBase & {
      type: "tool.cancelled";
      callId: string;
      name: string;
      version: string;
      fingerprint: string;
    })
  | (EventBase & {
      type: "tool.rejected";
      callId: string;
      name: string;
      version?: string;
      fingerprint?: string;
      error: ErrorCode;
    })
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
