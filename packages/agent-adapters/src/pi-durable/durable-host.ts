import type { RuntimeProviderConfig } from "@cocurdex/agent-core";
import { errorKindForLog } from "@cocurdex/shared";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  createRegistry,
  type Extension,
  Harness,
  type Registry,
  type Report,
} from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { logAdapterDiagnostic } from "../diagnostics";
import {
  createPiModelRuntime,
  resolvePiRuntimeModel,
} from "../pi-sdk/pi-model-runtime";
import { getPiAgentDir } from "../pi-sdk/pi-paths";
import { DurableAgentTools } from "./durable-agent-tools";
import { CocurdexRunDoc } from "./durable-docs";
import {
  ChatExtension,
  createAssistantExtension,
  createRunPolicy,
} from "./durable-extensions";
import { HistoryTools } from "./durable-history-tools";
import {
  DurableInteractions,
  type InteractionAnswer,
  type PendingInteraction,
} from "./durable-interactions";
import { DurableMcpServers } from "./durable-mcp";
import { WorkspaceResourceCache } from "./durable-resources";
import { SearchTools } from "./durable-search-tools";
import { openDurableStorage } from "./durable-store";

const CODEMODE_MEMORY_LIMIT_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_CODEMODE_WORKERS = 4;

export function createCodemodeWorkerLimiter(
  maxWorkers = DEFAULT_MAX_CODEMODE_WORKERS,
) {
  let active = 0;
  return {
    get active() {
      return active;
    },
    acquire(): () => void {
      if (active >= maxWorkers) {
        throw new Error(
          `All ${maxWorkers} codemode workers are busy. Retry after a running script finishes.`,
        );
      }
      active += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        active = Math.max(0, active - 1);
      };
    },
  };
}

function modelKey(provider: string, modelId: string) {
  return `${provider}\u0000${modelId}`;
}

/**
 * The extensions a durable conversation runs with, by session kind. Their names are stored with
 * each conversation, so they stay stable across releases.
 */
export interface DurableExtensions {
  assistant: Extension[];
  chat: Extension[];
}

/**
 * One durable Harness per user data directory, shared by every assistant and chat session. Its
 * conversations, runs, and tool calls live in cocurdex.sqlite, owned by the daemon process;
 * a run the daemon was stopped in resumes when the daemon opens it again.
 */
export class DurableHost {
  readonly agentDir: string;
  readonly agentTools: DurableAgentTools;
  readonly resources: WorkspaceResourceCache;
  readonly mcp: DurableMcpServers;
  private readonly registry: Registry = createRegistry();
  private readonly resolvedModels = new Map<string, Model<Api>>();
  private readonly codemodeSandbox: CodemodeSandbox;
  private runtime: ModelRuntime | null = null;
  private harnessPromise: Promise<Harness> | null = null;
  readonly extensions: DurableExtensions;
  readonly interactions = new DurableInteractions(
    () => this.harness(),
    (pending, answer) => this.rememberApproval(pending, answer),
  );

  constructor(private readonly userDataPath: string | undefined) {
    this.agentDir = getPiAgentDir(userDataPath);
    this.resources = new WorkspaceResourceCache(this.agentDir);
    this.agentTools = new DurableAgentTools((extension) =>
      this.registry.install(extension),
    );
    this.mcp = new DurableMcpServers(this.agentDir, (extension) =>
      this.registry.install(extension),
    );
    const workerLimiter = createCodemodeWorkerLimiter();
    this.codemodeSandbox = new CodemodeSandbox({
      memoryLimitBytes: CODEMODE_MEMORY_LIMIT_BYTES,
      acquireWorker: () => workerLimiter.acquire(),
    });
    const coding = createCodingTools();
    const codemode = createCodemodeExtension({
      sandbox: this.codemodeSandbox,
    });
    const toolSearch = createToolSearchExtension();
    const assistant = createAssistantExtension(this.resources);
    const runPolicy = createRunPolicy(this.interactions, (toolName) =>
      this.mcp.isReadOnlyTool(toolName),
    );
    for (const extension of [
      coding,
      SearchTools,
      HistoryTools,
      codemode,
      toolSearch,
      runPolicy,
      assistant,
      ChatExtension,
      this.agentTools.extension(),
    ]) {
      this.registry.install(extension);
    }
    this.extensions = {
      assistant: [
        coding,
        SearchTools,
        HistoryTools,
        codemode,
        toolSearch,
        assistant,
        runPolicy,
      ],
      chat: [ChatExtension],
    };
  }

  /** The Cocurdex tool extensions bound for `conversationId`. */
  agentToolExtensionsFor(
    conversationId: Parameters<DurableAgentTools["extensionNamesFor"]>[0],
  ) {
    return this.agentTools
      .extensionNamesFor(conversationId)
      .map((name) => this.extensionByName(name))
      .filter((extension): extension is Extension => extension !== undefined);
  }

  extensionByName(name: string) {
    return this.registry.snapshot().extension(name);
  }

  /** Keeps an "always allow" for the rest of the conversation, before the parked call wakes. */
  private async rememberApproval(
    pending: PendingInteraction,
    answer: NonNullable<InteractionAnswer>,
  ) {
    if (pending.kind !== "permission" || answer.kind !== "permission") return;
    if (!answer.allow || !answer.always) return;
    const harness = await this.harness();
    const conversation = await harness.conversation(
      pending.conversationId,
      BACKGROUND_CONTEXT,
    );
    await conversation?.commit(async (tx) => {
      const run = await tx.doc(CocurdexRunDoc, pending.conversationId);
      const kinds = new Set(run.approvedKinds ?? []);
      kinds.add(pending.approval);
      run.approvedKinds = [...kinds];
    }, BACKGROUND_CONTEXT);
  }

  /** The open Harness; after a storage error ends it, the next call opens a new one. */
  harness() {
    if (!this.harnessPromise) {
      const opening = this.open();
      this.harnessPromise = opening;
      const forget = () => {
        if (this.harnessPromise === opening) this.harnessPromise = null;
      };
      opening.then((harness) => {
        void harness.closed.then((end) => {
          if (end.kind !== "failed") return;
          logAdapterDiagnostic("warn", "pi-durable: harness failed", {
            errorKind: errorKindForLog(end.error),
          });
          forget();
        });
      }, forget);
    }
    return this.harnessPromise;
  }

  /**
   * Resolves the model a provider config names, with the user's edits and key, and makes it the
   * one generation gets for that provider and model ID.
   */
  async prepareModel(config: RuntimeProviderConfig) {
    const runtime = await this.modelRuntime([config.providerId]);
    const model = await resolvePiRuntimeModel(runtime, config);
    if (!model) {
      throw new Error(`Pi does not support provider api: ${config.api}`);
    }
    this.resolvedModels.set(modelKey(model.provider, model.id), model);
    return { provider: model.provider, modelId: model.id };
  }

  /** The model generation resolves for a conversation's model reference. */
  resolvedModel(provider: string, modelId: string) {
    return this.models().getModel(provider, modelId);
  }

  async close() {
    const opening = this.harnessPromise;
    this.harnessPromise = null;
    await Promise.allSettled([this.mcp.close(), this.codemodeSandbox.close()]);
    if (!opening) return;
    const harness = await opening.catch(() => null);
    await harness?.close(BACKGROUND_CONTEXT);
  }

  private async modelRuntime(providers: readonly string[]) {
    this.runtime ??= await createPiModelRuntime(this.userDataPath, {
      refresh: "cache",
      providers,
    });
    return this.runtime;
  }

  private models(): Models {
    const runtime = this.runtime;
    if (!runtime) {
      throw new Error("Pi models are not loaded yet");
    }
    const resolved = this.resolvedModels;
    return new Proxy(runtime, {
      get(target, property, receiver) {
        if (property === "getModel") {
          return (provider: string, modelId: string) =>
            resolved.get(modelKey(provider, modelId)) ??
            target.getModel(provider, modelId);
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as Models;
  }

  private async open() {
    process.env.PI_CODING_AGENT_DIR = this.agentDir;
    await this.modelRuntime([]);
    const storage = await openDurableStorage(this.userDataPath);
    const harness = await Harness.open(
      storage,
      {
        models: () => this.models(),
        registry: this.registry,
        settings: { afterFailedRun: "keep" },
        env: ({ cwd }) => (cwd ? new NodeExecutionEnv({ cwd }) : undefined),
        onReport: (report: Report) => {
          logAdapterDiagnostic("info", "pi-durable: report", {
            kind: report.kind,
            errorKind: errorKindForLog(report.error),
            message:
              report.error instanceof Error
                ? report.error.message
                : String(report.error),
          });
        },
      },
      BACKGROUND_CONTEXT,
    );
    logAdapterDiagnostic("info", "pi-durable: harness opened", {
      persistent: Boolean(this.userDataPath),
    });
    return harness;
  }
}

const hosts = new Map<string, DurableHost>();

export function getDurableHost(userDataPath: string | undefined) {
  const key = userDataPath ?? "";
  let host = hosts.get(key);
  if (!host) {
    host = new DurableHost(userDataPath);
    hosts.set(key, host);
  }
  return host;
}

export async function closeDurableHosts() {
  const all = [...hosts.values()];
  hosts.clear();
  await Promise.allSettled(all.map((host) => host.close()));
}
