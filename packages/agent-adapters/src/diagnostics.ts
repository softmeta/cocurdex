import type { LogLevel } from "@windilo/shared";
import { writeLog } from "@windilo/shared/node";

export function logAdapterDiagnostic(
  level: LogLevel,
  event: string,
  details?: Record<string, unknown>,
) {
  writeLog(level, "agent-adapters", event, details);
}
