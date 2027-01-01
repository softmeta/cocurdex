import { headlessDaemonCommand } from "@windilo/cli/internal/headless-daemon";
import { describe, expect, it } from "vitest";

describe("headless daemon command", () => {
  it("starts the daemon bundled beside the CLI with the same Node runtime", () => {
    const files = new Set(["/opt/windilo/lib/daemon.cjs"]);
    expect(
      headlessDaemonCommand({
        cliDir: "/opt/windilo/lib",
        execPath: "/opt/windilo/runtime/node",
        platform: "linux",
        exists: (file) => files.has(file),
      }),
    ).toEqual(["/opt/windilo/runtime/node", "/opt/windilo/lib/daemon.cjs"]);
  });

  it("starts the windowless runtime on Windows so its login item opens no console", () => {
    const files = new Set([
      "C:\\Windilo\\lib\\daemon.cjs",
      "C:\\Windilo\\runtime\\windilo-daemon.exe",
    ]);
    expect(
      headlessDaemonCommand({
        cliDir: "C:\\Windilo\\lib",
        execPath: "C:\\Windilo\\runtime\\node.exe",
        platform: "win32",
        exists: (file) => files.has(file),
      }),
    ).toEqual([
      "C:\\Windilo\\runtime\\windilo-daemon.exe",
      "C:\\Windilo\\lib\\daemon.cjs",
    ]);
  });

  it("does nothing outside a standalone install", () => {
    expect(
      headlessDaemonCommand({
        cliDir: "/repo/apps/cli/src",
        execPath: "/usr/bin/node",
        platform: "darwin",
        exists: () => false,
      }),
    ).toBeNull();
  });
});
