import type { Tool } from "../../protocol/src/index.ts";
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

export function createAddTool(): Tool<NumberPair, number> {
  return {
    name: "add",
    version: "1.0.0",
    effect: "read",
    validate: validateNumberPair,
    async execute(input, context) {
      context.signal.throwIfAborted();
      return input.a + input.b;
    },
  };
}

export function createMultiplyTool(): Tool<NumberPair, number> {
  return {
    name: "multiply",
    version: "1.0.0",
    effect: "read",
    validate: validateNumberPair,
    async execute(input, context) {
      context.signal.throwIfAborted();
      return input.a * input.b;
    },
  };
}
