import { denyWindowNavigation } from "@desktop/electron/security/navigation-policy";
import { describe, expect, it, vi } from "vitest";

type NavigationListener = (
  event: { preventDefault: () => void },
  url: string,
) => void;

function createFakeWebContents(currentUrl = "app://cocurdex/index.html") {
  const listeners = new Map<string, NavigationListener>();
  const setWindowOpenHandler = vi.fn();
  return {
    webContents: {
      getURL: () => currentUrl,
      on: (channel: string, listener: NavigationListener) => {
        listeners.set(channel, listener);
      },
      setWindowOpenHandler,
    },
    setWindowOpenHandler,
    emit(channel: string, url: string) {
      const preventDefault = vi.fn();
      listeners.get(channel)?.({ preventDefault }, url);
      return preventDefault;
    },
  };
}

describe("denyWindowNavigation", () => {
  it("prevents navigating to a different URL", () => {
    const fake = createFakeWebContents("app://cocurdex/index.html");
    denyWindowNavigation(
      fake.webContents as unknown as Parameters<typeof denyWindowNavigation>[0],
    );
    const preventDefault = fake.emit("will-navigate", "https://example.com");
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it("allows same-URL reloads such as window.location.reload()", () => {
    const fake = createFakeWebContents(
      "app://cocurdex/index.html?mode=chat-window",
    );
    denyWindowNavigation(
      fake.webContents as unknown as Parameters<typeof denyWindowNavigation>[0],
    );
    const preventDefault = fake.emit(
      "will-navigate",
      "app://cocurdex/index.html?mode=chat-window",
    );
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("prevents navigation when current URL is empty", () => {
    const fake = createFakeWebContents("");
    denyWindowNavigation(
      fake.webContents as unknown as Parameters<typeof denyWindowNavigation>[0],
    );
    const preventDefault = fake.emit("will-navigate", "");
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it("denies window.open / target=_blank popups", () => {
    const fake = createFakeWebContents();
    denyWindowNavigation(
      fake.webContents as unknown as Parameters<typeof denyWindowNavigation>[0],
    );
    expect(fake.setWindowOpenHandler).toHaveBeenCalledTimes(1);
    const handler = fake.setWindowOpenHandler.mock.calls[0]?.[0] as () => {
      action: string;
    };
    expect(handler()).toEqual({ action: "deny" });
  });
});
