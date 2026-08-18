import type { Tool } from "../../protocol/src/index.ts";
import { HarnessError } from "../../protocol/src/index.ts";

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  register(tool: Tool): this {
    if (this.tools.has(tool.name)) {
      throw new HarnessError("tool_failed", `Tool already registered: ${tool.name}`);
    }
    this.tools.set(tool.name, tool);
    return this;
  }

  resolve(name: string): Tool {
    const tool = this.tools.get(name);
    if (tool === undefined) {
      throw new HarnessError("unknown_tool", `Unknown tool: ${name}`);
    }
    return tool;
  }
}
