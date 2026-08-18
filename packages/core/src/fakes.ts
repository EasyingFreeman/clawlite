import type {
  Clock,
  ModelAdapter,
  ModelDecision,
  ModelInput,
} from "../../protocol/src/index.ts";
import { HarnessError } from "../../protocol/src/index.ts";

export class FakeClock implements Clock {
  private current: number;

  constructor(startAt = 1_700_000_000_000) {
    this.current = startAt;
  }

  now(): number {
    const value = this.current;
    this.current += 1;
    return value;
  }
}

export class ScriptedModel implements ModelAdapter {
  private cursor = 0;
  private readonly script: readonly ModelDecision[];

  constructor(script: readonly ModelDecision[]) {
    this.script = script;
  }

  async decide(_input: ModelInput, signal: AbortSignal): Promise<ModelDecision> {
    signal.throwIfAborted();
    const decision = this.script[this.cursor];
    if (decision === undefined) {
      throw new HarnessError("tool_failed", "Fake Model script is exhausted");
    }
    this.cursor += 1;
    return decision;
  }
}
