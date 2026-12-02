import type {
  AgentToolCallerContext,
  CreateDeckPayload,
  DeckRecord,
  DeckSummary,
  DeckWriteResult,
  UpdateDeckPayload,
} from "@cocurdex/shared";
import type { AgentToolRegistry } from "../tool-registry";

export interface DeckToolDependencies {
  list(): Promise<DeckSummary[]>;
  get(id: string): Promise<DeckRecord | null>;
  create(payload: CreateDeckPayload): Promise<DeckWriteResult>;
  update(payload: UpdateDeckPayload): Promise<DeckWriteResult>;
}

const isNotSubagent = (caller: AgentToolCallerContext) =>
  caller.sessionKind !== "subagent";

function deckUri(id: string) {
  return `cocurdex://deck/${id}`;
}

function summarize(deck: DeckSummary) {
  return {
    id: deck.id,
    title: deck.title,
    workspaceId: deck.workspaceId,
    slideCount: deck.slideCount,
    revision: deck.revision,
    updatedAt: deck.updatedAt,
    uri: deckUri(deck.id),
  };
}

export function registerDeckTools(
  registry: AgentToolRegistry,
  deps: DeckToolDependencies,
) {
  registry.register({
    descriptor: {
      group: "decks",
      name: "list",
      readOnly: true,
      deferred: true,
      description:
        "List Cocurdex slide decks. Returns compact summaries with cocurdex://deck/<id> URIs.",
      inputSchema: {
        type: "object",
        properties: {
          workspaceId: {
            type: "string",
            description: "Optional workspace ID filter",
          },
          limit: {
            type: "number",
            description: "Maximum decks to return (default 50, max 200)",
          },
        },
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (_caller, input) => {
      const workspaceId =
        typeof input.workspaceId === "string" && input.workspaceId.trim()
          ? input.workspaceId.trim()
          : null;
      const limit = Math.min(
        200,
        Math.max(1, typeof input.limit === "number" ? input.limit : 50),
      );
      const decks = await deps.list();
      return decks
        .filter((deck) => !workspaceId || deck.workspaceId === workspaceId)
        .slice(0, limit)
        .map(summarize);
    },
  });

  registry.register({
    descriptor: {
      group: "decks",
      name: "read",
      readOnly: true,
      deferred: true,
      description: "Read a Cocurdex slide deck's metadata and slide content.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Deck ID from decks_list" },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (_caller, input) => {
      const deck = await deps.get(String(input.id));
      if (!deck) {
        throw new Error(`Deck '${String(input.id)}' not found`);
      }
      return {
        ...summarize(deck),
        content: deck.content,
      };
    },
  });

  registry.register({
    descriptor: {
      group: "decks",
      name: "create",
      deferred: true,
      description:
        "Create a new Cocurdex slide deck from Markdown slides (separated by '---'). Link the returned cocurdex://deck/<id> URI in chat.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "Deck title" },
          markdown: {
            type: "string",
            description:
              "Deck Markdown source (optional frontmatter with theme, slides separated by ---)",
          },
          workspaceId: {
            type: "string",
            description: "Optional workspace ID",
          },
        },
        required: ["title"],
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (_caller, input) => {
      const result = await deps.create({
        title: String(input.title),
        markdown:
          typeof input.markdown === "string" ? input.markdown : undefined,
        workspaceId:
          typeof input.workspaceId === "string" ? input.workspaceId : undefined,
      });
      return {
        ...summarize(result.deck),
        warnings: result.warnings,
        issues: result.issues,
      };
    },
  });

  registry.register({
    descriptor: {
      group: "decks",
      name: "update",
      deferred: true,
      description:
        "Update an existing Cocurdex slide deck's title and/or Markdown source.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Deck ID to update" },
          title: { type: "string", description: "Updated deck title" },
          markdown: {
            type: "string",
            description: "Updated Markdown deck source",
          },
          expectedRevision: {
            type: "number",
            description: "Optional optimistic-concurrency revision number",
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (_caller, input) => {
      const result = await deps.update({
        id: String(input.id),
        title: typeof input.title === "string" ? input.title : undefined,
        markdown:
          typeof input.markdown === "string" ? input.markdown : undefined,
        expectedRevision:
          typeof input.expectedRevision === "number"
            ? input.expectedRevision
            : undefined,
      });
      return {
        ...summarize(result.deck),
        warnings: result.warnings,
        issues: result.issues,
      };
    },
  });
}
