import { runAgent } from "../../../packages/core/src/run-agent.ts";
import { diagnoseTrace } from "../../../packages/core/src/trace-doctor.ts";
import { arithmeticScenario } from "../../../scenarios/arithmetic-happy-path.ts";

const command = process.argv[2] ?? "demo";
const result = await runAgent(arithmeticScenario());

if (command === "demo") {
  console.log(JSON.stringify(result, null, 2));
} else if (command === "trace-doctor") {
  const diagnosis = diagnoseTrace(result.events);
  console.log(JSON.stringify(diagnosis, null, 2));
  if (!diagnosis.ok) {
    process.exitCode = 1;
  }
} else {
  console.error(`Unknown command: ${command}`);
  process.exitCode = 1;
}
