import type { ToolDefinition } from "../../protocol/src/index.ts";
import { HarnessError } from "../../protocol/src/index.ts";

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly versions = new Map<string, Set<string>>();

  register(tool: ToolDefinition): this {
    const { id, version } = tool.manifest;
    const key = this.key(id, version);
    if (this.tools.has(key)) {
      throw new HarnessError(
        "duplicate_tool_registration",
        `Tool already registered: ${id}@${version}`,
      );
    }
    this.tools.set(key, tool);
    const versions = this.versions.get(id) ?? new Set<string>();
    versions.add(version);
    this.versions.set(id, versions);
    return this;
  }

  resolve(name: string, version?: string): ToolDefinition {
    const versions = this.versions.get(name);
    if (versions === undefined) {
      throw new HarnessError("unknown_tool", `Unknown tool: ${name}`);
    }

    let selectedVersion = version;
    if (selectedVersion === undefined) {
      if (versions.size !== 1) {
        throw new HarnessError(
          "tool_version_required",
          `Tool version is required for ${name}`,
        );
      }
      selectedVersion = versions.values().next().value;
    }
    if (selectedVersion === undefined || !versions.has(selectedVersion)) {
      throw new HarnessError(
        "unknown_tool_version",
        `Unknown tool version: ${name}@${selectedVersion ?? "<missing>"}`,
      );
    }

    const tool = this.tools.get(this.key(name, selectedVersion));
    if (tool === undefined) {
      throw new HarnessError(
        "unknown_tool_version",
        `Unknown tool version: ${name}@${selectedVersion}`,
      );
    }
    return tool;
  }

  private key(name: string, version: string): string {
    return `${name}@${version}`;
  }
}
