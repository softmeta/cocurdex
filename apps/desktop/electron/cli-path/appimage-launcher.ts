export const APPIMAGE_LAUNCHER_MARKER = "# windilo-appimage-launcher";

const MIN_SYSTEM_NODE_MAJOR = 22;

function quoteShell(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function buildAppImageCliLauncher(input: {
  appImagePath: string;
  cliScriptPath: string;
}): string {
  const nodeCheck = `process.exit(Number(process.versions.node.split(".")[0]) >= ${MIN_SYSTEM_NODE_MAJOR} ? 0 : 1)`;
  return [
    "#!/bin/sh",
    APPIMAGE_LAUNCHER_MARKER,
    `WINDILO_APPIMAGE=${quoteShell(input.appImagePath)}`,
    `CLI_JS=${quoteShell(input.cliScriptPath)}`,
    "export WINDILO_APPIMAGE",
    "unset NODE_OPTIONS NODE_REPL_EXTERNAL_MODULE",
    'if [ ! -f "$CLI_JS" ]; then',
    '  echo "windilo: open the Windilo app once to finish installing the CLI." >&2',
    "  exit 1",
    "fi",
    `if command -v node >/dev/null 2>&1 && node -e ${quoteShell(nodeCheck)} 2>/dev/null; then`,
    '  exec node "$CLI_JS" "$@"',
    "fi",
    'if [ ! -x "$WINDILO_APPIMAGE" ]; then',
    '  echo "windilo: Windilo.AppImage is missing at $WINDILO_APPIMAGE. Open Windilo again to reinstall the CLI." >&2',
    "  exit 1",
    "fi",
    "ELECTRON_RUN_AS_NODE=1",
    "export ELECTRON_RUN_AS_NODE",
    'exec "$WINDILO_APPIMAGE" "$CLI_JS" "$@"',
    "",
  ].join("\n");
}

export function isAppImageCliLauncher(content: string): boolean {
  return content.split("\n", 2)[1] === APPIMAGE_LAUNCHER_MARKER;
}
