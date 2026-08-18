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
    },
  };
}

export class ToolGateway {
  private readonly registry: ToolRegistry;

  constructor(registry: ToolRegistry) {
    this.registry = registry;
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
      try {
        canonicalizeJson(data);
      } catch {
        return failure(
          call,
          "internal",
          "Tool returned a non-JSON-compatible result",
        );
      }
      return {
        ok: true,
        data,
        meta: {
          toolId: call.manifest.id,
          version: call.manifest.version,
          fingerprint: call.fingerprint,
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
