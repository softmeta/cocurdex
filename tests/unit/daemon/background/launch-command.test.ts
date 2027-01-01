import { resolveDaemonRuntime } from "@windilo/daemon/internal/background/launch-command";
import { describe, expect, it } from "vitest";

const base = {
  env: {},
  execPath: "/opt/windilo/runtime/node",
  execArgv: ["--disable-warning=ExperimentalWarning"],
  scriptPath: "/opt/windilo/lib/daemon.cjs",
  electronVersion: undefined,
};

describe("daemon runtime", () => {
  it("relaunches a standalone daemon with the same Node runtime and flags", () => {
    expect(resolveDaemonRuntime(base)).toEqual({
      kind: "headless",
      launchCommand: [
        "/opt/windilo/runtime/node",
        "--disable-warning=ExperimentalWarning",
        "/opt/windilo/lib/daemon.cjs",
      ],
    });
  });

  it("uses the app launcher the desktop app hands its daemon", () => {
    const env = {
      WINDILO_APP_LAUNCH_COMMAND: JSON.stringify(["/A/Windilo"]),
    };
    expect(resolveDaemonRuntime({ ...base, env })).toEqual({
      kind: "app",
      launchCommand: ["/A/Windilo"],
    });
    expect(
      resolveDaemonRuntime({
        ...base,
        electronVersion: "45.2.2",
        execPath: "/A/Windilo",
      }),
    ).toEqual({ kind: "app", launchCommand: ["/A/Windilo"] });
  });

  it("has no relaunch command for a daemon run from source", () => {
    expect(
      resolveDaemonRuntime({
        ...base,
        scriptPath: "/repo/packages/daemon/src/bin.ts",
      }),
    ).toEqual({ kind: "source" });
  });
});
