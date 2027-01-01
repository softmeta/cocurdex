import type { CreateElicitationRequest } from "@agentclientprotocol/sdk/unstable";
import { requestAcpElicitation } from "@cocurdex/agent-adapters/internal/acp/acp-elicitation";
import type { CreateAgentSessionPayload } from "@cocurdex/agent-core";
import { describe, expect, it } from "vitest";

const color = {
  type: "string",
  title: "Which color?",
  oneOf: [
    { const: "1", title: "Red" },
    { const: "2", title: "Blue, dark" },
  ],
};

function ask(
  requestedSchema: Record<string, unknown>,
  answers: Array<string | null>,
) {
  const queue = [...answers];
  return requestAcpElicitation(
    {
      session: { id: "session-1", agentType: "acp:antigravity-acp" },
      requestQuestion: async () => queue.shift() ?? null,
    } as unknown as CreateAgentSessionPayload,
    {
      sessionId: "provider-1",
      mode: "form",
      message: "The agent has a question.",
      requestedSchema: { type: "object", ...requestedSchema },
    } as unknown as CreateElicitationRequest,
  );
}

describe("requestAcpElicitation", () => {
  it("answers with the option value and sends other text to the companion field", async () => {
    const properties = { q1: color, q1_other: { type: "string" } };

    await expect(ask({ properties }, ["Blue, dark"])).resolves.toEqual({
      action: "accept",
      content: { q1: "2" },
    });
    await expect(ask({ properties }, ["Green"])).resolves.toEqual({
      action: "accept",
      content: { q1_other: "Green" },
    });
  });

  it("splits a multiple choice answer on option labels that contain commas", async () => {
    const properties = {
      q1: { type: "array", title: "Colors?", items: { anyOf: color.oneOf } },
      q1_other: { type: "string" },
    };

    await expect(
      ask({ properties }, ["Blue, dark, Red, Green"]),
    ).resolves.toEqual({
      action: "accept",
      content: { q1: ["2", "1"], q1_other: "Green" },
    });
  });

  it("returns typed values and cancels when a required answer is unusable", async () => {
    const properties = {
      force: { type: "boolean" },
      count: { type: "integer" },
    };

    await expect(ask({ properties }, ["No", "3"])).resolves.toEqual({
      action: "accept",
      content: { force: false, count: 3 },
    });
    await expect(
      ask({ properties, required: ["count"] }, ["Yes", "1.5"]),
    ).resolves.toEqual({ action: "cancel" });
  });
});
