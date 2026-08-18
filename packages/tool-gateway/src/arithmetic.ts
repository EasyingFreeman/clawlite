import type { ToolDefinition, ToolManifest } from "../../protocol/src/index.ts";
import { HarnessError } from "../../protocol/src/index.ts";

export interface NumberPair {
  a: number;
  b: number;
}

function validateNumberPair(input: unknown): NumberPair {
  if (
    typeof input !== "object" ||
    input === null ||
    !("a" in input) ||
    !("b" in input) ||
    typeof input.a !== "number" ||
    typeof input.b !== "number" ||
    !Number.isFinite(input.a) ||
    !Number.isFinite(input.b)
  ) {
    throw new HarnessError(
      "invalid_tool_arguments",
      "Expected finite numeric fields a and b",
    );
  }
  return { a: input.a, b: input.b };
}

function manifest(id: string, description: string): ToolManifest {
  return {
    id,
    version: "1.0.0",
    description,
    inputSchema: {
      type: "object",
      properties: { a: { type: "number" }, b: { type: "number" } },
      required: ["a", "b"],
      additionalProperties: false,
    },
    effect: "read",
    risk: "low",
    idempotency: "intrinsic",
    capabilities: [],
    timeoutMs: 1_000,
    maxResultBytes: 256,
    supportsCancellation: true,
    replay: "recordable",
  };
}

export function createAddTool(): ToolDefinition<NumberPair, number> {
  return {
    manifest: manifest("add", "Add two finite numbers"),
    implementation: {
      validate: validateNumberPair,
      async execute(input, context) {
        context.signal.throwIfAborted();
        return input.a + input.b;
      },
    },
  };
}

export function createMultiplyTool(): ToolDefinition<NumberPair, number> {
  return {
    manifest: manifest("multiply", "Multiply two finite numbers"),
    implementation: {
      validate: validateNumberPair,
      async execute(input, context) {
        context.signal.throwIfAborted();
        return input.a * input.b;
      },
    },
  };
}
