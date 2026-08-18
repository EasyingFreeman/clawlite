import type {
  ToolContext,
  ToolDefinition,
  ToolManifest,
  ToolOutcome,
  ToolOutcomeCode,
} from "../../protocol/src/index.ts";
import { HarnessError } from "../../protocol/src/index.ts";
import { canonicalizeJson, fingerprintToolCall } from "./fingerprint.ts";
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

export interface ToolGatewayDependencies {
  artifactStore: ArtifactStore;
  redactor: ResultRedactor;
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

  async execute(
    call: PreparedToolCall,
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
        call.definition.implementation.execute(call.args, {
          ...context,
          signal: controller.signal,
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
