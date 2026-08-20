import type { HarnessEvent } from "../../protocol/src/index.ts";

export interface TraceDiagnosis {
  ok: boolean;
  problems: readonly string[];
}

export function diagnoseTrace(events: readonly HarnessEvent[]): TraceDiagnosis {
  const problems: string[] = [];
  const started = events.filter((event) => event.type === "run.started");
  const completed = events.filter((event) => event.type === "run.completed");

  if (started.length !== 1) {
    problems.push(`run.started must occur exactly once; found ${started.length}`);
  }
  if (completed.length !== 1) {
    problems.push(`run.completed must occur exactly once; found ${completed.length}`);
  }

  for (const [index, event] of events.entries()) {
    if (event.sequence !== index + 1) {
      problems.push(`event sequence at index ${index} is ${event.sequence}; expected ${index + 1}`);
    }
  }

  const terminalIndex = events.findIndex((event) => event.type === "run.completed");
  if (terminalIndex >= 0 && terminalIndex !== events.length - 1) {
    problems.push("events exist after the run reached a terminal state");
  }

  const callIds = new Set(
    events
      .filter((event) => event.type === "tool.started")
      .map((event) => event.callId),
  );
  for (const callId of callIds) {
    const starts = events.filter(
      (event) => event.type === "tool.started" && event.callId === callId,
    ).length;
    const terminals = events.filter(
      (event) =>
        (event.type === "tool.completed" ||
          event.type === "tool.failed" ||
          event.type === "tool.cancelled") &&
        event.callId === callId,
    ).length;
    if (starts !== 1) {
      problems.push(`tool.started(${callId}) must occur once; found ${starts}`);
    }
    if (terminals !== 1) {
      problems.push(`tool terminal(${callId}) must occur once; found ${terminals}`);
    }
  }

  for (const event of events) {
    if (event.type === "checkpoint.saved") {
      if (event.committedSequence !== event.sequence - 1) {
        problems.push(
          `checkpoint ${event.sequence} must commit sequence ${event.sequence - 1}; found ${event.committedSequence}`,
        );
      }
      if (events[event.sequence - 2]?.type !== "tool.completed") {
        problems.push(
          `checkpoint ${event.sequence} must immediately follow tool.completed`,
        );
      }
    }
  }

  return { ok: problems.length === 0, problems };
}

export function assertValidTrace(events: readonly HarnessEvent[]): void {
  const diagnosis = diagnoseTrace(events);
  if (!diagnosis.ok) {
    throw new Error(`Invalid trace:\n${diagnosis.problems.join("\n")}`);
  }
}
