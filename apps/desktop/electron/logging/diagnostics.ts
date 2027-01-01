export function isMainDiagnosticsEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.WINDILO_DIAGNOSTICS === "1";
}
