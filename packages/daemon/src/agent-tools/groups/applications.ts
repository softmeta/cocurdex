import {
  type ApplicationPrincipal,
  fenceExternalContent,
} from "@cocurdex/shared";
import type {
  ApplicationCallGuard,
  ApplicationService,
} from "../../application-service";
import type { AgentToolRegistry } from "../tool-registry";

const CONNECTION_ID = {
  type: "string",
  description: "The connection id field from applications_list.",
};

export interface ApplicationToolAccess {
  /** Null when nothing but the connection's grant applies, as in the user's own work sessions. */
  guard(
    sessionId: string,
    principal: ApplicationPrincipal,
    goal: string | null,
  ): Promise<ApplicationCallGuard | null>;
}

function fenced(result: unknown, id: string, who: ApplicationPrincipal) {
  if (!who.personaId || !result || typeof result !== "object") return result;
  const { content } = result as { content?: unknown };
  if (!Array.isArray(content)) return result;
  return {
    ...result,
    content: content.map((item: { type?: string; text?: string }) =>
      item.type === "text" && typeof item.text === "string"
        ? {
            ...item,
            text: fenceExternalContent(item.text, `application ${id}`),
          }
        : item,
    ),
  };
}

export function registerApplicationTools(
  registry: AgentToolRegistry,
  service: ApplicationService,
  principal: (sessionId: string) => Promise<ApplicationPrincipal>,
  access: ApplicationToolAccess,
) {
  registry.register({
    descriptor: {
      group: "applications",
      name: "list",
      readOnly: true,
      description:
        "List application connections (Notion, Linear, GitHub, ...) this session may use. Connections belong to the host and are granted per assistant and to work sessions. If authorization is missing, ask the user to open Settings > Connections > Apps; never request their credentials in chat.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
    isAvailable: () => true,
    execute: async (caller) => service.list(await principal(caller.sessionId)),
  });
  registry.register({
    descriptor: {
      group: "applications",
      name: "tools",
      readOnly: true,
      description:
        "List the available tools and input schemas of an allowed application connection. Read this before calling a tool.",
      inputSchema: {
        type: "object",
        properties: { id: CONNECTION_ID },
        required: ["id"],
        additionalProperties: false,
      },
    },
    isAvailable: () => true,
    execute: async (caller, input) =>
      service.tools(String(input.id), await principal(caller.sessionId)),
  });
  registry.register({
    descriptor: {
      group: "applications",
      name: "read",
      readOnly: true,
      description:
        "Call a provider-declared read-only application tool. Available in read-and-draft routines. The daemon refuses tools without an explicit read-only declaration; use applications_call only when the user has authorized the action and this session permits it.",
      inputSchema: {
        type: "object",
        properties: {
          id: CONNECTION_ID,
          tool: { type: "string" },
          args: { type: "object" },
        },
        required: ["id", "tool", "args"],
        additionalProperties: false,
      },
    },
    isAvailable: () => true,
    execute: async (caller, input) => {
      const who = await principal(caller.sessionId);
      const id = String(input.id);
      return fenced(
        await service.read(
          id,
          String(input.tool),
          input.args as Record<string, unknown>,
          who,
        ),
        id,
        who,
      );
    },
  });
  registry.register({
    descriptor: {
      group: "applications",
      name: "call",
      description:
        "Call an application tool using exactly the schema returned by applications_tools. Follow the user's request. For an assistant, a call the user has to approve first is refused with a request filed for them; after they approve, repeat it with exactly the same arguments. A timed-out write may already have succeeded; inspect the remote state before retrying.",
      inputSchema: {
        type: "object",
        properties: {
          id: CONNECTION_ID,
          tool: { type: "string" },
          args: { type: "object" },
          goal: {
            type: "string",
            description:
              "For an assistant: the goal the call is for, such as COC-12",
          },
        },
        required: ["id", "tool", "args"],
        additionalProperties: false,
      },
    },
    isAvailable: () => true,
    execute: async (caller, input) => {
      const who = await principal(caller.sessionId);
      const id = String(input.id);
      const guard = await access.guard(
        caller.sessionId,
        who,
        typeof input.goal === "string" ? input.goal : null,
      );
      return fenced(
        await service.call(
          id,
          String(input.tool),
          input.args as Record<string, unknown>,
          who,
          guard ?? undefined,
        ),
        id,
        who,
      );
    },
  });
}
