import { createHash } from "node:crypto";
import { HarnessError } from "../../protocol/src/index.ts";

function canonicalizeValue(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new HarnessError(
        "invalid_tool_arguments",
        "Tool arguments must contain only finite numbers",
      );
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeValue(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new HarnessError(
        "invalid_tool_arguments",
        "Tool arguments must be plain JSON-compatible objects",
      );
    }
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(
        ([key, item]) => `${JSON.stringify(key)}:${canonicalizeValue(item)}`,
      );
    return `{${entries.join(",")}}`;
  }
  throw new HarnessError(
    "invalid_tool_arguments",
    "Tool arguments must be JSON-compatible",
  );
}

export function canonicalizeJson(value: unknown): string {
  return canonicalizeValue(value);
}

export function fingerprintToolCall(
  toolId: string,
  version: string,
  validatedArgs: unknown,
): string {
  const canonical = canonicalizeJson(validatedArgs);
  const digest = createHash("sha256")
    .update(`tool-call:v1\n${toolId}\n${version}\n${canonical}`)
    .digest("hex");
  return `sha256:${digest}`;
}
