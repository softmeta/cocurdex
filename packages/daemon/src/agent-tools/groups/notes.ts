import type {
  AgentToolCallerContext,
  CreateNotePayload,
  NoteRecord,
  NoteSummary,
  UpdateNotePayload,
} from "@cocurdex/shared";
import type { AgentToolRegistry } from "../tool-registry";

export interface NoteToolDependencies {
  list(): Promise<NoteSummary[]>;
  get(id: string): Promise<NoteRecord | null>;
  create(payload: CreateNotePayload): Promise<NoteRecord>;
  update(payload: UpdateNotePayload): Promise<NoteRecord>;
}

const isNotSubagent = (caller: AgentToolCallerContext) =>
  caller.sessionKind !== "subagent";

function noteUri(id: string) {
  return `cocurdex://note/${id}`;
}

function summarize(note: NoteSummary) {
  return {
    id: note.id,
    title: note.title,
    kind: note.kind,
    parentId: note.parentId,
    workspaceId: note.workspaceId,
    revision: note.revision,
    updatedAt: note.updatedAt,
    uri: noteUri(note.id),
  };
}

function formatNote(note: NoteRecord) {
  return {
    ...summarize(note),
    bodyMarkdown: note.bodyMarkdown,
  };
}

export function registerNoteTools(
  registry: AgentToolRegistry,
  deps: NoteToolDependencies,
) {
  registry.register({
    descriptor: {
      group: "notes",
      name: "list",
      readOnly: true,
      deferred: true,
      description:
        "List Cocurdex notes and folders. Returns compact summaries with cocurdex://note/<id> URIs; use notes_read to inspect a note's Markdown body.",
      inputSchema: {
        type: "object",
        properties: {
          workspaceId: {
            type: "string",
            description: "Optional workspace ID filter",
          },
          parentId: {
            type: "string",
            description: "Optional parent folder/note ID filter",
          },
          limit: {
            type: "number",
            description: "Maximum entries to return (default 50, max 200)",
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
      const parentId =
        typeof input.parentId === "string" && input.parentId.trim()
          ? input.parentId.trim()
          : null;
      const limit = Math.min(
        200,
        Math.max(1, typeof input.limit === "number" ? input.limit : 50),
      );
      const notes = await deps.list();
      return notes
        .filter((note) => {
          if (workspaceId && note.workspaceId !== workspaceId) return false;
          if (parentId && note.parentId !== parentId) return false;
          return true;
        })
        .slice(0, limit)
        .map(summarize);
    },
  });

  registry.register({
    descriptor: {
      group: "notes",
      name: "read",
      readOnly: true,
      deferred: true,
      description: "Read a Cocurdex note's title, metadata, and Markdown body.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "The note ID from notes_list" },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (_caller, input) => {
      const note = await deps.get(String(input.id));
      if (!note) {
        throw new Error(`Note '${String(input.id)}' not found`);
      }
      return formatNote(note);
    },
  });

  registry.register({
    descriptor: {
      group: "notes",
      name: "create",
      deferred: true,
      description:
        "Create a new Cocurdex note with Markdown content. Use this to store detailed findings, plans, briefs, or drafts and link the returned cocurdex://note/<id> URI in chat.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "Note title" },
          bodyMarkdown: {
            type: "string",
            description: "Note content in Markdown",
          },
          parentId: {
            type: "string",
            description: "Optional parent folder or note ID",
          },
          workspaceId: {
            type: "string",
            description: "Optional workspace ID to associate with the note",
          },
        },
        required: ["title"],
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (_caller, input) => {
      const created = await deps.create({
        title: String(input.title),
        bodyMarkdown:
          typeof input.bodyMarkdown === "string"
            ? input.bodyMarkdown
            : undefined,
        parentId:
          typeof input.parentId === "string" ? input.parentId : undefined,
        workspaceId:
          typeof input.workspaceId === "string" ? input.workspaceId : undefined,
      });
      return formatNote(created);
    },
  });

  registry.register({
    descriptor: {
      group: "notes",
      name: "update",
      deferred: true,
      description:
        "Update an existing Cocurdex note's title and/or Markdown body.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "The note ID to update" },
          title: { type: "string", description: "Updated title" },
          bodyMarkdown: {
            type: "string",
            description: "Updated Markdown body",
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
      const updated = await deps.update({
        id: String(input.id),
        title: typeof input.title === "string" ? input.title : undefined,
        bodyMarkdown:
          typeof input.bodyMarkdown === "string"
            ? input.bodyMarkdown
            : undefined,
        expectedRevision:
          typeof input.expectedRevision === "number"
            ? input.expectedRevision
            : undefined,
      });
      return formatNote(updated);
    },
  });
}
