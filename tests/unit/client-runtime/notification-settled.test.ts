import { notificationSettled } from "@cocurdex/client-runtime";
import type { InboxItem } from "@cocurdex/shared";
import { describe, expect, it } from "vitest";

const at = "2026-12-01T10:00:00.000Z";

function item(sessionId: string, kind: InboxItem["kind"]): InboxItem {
  return {
    id: `${kind}:${sessionId}`,
    kind,
    form: "personal",
    sessionId,
    workspaceId: null,
    routineId: null,
    runId: null,
    title: "",
    detail: null,
    at,
  };
}

describe("notificationSettled", () => {
  it("keeps an ask until nothing in its session waits for the user", () => {
    const ask = { sessionId: "s1", kind: "question", at } as const;
    expect(notificationSettled(ask, [item("s1", "request")], at)).toBe(false);
    expect(
      notificationSettled(
        ask,
        [item("s2", "question"), item("s1", "completed")],
        null,
      ),
    ).toBe(true);
  });

  it("keeps a result until its session is looked at afterwards", () => {
    const result = { sessionId: "s1", kind: "turnCompleted", at } as const;
    expect(notificationSettled(result, [], null)).toBe(false);
    expect(notificationSettled(result, [], "2026-12-01T09:59:00.000Z")).toBe(
      false,
    );
    expect(notificationSettled(result, [], "2026-12-01T10:01:00.000Z")).toBe(
      true,
    );
  });
});
