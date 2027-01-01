import type { LogLevel } from "@windilo/shared";
import { writeLog } from "@windilo/shared/node";

export function logDaemonDiagnostic(
  level: LogLevel,
  event: string,
  details?: Record<string, unknown>,
) {
  writeLog(level, "daemon", event, details);
}
