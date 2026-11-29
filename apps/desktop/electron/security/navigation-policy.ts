import type { WebContents } from "electron";

export function denyWindowNavigation(webContents: WebContents) {
  webContents.on("will-navigate", (event, url) => {
    const currentUrl = webContents.getURL();
    if (currentUrl && url === currentUrl) {
      return;
    }
    event.preventDefault();
  });
  webContents.setWindowOpenHandler(() => ({ action: "deny" }));
}
