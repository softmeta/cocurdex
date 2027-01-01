import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { tmpdir } from "node:os";
import { logAdapterDiagnostic } from "../diagnostics";
import {
  buildChildProcessEnv,
  shutdownChildProcess,
  spawnCommand,
} from "../shared";
import { readLines } from "../shared/line-reader";

type RequestId = number;

interface RpcRequest {
  method: string;
  id: RequestId;
  params?: unknown;
}

interface RpcNotification {
  method: string;
  params?: unknown;
}

interface RpcSuccess {
  id: RequestId;
  result: unknown;
}

interface RpcFailure {
  id: RequestId;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

type RpcMessage = RpcNotification | RpcSuccess | RpcFailure | RpcRequest;

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export interface CodexAppServerNotification {
  method: string;
  params?: unknown;
}

export interface CodexAppServerRequest {
  method: string;
  params?: unknown;
}

export interface CodexAppServerClientOptions {
  clientName: string;
  clientTitle: string;
  clientVersion: string;
  onNotification(notification: CodexAppServerNotification): void;
  onServerRequest?(request: CodexAppServerRequest): Promise<unknown> | unknown;
  onError(error: Error): void;
}

export interface ThreadStartResult {
  thread: {
    id: string;
    name?: string | null;
  };
  collaborationMode?: { mode?: string } | null;
}

export interface TurnStartResult {
  turn: {
    id: string;
    status: string;
  };
}

export interface CodexModelListResult {
  data: Array<{
    id: string;
    model: string;
    displayName: string;
    description: string;
    hidden: boolean;
    defaultReasoningEffort: string;
    supportedReasoningEfforts: Array<{
      reasoningEffort: string;
      description: string;
    }>;
    serviceTiers?: Array<{
      id: string;
      name: string;
      description: string;
    }>;
    additionalSpeedTiers?: string[];
    inputModalities?: string[];
    isDefault: boolean;
  }>;
  nextCursor: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const STDIN_FAILURE_GRACE_MS = 1_000;

export class CodexAppServerClient {
  #nextId = 0;
  #pendingRequests = new Map<RequestId, PendingRequest>();
  #process: ChildProcessWithoutNullStreams;
  #stopReading: () => void;
  #ready: Promise<void>;
  #closed = false;
  #failure: Error | null = null;
  #options: CodexAppServerClientOptions;

  constructor(options: CodexAppServerClientOptions) {
    this.#options = options;
    this.#process = spawnCommand("codex", ["app-server"], {
      cwd: tmpdir(),
      env: buildChildProcessEnv(process.env),
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcessWithoutNullStreams;
    this.#stopReading = readLines(this.#process.stdout, (line) =>
      this.#handleLine(line),
    );
    this.#bindProcessEvents();
    this.#ready = this.#initialize();
    this.#ready.catch(() => undefined);
  }

  get failed() {
    return this.#failure !== null;
  }

  async startThread(
    params: Record<string, unknown>,
  ): Promise<ThreadStartResult> {
    const result = await this.#request("thread/start", params);

    if (!isRecord(result) || !isRecord(result.thread)) {
      throw new Error(
        "Codex app-server returned an invalid thread/start result",
      );
    }

    return result as unknown as ThreadStartResult;
  }

  async resumeThread(
    params: Record<string, unknown>,
  ): Promise<ThreadStartResult> {
    const result = await this.#request("thread/resume", params);

    if (!isRecord(result) || !isRecord(result.thread)) {
      throw new Error(
        "Codex app-server returned an invalid thread/resume result",
      );
    }

    return result as unknown as ThreadStartResult;
  }

  async forkThread(
    params: Record<string, unknown>,
  ): Promise<ThreadStartResult> {
    const result = await this.#request("thread/fork", params);

    if (!isRecord(result) || !isRecord(result.thread)) {
      throw new Error(
        "Codex app-server returned an invalid thread/fork result",
      );
    }

    return result as unknown as ThreadStartResult;
  }

  async injectItems(params: {
    threadId: string;
    items: readonly unknown[];
  }): Promise<void> {
    await this.#request("thread/inject_items", params);
  }

  async startTurn(params: Record<string, unknown>): Promise<TurnStartResult> {
    const result = await this.#request("turn/start", params);

    if (!isRecord(result) || !isRecord(result.turn)) {
      throw new Error("Codex app-server returned an invalid turn/start result");
    }

    return result as unknown as TurnStartResult;
  }

  async steerTurn(params: Record<string, unknown>): Promise<void> {
    await this.#request("turn/steer", params);
  }

  async listModels(
    params: Record<string, unknown> = {},
  ): Promise<CodexModelListResult> {
    const result = await this.#request("model/list", params);

    if (!isRecord(result) || !Array.isArray(result.data)) {
      throw new Error("Codex app-server returned an invalid model/list result");
    }

    return result as unknown as CodexModelListResult;
  }

  async interruptTurn(threadId: string, turnId: string): Promise<void> {
    await this.#request("turn/interrupt", { threadId, turnId });
  }

  async setThreadName(threadId: string, name: string): Promise<void> {
    await this.#request("thread/name/set", { threadId, name });
  }

  async request(method: string, params?: unknown): Promise<unknown> {
    return this.#request(method, params);
  }

  async unsubscribeThread(threadId: string): Promise<void> {
    await this.#request("thread/unsubscribe", { threadId });
  }

  dispose() {
    if (this.#closed) {
      return;
    }

    this.#closed = true;
    this.#stopReading();
    void shutdownChildProcess(this.#process).catch((error: unknown) =>
      logAdapterDiagnostic("warn", "[CodexAppServer] shutdown failed", {
        error: toErrorMessage(error),
      }),
    );
    this.#rejectPending(new Error("Codex app-server client disposed"));
  }

  async #initialize() {
    await this.#request("initialize", {
      clientInfo: {
        name: this.#options.clientName,
        title: this.#options.clientTitle,
        version: this.#options.clientVersion,
      },
      capabilities: {
        experimentalApi: true,
      },
    });
    this.#notify("initialized", {});
  }

  #bindProcessEvents() {
    this.#process.stderr.on("data", (chunk) => {
      const message = chunk.toString().trim();

      if (message) {
        logAdapterDiagnostic("info", "[CodexAppServer] stderr", {
          messageLength: message.length,
        });
      }
    });

    this.#process.stdin.on("error", (error) => {
      const timer = setTimeout(() => this.#fail(error), STDIN_FAILURE_GRACE_MS);
      timer.unref?.();
    });

    this.#process.on("error", (error) => {
      const normalized =
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? new Error(
              "Codex CLI not found. Install it (npm install -g @openai/codex) and make sure `codex` is on PATH.",
            )
          : error;
      this.#fail(normalized);
    });

    this.#process.on("exit", (code, signal) => {
      const detail = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`;
      this.#fail(new Error(`Codex app-server exited with ${detail}`));
    });
  }

  #fail(error: Error) {
    if (this.#closed || this.#failure) {
      return;
    }

    this.#failure = error;
    this.#options.onError(error);
    this.#rejectPending(error);
    void shutdownChildProcess(this.#process).catch(() => undefined);
  }

  async #request(method: string, params?: unknown): Promise<unknown> {
    if (method !== "initialize") {
      await this.#ready;
    }

    if (this.#failure) {
      throw this.#failure;
    }

    const id = this.#nextId++;
    const request: RpcRequest = { method, id, params };

    return new Promise((resolve, reject) => {
      this.#pendingRequests.set(id, { resolve, reject });
      this.#write(request);
    });
  }

  #notify(method: string, params?: unknown) {
    this.#write({ method, params });
  }

  #write(message: RpcRequest | RpcNotification | RpcSuccess | RpcFailure) {
    if (this.#closed || this.#failure) {
      return;
    }

    this.#process.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #handleLine(line: string) {
    let message: RpcMessage;

    try {
      message = JSON.parse(line) as RpcMessage;
    } catch {
      logAdapterDiagnostic("warn", "[CodexAppServer] skipped non-JSON output", {
        lineLength: line.length,
      });
      return;
    }

    if (typeof message !== "object" || message === null) {
      return;
    }

    if ("id" in message && ("result" in message || "error" in message)) {
      this.#handleResponse(message);
      return;
    }

    if ("id" in message && "method" in message) {
      this.#handleServerRequest(message);
      return;
    }

    if ("method" in message) {
      this.#options.onNotification(message);
    }
  }

  #handleResponse(message: RpcSuccess | RpcFailure) {
    const pending = this.#pendingRequests.get(message.id);

    if (!pending) {
      return;
    }

    this.#pendingRequests.delete(message.id);

    if ("error" in message) {
      pending.reject(new Error(message.error.message));
      return;
    }

    pending.resolve(message.result);
  }

  #handleServerRequest(message: RpcRequest) {
    void this.#resolveServerRequest(message);
  }

  async #resolveServerRequest(message: RpcRequest) {
    if (!this.#options.onServerRequest) {
      this.#writeUnsupportedRequest(message);
      return;
    }

    try {
      const result = await this.#options.onServerRequest({
        method: message.method,
        params: message.params,
      });
      this.#write({ id: message.id, result });
    } catch (error) {
      this.#write({
        id: message.id,
        error: {
          code: -32000,
          message: toErrorMessage(error),
        },
      });
    }
  }

  #writeUnsupportedRequest(message: RpcRequest) {
    this.#write({
      id: message.id,
      error: {
        code: -32601,
        message: `Unsupported app-server request: ${message.method}`,
      },
    });
  }

  #rejectPending(error: Error) {
    for (const pending of this.#pendingRequests.values()) {
      pending.reject(error);
    }

    this.#pendingRequests.clear();
  }
}
