import {
  type PullRequestChecks,
  type PullRequestState,
  ReasonError,
} from "@cocurdex/shared";
import { z } from "zod";

/** Reads pull requests of one code host. */
export interface PullRequestProvider {
  id: string;
  /** The canonical target, or null when the reference is not this provider's. */
  parse(reference: string): string | null;
  read(target: string, token: string | null): Promise<PullRequestState>;
}

/** The host wants a sign-in, or this account may not see the pull request. */
export class PullRequestAccessError extends ReasonError {
  constructor(message: string) {
    super("wait.unavailable", message);
  }
}

const API = "https://api.github.com";
const PAGE = 100;
const MAX_PAGES = 10;
const TIMEOUT_MS = 20_000;

const pullSchema = z.object({
  state: z.string(),
  merged: z.boolean().optional(),
  merged_at: z.string().nullish(),
  head: z.object({ sha: z.string() }),
});
const checkRunsSchema = z.object({
  total_count: z.number(),
  check_runs: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullish(),
    }),
  ),
});
const statusSchema = z.object({
  statuses: z.array(z.object({ context: z.string(), state: z.string() })),
});
const reviewsSchema = z.array(
  z.object({
    id: z.number(),
    state: z.string(),
    user: z.object({ login: z.string() }).nullish(),
  }),
);

export interface CheckResult {
  name: string;
  state: "pending" | "passed" | "failed" | "skipped";
}

export function summarizeChecks(results: readonly CheckResult[]): {
  checks: PullRequestChecks;
  failedChecks: string[];
} {
  const failedChecks = results
    .filter((result) => result.state === "failed")
    .map((result) => result.name);
  const any = (state: CheckResult["state"]) =>
    results.some((result) => result.state === state);
  if (results.length === 0) return { checks: "none", failedChecks };
  if (any("pending")) return { checks: "pending", failedChecks };
  if (any("failed")) return { checks: "failed", failedChecks };
  return { checks: any("passed") ? "passed" : "skipped", failedChecks };
}

function runState(
  status: string,
  conclusion: string | null | undefined,
): CheckResult["state"] {
  if (status !== "completed") return "pending";
  if (conclusion === "success" || conclusion === "neutral") return "passed";
  return conclusion === "skipped" ? "skipped" : "failed";
}

function statusState(state: string): CheckResult["state"] {
  if (state === "pending") return "pending";
  return state === "success" ? "passed" : "failed";
}

const REFERENCE =
  /^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\/pull\/|#)(\d+)(?:[/?#].*)?$/;

export function createGitHubPullRequests(
  fetchImpl: typeof fetch = fetch,
): PullRequestProvider {
  /** Unchanged answers to conditional requests do not count against the rate limit. */
  const cache = new Map<string, { etag: string; body: unknown }>();

  async function get<T>(
    path: string,
    token: string | null,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const cached = cache.get(path);
    const response = await fetchImpl(`${API}${path}`, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "cocurdex",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(cached ? { "If-None-Match": cached.etag } : {}),
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 304 && cached) return schema.parse(cached.body);
    const limited =
      response.status === 429 ||
      response.headers.get("x-ratelimit-remaining") === "0";
    if ([401, 403, 404].includes(response.status) && !limited) {
      throw new PullRequestAccessError(
        "GitHub does not show this pull request to the signed-in account.",
      );
    }
    if (!response.ok) {
      throw new ReasonError(
        "wait.readFailed",
        `GitHub answered ${response.status}`,
      );
    }
    const body: unknown = await response.json();
    const etag = response.headers.get("etag");
    if (etag) cache.set(path, { etag, body });
    return schema.parse(body);
  }

  async function checkRuns(repo: string, sha: string, token: string | null) {
    const results: CheckResult[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const answer = await get(
        `/repos/${repo}/commits/${sha}/check-runs?per_page=${PAGE}&page=${page}`,
        token,
        checkRunsSchema,
      );
      results.push(
        ...answer.check_runs.map((run) => ({
          name: run.name,
          state: runState(run.status, run.conclusion),
        })),
      );
      if (results.length >= answer.total_count) break;
      if (answer.check_runs.length === 0) break;
    }
    return results;
  }

  async function latestReview(
    repo: string,
    number: string,
    token: string | null,
  ) {
    let latest: PullRequestState["latestReview"] = null;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const reviews = await get(
        `/repos/${repo}/pulls/${number}/reviews?per_page=${PAGE}&page=${page}`,
        token,
        reviewsSchema,
      );
      const last = reviews.at(-1);
      if (last) {
        latest = {
          id: String(last.id),
          author: last.user?.login ?? "Someone",
          verdict: last.state.toLowerCase().replaceAll("_", " "),
        };
      }
      if (reviews.length < PAGE) break;
    }
    return latest;
  }

  return {
    id: "github",
    parse(reference) {
      const match = REFERENCE.exec(reference.trim());
      return match ? `${match[1]}/${match[2]}#${match[3]}` : null;
    },
    async read(target, token) {
      const [repo = "", number = ""] = target.split("#");
      const pull = await get(
        `/repos/${repo}/pulls/${number}`,
        token,
        pullSchema,
      );
      const sha = pull.head.sha;
      const [runs, combined, review] = await Promise.all([
        checkRuns(repo, sha, token),
        get(
          `/repos/${repo}/commits/${sha}/status?per_page=${PAGE}`,
          token,
          statusSchema,
        ),
        latestReview(repo, number, token),
      ]);
      const merged = pull.merged === true || Boolean(pull.merged_at);
      return {
        state: merged ? "merged" : pull.state === "closed" ? "closed" : "open",
        headSha: sha,
        ...summarizeChecks([
          ...runs,
          ...combined.statuses.map((status) => ({
            name: status.context,
            state: statusState(status.state),
          })),
        ]),
        latestReview: review,
      };
    },
  };
}
