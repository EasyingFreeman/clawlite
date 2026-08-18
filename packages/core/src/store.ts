import type {
  Clock,
  HarnessEvent,
  HarnessEventInput,
} from "../../protocol/src/index.ts";
import { HarnessError } from "../../protocol/src/index.ts";

export interface RunStore {
  append(runId: string, event: HarnessEventInput): Promise<HarnessEvent>;
  read(runId: string): Promise<readonly HarnessEvent[]>;
}

export class InMemoryRunStore implements RunStore {
  private readonly runs = new Map<string, HarnessEvent[]>();
  private readonly clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  async append(runId: string, event: HarnessEventInput): Promise<HarnessEvent> {
    const events = this.runs.get(runId) ?? [];
    const lastEvent = events.at(-1);

    if (lastEvent?.type === "run.completed") {
      throw new HarnessError(
        "store_invariant_violation",
        `Run ${runId} already reached a terminal state`,
      );
    }
    if (events.length === 0 && event.type !== "run.started") {
      throw new HarnessError(
        "store_invariant_violation",
        `First event for ${runId} must be run.started`,
      );
    }
    if (events.length > 0 && event.type === "run.started") {
      throw new HarnessError(
        "store_invariant_violation",
        `run.started already exists for ${runId}`,
      );
    }
    if (event.type === "run.started" && event.runId !== runId) {
      throw new HarnessError(
        "store_invariant_violation",
        `Event runId ${event.runId} does not match store key ${runId}`,
      );
    }

    const stored = {
      ...event,
      sequence: events.length + 1,
      ts: this.clock.now(),
    } as HarnessEvent;
    events.push(stored);
    this.runs.set(runId, events);
    return stored;
  }

  async read(runId: string): Promise<readonly HarnessEvent[]> {
    return [...(this.runs.get(runId) ?? [])];
  }
}
