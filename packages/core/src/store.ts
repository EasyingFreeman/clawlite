import type {
  Clock,
  HarnessEvent,
  HarnessEventInput,
  RunMetrics,
  ToolObservation,
} from "../../protocol/src/index.ts";
import { HarnessError } from "../../protocol/src/index.ts";

export interface RunCheckpointState {
  schemaVersion: 1;
  observations: readonly ToolObservation[];
  completedCallIds: readonly string[];
  metrics: RunMetrics;
}

export interface RunCheckpoint extends RunCheckpointState {
  committedSequence: number;
}

export interface LoadedRun {
  runId: string;
  events: readonly HarnessEvent[];
  checkpoint?: RunCheckpoint;
}

export interface RunStore {
  append(runId: string, event: HarnessEventInput): Promise<HarnessEvent>;
  read(runId: string): Promise<readonly HarnessEvent[]>;
  saveCheckpoint(
    runId: string,
    state: RunCheckpointState,
  ): Promise<RunCheckpoint>;
  load(runId: string): Promise<LoadedRun | undefined>;
}

export class InMemoryRunStore implements RunStore {
  private readonly runs = new Map<string, HarnessEvent[]>();
  private readonly checkpoints = new Map<string, RunCheckpoint>();
  private readonly clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  async append(runId: string, event: HarnessEventInput): Promise<HarnessEvent> {
    const events = this.runs.get(runId) ?? [];
    const lastEvent = events.at(-1);

    if (event.type === "checkpoint.saved") {
      throw new HarnessError(
        "store_invariant_violation",
        "Checkpoint events must be created through saveCheckpoint",
      );
    }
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
      ...structuredClone(event),
      sequence: events.length + 1,
      ts: this.clock.now(),
    } as HarnessEvent;
    events.push(stored);
    this.runs.set(runId, events);
    return structuredClone(stored);
  }

  async read(runId: string): Promise<readonly HarnessEvent[]> {
    return structuredClone(this.runs.get(runId) ?? []);
  }

  async saveCheckpoint(
    runId: string,
    state: RunCheckpointState,
  ): Promise<RunCheckpoint> {
    const events = this.runs.get(runId);
    const lastEvent = events?.at(-1);
    if (events === undefined || lastEvent?.type !== "tool.completed") {
      throw new HarnessError(
        "store_invariant_violation",
        `Checkpoint for ${runId} must immediately follow tool.completed`,
      );
    }
    this.assertCheckpointState(runId, state, events);

    const checkpoint: RunCheckpoint = {
      ...structuredClone(state),
      committedSequence: events.length,
    };
    const checkpointEvent: HarnessEvent = {
      type: "checkpoint.saved",
      committedSequence: checkpoint.committedSequence,
      sequence: events.length + 1,
      ts: this.clock.now(),
    };
    events.push(checkpointEvent);
    this.checkpoints.set(runId, checkpoint);
    return structuredClone(checkpoint);
  }

  async load(runId: string): Promise<LoadedRun | undefined> {
    const events = this.runs.get(runId);
    if (events === undefined) {
      return undefined;
    }
    const checkpoint = this.checkpoints.get(runId);
    return {
      runId,
      events: structuredClone(events),
      ...(checkpoint === undefined
        ? {}
        : { checkpoint: structuredClone(checkpoint) }),
    };
  }

  private assertCheckpointState(
    runId: string,
    state: RunCheckpointState,
    events: readonly HarnessEvent[],
  ): void {
    if (state.schemaVersion !== 1) {
      throw new HarnessError(
        "store_invariant_violation",
        `Checkpoint for ${runId} has an unsupported schema version`,
      );
    }
    const metrics = Object.values(state.metrics);
    if (metrics.some((value) => !Number.isInteger(value) || value < 0)) {
      throw new HarnessError(
        "store_invariant_violation",
        `Checkpoint for ${runId} contains invalid metrics`,
      );
    }
    const uniqueCallIds = new Set(state.completedCallIds);
    if (
      uniqueCallIds.size !== state.completedCallIds.length ||
      state.observations.length !== state.completedCallIds.length ||
      state.metrics.toolCalls !== state.completedCallIds.length
    ) {
      throw new HarnessError(
        "store_invariant_violation",
        `Checkpoint for ${runId} has inconsistent completed calls`,
      );
    }
    const completedEvents = events.filter(
      (event) => event.type === "tool.completed",
    );
    if (completedEvents.length !== state.observations.length) {
      throw new HarnessError(
        "store_invariant_violation",
        `Checkpoint for ${runId} omits completed tool results`,
      );
    }
    for (const [index, observation] of state.observations.entries()) {
      const completedEvent = completedEvents[index];
      if (
        observation.callId !== state.completedCallIds[index] ||
        completedEvent === undefined ||
        observation.callId !== completedEvent.callId ||
        observation.name !== completedEvent.name ||
        observation.version !== completedEvent.version ||
        observation.fingerprint !== completedEvent.fingerprint ||
        JSON.stringify(observation.result) !== JSON.stringify(completedEvent.result)
      ) {
        throw new HarnessError(
          "store_invariant_violation",
          `Checkpoint for ${runId} does not match committed tool results`,
        );
      }
    }
  }
}
