import type { CreateAgentSessionPayload } from "@cocurdex/agent-core";
import type { AgentQuestionOption } from "@cocurdex/shared";
import type { CodexAppServerRequest } from "./codex-app-server-client";
import { isRecord } from "./codex-app-server-events";

const requestUserInputMethod = "item/tool/requestUserInput";

interface CodexUserInputQuestion {
  id: string;
  question: string;
  header: string | null;
  options: AgentQuestionOption[];
}

function getString(value: unknown) {
  return typeof value === "string" ? value : null;
}

function parseQuestions(params: unknown): CodexUserInputQuestion[] {
  if (!isRecord(params) || !Array.isArray(params.questions)) {
    return [];
  }

  return params.questions.flatMap((question) => {
    if (!isRecord(question)) {
      return [];
    }

    const id = getString(question.id);
    const text = getString(question.question);

    if (!id || !text) {
      return [];
    }

    const options = Array.isArray(question.options)
      ? question.options.flatMap((option) => {
          const label = isRecord(option) ? getString(option.label) : null;
          return label
            ? [{ label, description: getString(option.description) ?? "" }]
            : [];
        })
      : [];

    return [
      { id, question: text, header: getString(question.header), options },
    ];
  });
}

export function canHandleCodexQuestionRequest(method: string) {
  return method === requestUserInputMethod;
}

export async function requestCodexQuestion(
  payload: CreateAgentSessionPayload,
  request: CodexAppServerRequest,
) {
  const questions = parseQuestions(request.params);

  if (questions.length === 0) {
    throw new Error(`Unsupported Codex question payload: ${request.method}`);
  }

  const itemId = isRecord(request.params)
    ? getString(request.params.itemId)
    : null;
  const answers: Record<string, { answers: string[] }> = {};

  for (const question of questions) {
    const answer = await payload.requestQuestion?.({
      id: itemId ? `${itemId}:${question.id}` : question.id,
      sessionId: payload.session.id,
      providerId: "codex",
      question: question.question,
      ...(question.header ? { header: question.header } : {}),
      ...(question.options.length > 0 ? { options: question.options } : {}),
    });

    if (typeof answer === "string" && answer.length > 0) {
      answers[question.id] = { answers: [answer] };
    }
  }

  return { answers };
}
