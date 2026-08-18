import type {
  ToolContext,
  ToolDefinition,
  ToolManifest,
  ToolOutcome,
  ToolOutcomeCode,
} from "../../protocol/src/index.ts";
import { HarnessError } from "../../protocol/src/index.ts";
import { canonicalizeJson, fingerprintToolCall } from "./fingerprint.ts";
import type {
  ApprovalPort,
  GovernanceRequest,
  SandboxPort,
  SandboxSession,
  ToolPolicyPort,
} from "./governance.ts";
import type { ToolRegistry } from "./registry.ts";
import type { ArtifactStore, ResultRedactor } from "./result-boundary.ts";

export interface ToolProposal {
  name: string;
  version?: string;
  args: unknown;
}

export interface PreparedToolCall {
  manifest: ToolManifest;
  args: unknown;
  fingerprint: string;
  definition: ToolDefinition;
}

export interface AuthorizedToolCall extends PreparedToolCall {
  sandboxSession: SandboxSession;
  approvalId?: string;
}

export type ToolAuthorizationCode =
  | "aborted"
  | "approval_denied"
  | "policy_denied"
  | "sandbox_denied";

export type ToolAuthorization =
  | { ok: true; call: AuthorizedToolCall }
  | { ok: false; code: ToolAuthorizationCode; message: string };

export interface ToolGatewayDependencies {
  artifactStore: ArtifactStore;
  redactor: ResultRedactor;
  policy: ToolPolicyPort;
  approval: ApprovalPort;
  sandbox: SandboxPort;
}

class ToolInterruption extends Error {
  readonly code: "cancelled" | "timeout";

  constructor(code: "cancelled" | "timeout") {
    super(code === "timeout" ? "Tool deadline exceeded" : "Tool call cancelled");
    this.name = "ToolInterruption";
    this.code = code;
  }
}

function safeToRetry(manifest: ToolManifest): boolean {
  return manifest.idempotency === "intrinsic";
}

function property(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  return (value as Record<string, unknown>)[key];
}

function reason(value: unknown, fallback: string): string {
  const candidate = property(value, "reason");
  return typeof candidate === "string" && candidate.length > 0
    ? candidate
    : fallback;
}

function failure(
  call: PreparedToolCall,
  code: ToolOutcomeCode,
  message: string,
): ToolOutcome<never> {
  return {
    ok: false,
    code,
    retryable: code === "timeout",
    safeToRetry: safeToRetry(call.manifest),
    message,
    meta: {
      toolId: call.manifest.id,
      version: call.manifest.version,
      fingerprint: call.fingerprint,
      resultBytes: 0,
      redactions: 0,
    },
  };
}

export class ToolGateway {
  private readonly registry: ToolRegistry;
  private readonly dependencies: ToolGatewayDependencies;

  constructor(registry: ToolRegistry, dependencies: ToolGatewayDependencies) {
    this.registry = registry;
    this.dependencies = dependencies;
  }

  prepare(proposal: ToolProposal): PreparedToolCall {
    const definition = this.registry.resolve(proposal.name, proposal.version);
    const args = definition.implementation.validate(proposal.args);
    const fingerprint = fingerprintToolCall(
      definition.manifest.id,
      definition.manifest.version,
      args,
    );
    return { manifest: definition.manifest, args, fingerprint, definition };
  }

  async authorize(
    call: PreparedToolCall,
    context: ToolContext,
  ): Promise<ToolAuthorization> {
    const request: GovernanceRequest = {
      runId: context.runId,
      callId: context.callId,
      manifest: call.manifest,
      args: call.args,
      fingerprint: call.fingerprint,
      signal: context.signal,
    };
    if (context.signal.aborted) {
      return { ok: false, code: "aborted", message: "Run was cancelled" };
    }

    let policyDecision;
    try {
      policyDecision = await this.dependencies.policy.evaluate(request);
    } catch {
      return context.signal.aborted
        ? { ok: false, code: "aborted", message: "Run was cancelled" }
        : {
            ok: false,
            code: "policy_denied",
            message: "Policy evaluation failed closed",
          };
    }
    if (context.signal.aborted) {
      return { ok: false, code: "aborted", message: "Run was cancelled" };
    }
    const policyKind = property(policyDecision, "kind");
    if (
      policyKind !== "allow" &&
      policyKind !== "deny" &&
      policyKind !== "require_approval"
    ) {
      return {
        ok: false,
        code: "policy_denied",
        message: "Policy returned an invalid decision",
      };
    }
    if (policyKind === "deny") {
      return {
        ok: false,
        code: "policy_denied",
        message: reason(policyDecision, "Policy denied this tool call"),
      };
    }

    let approvalId: string | undefined;
    if (policyKind === "require_approval") {
      let approvalDecision;
      try {
        approvalDecision = await this.dependencies.approval.requestApproval({
          ...request,
          reason: reason(policyDecision, "Policy requires approval"),
        });
      } catch {
        return context.signal.aborted
          ? { ok: false, code: "aborted", message: "Run was cancelled" }
          : {
              ok: false,
              code: "approval_denied",
              message: "Approval request failed closed",
            };
      }
      if (context.signal.aborted) {
        return { ok: false, code: "aborted", message: "Run was cancelled" };
      }
      const approvalKind = property(approvalDecision, "kind");
      if (approvalKind !== "approved" && approvalKind !== "denied") {
        return {
          ok: false,
          code: "approval_denied",
          message: "Approval port returned an invalid decision",
        };
      }
      if (approvalKind === "denied") {
        return {
          ok: false,
          code: "approval_denied",
          message: reason(approvalDecision, "Approval was denied"),
        };
      }
      const candidateApprovalId = property(approvalDecision, "approvalId");
      if (
        typeof candidateApprovalId !== "string" ||
        candidateApprovalId.length === 0
      ) {
        return {
          ok: false,
          code: "approval_denied",
          message: "Approval port returned an invalid approval id",
        };
      }
      approvalId = candidateApprovalId;
    }

    let sandboxPreparation;
    try {
      sandboxPreparation = await this.dependencies.sandbox.prepare(request);
    } catch {
      return context.signal.aborted
        ? { ok: false, code: "aborted", message: "Run was cancelled" }
        : {
            ok: false,
            code: "sandbox_denied",
            message: "Sandbox preparation failed closed",
          };
    }
    if (context.signal.aborted) {
      return { ok: false, code: "aborted", message: "Run was cancelled" };
    }
    const sandboxKind = property(sandboxPreparation, "kind");
    if (sandboxKind !== "ready" && sandboxKind !== "denied") {
      return {
        ok: false,
        code: "sandbox_denied",
        message: "Sandbox returned an invalid preparation",
      };
    }
    if (sandboxKind === "denied") {
      return {
        ok: false,
        code: "sandbox_denied",
        message: reason(sandboxPreparation, "Sandbox denied this tool call"),
      };
    }
    const sandboxSession = property(sandboxPreparation, "session");
    if (
      sandboxSession === null ||
      typeof sandboxSession !== "object" ||
      typeof property(sandboxSession, "execute") !== "function"
    ) {
      return {
        ok: false,
        code: "sandbox_denied",
        message: "Sandbox returned an invalid session",
      };
    }

    return {
      ok: true,
      call: {
        ...call,
        sandboxSession: sandboxSession as SandboxSession,
        ...(approvalId === undefined ? {} : { approvalId }),
      },
    };
  }

  async execute(
    call: AuthorizedToolCall,
    context: ToolContext,
  ): Promise<ToolOutcome> {
    const controller = new AbortController();
    let interruptionCode: "cancelled" | "timeout" | undefined;
    let rejectInterruption: ((error: ToolInterruption) => void) | undefined;
    const interruption = new Promise<never>((_resolve, reject) => {
      rejectInterruption = reject;
    });
    const interrupt = (code: "cancelled" | "timeout"): void => {
      if (interruptionCode !== undefined) {
        return;
      }
      interruptionCode = code;
      controller.abort(new ToolInterruption(code));
      rejectInterruption?.(new ToolInterruption(code));
    };
    const onParentAbort = (): void => interrupt("cancelled");
    context.signal.addEventListener("abort", onParentAbort, { once: true });
    const timeout = setTimeout(
      () => interrupt("timeout"),
      call.manifest.timeoutMs,
    );

    if (context.signal.aborted) {
      interrupt("cancelled");
    }

    try {
      const data = await Promise.race([
        call.sandboxSession.execute({
          definition: call.definition,
          args: call.args,
          context: {
            ...context,
            signal: controller.signal,
          },
        }),
        interruption,
      ]);
      let canonicalResult: string;
      let redactions: number;
      try {
        canonicalizeJson(data);
        const redacted = this.dependencies.redactor.redact(data);
        canonicalResult = canonicalizeJson(redacted.value);
        redactions = redacted.redactions;
      } catch {
        return failure(
          call,
          "internal",
          "Tool returned a non-JSON-compatible result",
        );
      }
      const resultBytes = Buffer.byteLength(canonicalResult, "utf8");
      const result =
        resultBytes <= call.manifest.maxResultBytes
          ? {
              kind: "inline" as const,
              value: JSON.parse(canonicalResult) as unknown,
            }
          : {
              kind: "artifact" as const,
              reference: await this.dependencies.artifactStore.write({
                runId: context.runId,
                callId: context.callId,
                toolId: call.manifest.id,
                version: call.manifest.version,
                mediaType: "application/json",
                content: canonicalResult,
              }),
            };
      return {
        ok: true,
        result,
        meta: {
          toolId: call.manifest.id,
          version: call.manifest.version,
          fingerprint: call.fingerprint,
          resultBytes,
          redactions,
        },
      };
    } catch (error) {
      if (interruptionCode !== undefined) {
        return failure(
          call,
          interruptionCode,
          new ToolInterruption(interruptionCode).message,
        );
      }
      if (
        error instanceof HarnessError &&
        error.code === "invalid_tool_arguments"
      ) {
        return failure(call, "invalid_arguments", error.message);
      }
      return failure(call, "internal", "Tool execution failed");
    } finally {
      clearTimeout(timeout);
      context.signal.removeEventListener("abort", onParentAbort);
    }
  }
}
