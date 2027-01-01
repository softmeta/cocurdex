import { resolveUserDataPath } from "@desktop/electron/app-paths/resolve-user-data-path";
import { WINDILO_USER_DATA_PATH_ENV } from "@windilo/daemon/paths";
import { afterEach, describe, expect, it } from "vitest";

describe("resolveUserDataPath", () => {
  afterEach(() => {
    delete process.env[WINDILO_USER_DATA_PATH_ENV];
  });

  it("honors the WINDILO_USER_DATA_PATH override for any build flavor", () => {
    process.env[WINDILO_USER_DATA_PATH_ENV] = "/tmp/windilo-isolated";
    const base = "/Users/x/Library/Application Support/Windilo";
    expect(resolveUserDataPath(base, false)).toBe("/tmp/windilo-isolated");
    expect(resolveUserDataPath(base, true)).toBe("/tmp/windilo-isolated");
  });

  it("keeps the default path for packaged builds", () => {
    expect(
      resolveUserDataPath("/Users/x/Library/Application Support/Windilo", true),
    ).toBe("/Users/x/Library/Application Support/Windilo");
  });

  it("appends a -dev suffix for non-packaged (local dev) builds", () => {
    expect(
      resolveUserDataPath(
        "/Users/x/Library/Application Support/Windilo",
        false,
      ),
    ).toBe("/Users/x/Library/Application Support/Windilo-dev");
  });

  it("isolates dev data from packaged data so they never share a directory", () => {
    const base = "/Users/x/Library/Application Support/Windilo";
    expect(resolveUserDataPath(base, false)).not.toBe(
      resolveUserDataPath(base, true),
    );
  });
});
