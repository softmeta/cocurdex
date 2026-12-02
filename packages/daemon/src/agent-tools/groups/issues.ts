import {
  type AgentToolCallerContext,
  type CommentIssuePayload,
  type CreateIssuePayload,
  DEFAULT_VIEW_ID,
  type IssueDetail,
  type IssueRecord,
  type UpdateIssuePayload,
  type ViewFull,
} from "@cocurdex/shared";
import type { AgentToolRegistry } from "../tool-registry";

export interface IssueToolDependencies {
  loadView(viewId?: string): Promise<ViewFull | null>;
  resolveIssue(ref: string): Promise<IssueDetail | null>;
  create(payload: CreateIssuePayload): Promise<IssueRecord>;
  update(payload: UpdateIssuePayload): Promise<IssueRecord>;
  comment(payload: CommentIssuePayload): Promise<unknown>;
}

const isNotSubagent = (caller: AgentToolCallerContext) =>
  caller.sessionKind !== "subagent";

function issueUri(id: string) {
  return `cocurdex://issue/${id}`;
}

function summarize(issue: IssueRecord) {
  return {
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    status: issue.status,
    priority: issue.priority,
    workspaceId: issue.workspaceId,
    labelIds: issue.labelIds,
    revision: issue.revision,
    updatedAt: issue.updatedAt,
    uri: issueUri(issue.id),
  };
}

export function registerIssueTools(
  registry: AgentToolRegistry,
  deps: IssueToolDependencies,
) {
  registry.register({
    descriptor: {
      group: "issues",
      name: "list",
      readOnly: true,
      deferred: true,
      description:
        "List Cocurdex issues from a view (default 'project'). Returns compact summaries with identifiers and cocurdex://issue/<id> URIs.",
      inputSchema: {
        type: "object",
        properties: {
          viewId: {
            type: "string",
            description: "Optional view ID (defaults to 'project')",
          },
          workspaceId: {
            type: "string",
            description: "Optional workspace ID filter",
          },
          status: {
            type: "string",
            description: "Optional status column ID filter",
          },
          limit: {
            type: "number",
            description: "Maximum issues to return (default 50, max 200)",
          },
        },
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (_caller, input) => {
      const viewId =
        typeof input.viewId === "string" && input.viewId.trim()
          ? input.viewId.trim()
          : DEFAULT_VIEW_ID;
      const workspaceId =
        typeof input.workspaceId === "string" && input.workspaceId.trim()
          ? input.workspaceId.trim()
          : null;
      const status =
        typeof input.status === "string" && input.status.trim()
          ? input.status.trim()
          : null;
      const limit = Math.min(
        200,
        Math.max(1, typeof input.limit === "number" ? input.limit : 50),
      );
      const loaded = await deps.loadView(viewId);
      if (!loaded) return [];
      return loaded.issues
        .filter((issue) => {
          if (workspaceId && issue.workspaceId !== workspaceId) return false;
          if (status && issue.status !== status) return false;
          return true;
        })
        .slice(0, limit)
        .map(summarize);
    },
  });

  registry.register({
    descriptor: {
      group: "issues",
      name: "read",
      readOnly: true,
      deferred: true,
      description:
        "Read a Cocurdex issue by ID or identifier (e.g. 'COC-12'), including its description, relations, and activity.",
      inputSchema: {
        type: "object",
        properties: {
          ref: {
            type: "string",
            description: "Issue ID or identifier (e.g. 'COC-12')",
          },
        },
        required: ["ref"],
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (_caller, input) => {
      const detail = await deps.resolveIssue(String(input.ref));
      if (!detail) {
        throw new Error(`Issue '${String(input.ref)}' not found`);
      }
      return {
        ...detail,
        uri: issueUri(detail.issue.id),
      };
    },
  });

  registry.register({
    descriptor: {
      group: "issues",
      name: "create",
      deferred: true,
      description:
        "Create a new Cocurdex issue. Link the returned cocurdex://issue/<id> URI in chat.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "Issue title" },
          description: {
            type: "string",
            description: "Optional Markdown description",
          },
          status: { type: "string", description: "Optional status ID" },
          priority: {
            type: "string",
            description:
              "Optional priority ID (urgent, high, medium, low, none)",
          },
          workspaceId: {
            type: "string",
            description: "Optional workspace ID",
          },
          labelIds: {
            type: "array",
            items: { type: "string" },
            description: "Optional label IDs",
          },
          viewId: {
            type: "string",
            description: "Optional view ID (defaults to 'project')",
          },
        },
        required: ["title"],
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (caller, input) => {
      const created = await deps.create({
        viewId:
          typeof input.viewId === "string" && input.viewId.trim()
            ? input.viewId.trim()
            : DEFAULT_VIEW_ID,
        title: String(input.title),
        description:
          typeof input.description === "string" ? input.description : undefined,
        status: typeof input.status === "string" ? input.status : undefined,
        priority:
          typeof input.priority === "string" ? input.priority : undefined,
        workspaceId:
          typeof input.workspaceId === "string" ? input.workspaceId : undefined,
        labelIds: Array.isArray(input.labelIds)
          ? input.labelIds.map(String)
          : undefined,
        actor: { kind: "session", sessionId: caller.sessionId },
      });
      return summarize(created);
    },
  });

  registry.register({
    descriptor: {
      group: "issues",
      name: "update",
      deferred: true,
      description:
        "Update an existing Cocurdex issue's title, description, status, priority, or labels.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Issue ID" },
          title: { type: "string", description: "Updated title" },
          description: {
            type: "string",
            description: "Updated Markdown description",
          },
          status: { type: "string", description: "Updated status ID" },
          priority: { type: "string", description: "Updated priority ID" },
          labelIds: {
            type: "array",
            items: { type: "string" },
            description: "Updated label IDs",
          },
          viewId: {
            type: "string",
            description: "Optional view ID (defaults to 'project')",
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
    execute: async (caller, input) => {
      const updated = await deps.update({
        viewId:
          typeof input.viewId === "string" && input.viewId.trim()
            ? input.viewId.trim()
            : DEFAULT_VIEW_ID,
        id: String(input.id),
        title: typeof input.title === "string" ? input.title : undefined,
        description:
          typeof input.description === "string" ? input.description : undefined,
        status: typeof input.status === "string" ? input.status : undefined,
        priority:
          typeof input.priority === "string" ? input.priority : undefined,
        labelIds: Array.isArray(input.labelIds)
          ? input.labelIds.map(String)
          : undefined,
        expectedRevision:
          typeof input.expectedRevision === "number"
            ? input.expectedRevision
            : undefined,
        actor: { kind: "session", sessionId: caller.sessionId },
      });
      return summarize(updated);
    },
  });

  registry.register({
    descriptor: {
      group: "issues",
      name: "comment",
      deferred: true,
      description: "Post a Markdown comment on an existing Cocurdex issue.",
      inputSchema: {
        type: "object",
        properties: {
          issueId: { type: "string", description: "Issue ID" },
          body: { type: "string", description: "Comment body in Markdown" },
        },
        required: ["issueId", "body"],
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (caller, input) => {
      await deps.comment({
        id: String(input.issueId),
        body: String(input.body),
        actor: { kind: "session", sessionId: caller.sessionId },
      });
      return {
        issueId: String(input.issueId),
        uri: issueUri(String(input.issueId)),
      };
    },
  });
}
