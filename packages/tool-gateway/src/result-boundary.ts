import { createHash } from "node:crypto";
import type { ArtifactReference } from "../../protocol/src/index.ts";

export interface ArtifactWrite {
  runId: string;
  callId: string;
  toolId: string;
  version: string;
  mediaType: "application/json";
  content: string;
}

export interface ArtifactStore {
  write(input: ArtifactWrite): Promise<ArtifactReference>;
}

export interface RedactionResult {
  value: unknown;
  redactions: number;
}

export interface ResultRedactor {
  redact(value: unknown): RedactionResult;
}

export class InMemoryArtifactStore implements ArtifactStore {
  private readonly artifacts = new Map<string, string>();

  async write(input: ArtifactWrite): Promise<ArtifactReference> {
    const digest = createHash("sha256").update(input.content).digest("hex");
    const id = `tool-result-${digest}`;
    this.artifacts.set(id, input.content);
    return {
      kind: "artifact_reference",
      id,
      uri: `artifact://runs/${encodeURIComponent(input.runId)}/tool-results/${id}`,
      mediaType: input.mediaType,
      sizeBytes: Buffer.byteLength(input.content, "utf8"),
      sha256: `sha256:${digest}`,
    };
  }

  read(id: string): string | undefined {
    return this.artifacts.get(id);
  }
}

const SENSITIVE_KEY = /^(?:api[_-]?key|authorization|password|secret|token)$/i;
const CREDENTIAL_PATTERNS = [
  /\bgh(?:p|o|u|s|r)_[A-Za-z0-9]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}={0,2}\b/gi,
];
const REDACTED = "[REDACTED]";

function redactString(value: string): RedactionResult {
  let redacted = value;
  let redactions = 0;
  for (const pattern of CREDENTIAL_PATTERNS) {
    redacted = redacted.replace(pattern, () => {
      redactions += 1;
      return REDACTED;
    });
  }
  return { value: redacted, redactions };
}

function redactValue(value: unknown): RedactionResult {
  if (typeof value === "string") {
    return redactString(value);
  }
  if (Array.isArray(value)) {
    let redactions = 0;
    const redacted = value.map((item) => {
      const result = redactValue(item);
      redactions += result.redactions;
      return result.value;
    });
    return { value: redacted, redactions };
  }
  if (value !== null && typeof value === "object") {
    let redactions = 0;
    const redacted: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) {
        redacted[key] = REDACTED;
        redactions += 1;
        continue;
      }
      const result = redactValue(item);
      redacted[key] = result.value;
      redactions += result.redactions;
    }
    return { value: redacted, redactions };
  }
  return { value, redactions: 0 };
}

export class JsonResultRedactor implements ResultRedactor {
  redact(value: unknown): RedactionResult {
    return redactValue(value);
  }
}
