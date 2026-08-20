import type {
  ToolContext,
  ToolDefinition,
  ToolManifest,
} from "../../protocol/src/index.ts";

export interface GovernanceRequest {
  runId: string;
  callId: string;
  manifest: ToolManifest;
  args: unknown;
  fingerprint: string;
  signal: AbortSignal;
}

export type PolicyDecision =
  | { kind: "allow" }
  | { kind: "deny"; reason: string }
  | { kind: "require_approval"; reason: string };

export interface ToolPolicyPort {
  evaluate(request: GovernanceRequest): Promise<PolicyDecision>;
}

export interface ApprovalRequest extends GovernanceRequest {
  reason: string;
}

export type ApprovalDecision =
  | { kind: "approved"; approvalId: string }
  | { kind: "denied"; reason: string };

export interface ApprovalPort {
  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision>;
}

export interface SandboxExecution {
  definition: ToolDefinition;
  args: unknown;
  context: ToolContext;
}

export interface SandboxSession {
  execute(input: SandboxExecution): Promise<unknown>;
}

export type SandboxPreparation =
  | { kind: "ready"; session: SandboxSession }
  | { kind: "denied"; reason: string };

export interface SandboxPort {
  prepare(request: GovernanceRequest): Promise<SandboxPreparation>;
}

export class DenyAllPolicy implements ToolPolicyPort {
  async evaluate(): Promise<PolicyDecision> {
    return { kind: "deny", reason: "No policy rule allowed this tool call" };
  }
}

export class DenyAllApproval implements ApprovalPort {
  async requestApproval(): Promise<ApprovalDecision> {
    return { kind: "denied", reason: "No approval was granted" };
  }
}

export class DenyAllSandbox implements SandboxPort {
  async prepare(): Promise<SandboxPreparation> {
    return { kind: "denied", reason: "No sandbox is configured" };
  }
}
