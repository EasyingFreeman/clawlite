import type { ToolGatewayDependencies } from "../packages/tool-gateway/src/gateway.ts";
import { DenyAllApproval } from "../packages/tool-gateway/src/governance.ts";

type GovernanceDependencies = Pick<
  ToolGatewayDependencies,
  "policy" | "approval" | "sandbox"
>;

function toolReference(id: string, version: string): string {
  return `${id}@${version}`;
}

export function createDeterministicTestGovernance(
  allowedTools: readonly { id: string; version: string }[],
): GovernanceDependencies {
  const allowlist = new Set(
    allowedTools.map((tool) => toolReference(tool.id, tool.version)),
  );
  const isAllowed = (id: string, version: string): boolean =>
    allowlist.has(toolReference(id, version));

  return {
    policy: {
      async evaluate(request) {
        return isAllowed(request.manifest.id, request.manifest.version)
          ? { kind: "allow" }
          : { kind: "deny", reason: "Tool is not in the test allowlist" };
      },
    },
    approval: new DenyAllApproval(),
    sandbox: {
      async prepare(request) {
        if (!isAllowed(request.manifest.id, request.manifest.version)) {
          return { kind: "denied", reason: "Tool is not in the test allowlist" };
        }
        return {
          kind: "ready",
          session: {
            async execute({ definition, args, context }) {
              return definition.implementation.execute(args, context);
            },
          },
        };
      },
    },
  };
}
