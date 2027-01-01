import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
} from "@agentclientprotocol/sdk/unstable";
import type { CreateAgentSessionPayload } from "@cocurdex/agent-core";
import type { AgentQuestionOption } from "@cocurdex/shared";

type Answer = boolean | number | string | string[];

interface FormField {
  key: string;
  type: string;
  question: string;
  required: boolean;
  options: Array<AgentQuestionOption & { value: string }>;
  /** Companion text field that takes an answer outside the offered options. */
  otherKey: string | null;
}

const YES_LABEL = "Yes";
const NO_LABEL = "No";

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown) {
  return typeof value === "string" && value.trim() ? value : null;
}

function readOptions(schema: Record<string, unknown>): FormField["options"] {
  if (schema.type === "boolean") {
    return [YES_LABEL, NO_LABEL].map((label) => ({
      label,
      description: "",
      value: label,
    }));
  }
  const source =
    schema.type === "array" ? (asRecord(schema.items) ?? {}) : schema;
  const titled = source.oneOf ?? source.anyOf;
  if (Array.isArray(titled)) {
    return titled.flatMap((entry) => {
      const option = asRecord(entry);
      const value = option?.const;
      return typeof value === "string"
        ? [
            {
              label: asString(option?.title) ?? value,
              description: asString(option?.description) ?? "",
              value,
            },
          ]
        : [];
    });
  }
  return Array.isArray(source.enum)
    ? source.enum.flatMap((value) =>
        typeof value === "string"
          ? [{ label: value, description: "", value }]
          : [],
      )
    : [];
}

function readFields(request: CreateElicitationRequest): FormField[] {
  const schema = asRecord((request as Record<string, unknown>).requestedSchema);
  const properties = asRecord(schema?.properties) ?? {};
  const required = Array.isArray(schema?.required) ? schema.required : [];
  const companions = new Set(
    Object.keys(properties)
      .filter((key) => asRecord(properties[key])?.type !== "boolean")
      .map((key) => `${key}_other`)
      .filter((key) => asRecord(properties[key])?.type === "string"),
  );
  return Object.entries(properties).flatMap(([key, value]) => {
    const property = asRecord(value);
    if (!property || companions.has(key)) {
      return [];
    }
    return [
      {
        key,
        type: asString(property.type) ?? "string",
        question:
          asString(property.title) ?? asString(property.description) ?? key,
        required: required.includes(key),
        options: readOptions(property),
        otherKey: companions.has(`${key}_other`) ? `${key}_other` : null,
      },
    ];
  });
}

function readSelection(field: FormField, answer: string) {
  const byLength = [...field.options].sort(
    (left, right) => right.label.length - left.label.length,
  );
  const values: string[] = [];
  let rest = answer;
  while (rest) {
    const option = byLength.find(
      ({ label }) => rest === label || rest.startsWith(`${label}, `),
    );
    if (!option) break;
    values.push(option.value);
    rest = rest.slice(option.label.length).replace(/^, /, "");
  }
  return { values, rest };
}

function readAnswer(
  field: FormField,
  answer: string,
): Record<string, Answer> | null {
  if (field.type === "boolean") {
    return answer === YES_LABEL || answer === NO_LABEL
      ? { [field.key]: answer === YES_LABEL }
      : null;
  }
  if (field.type === "number" || field.type === "integer") {
    const value = Number(answer);
    const valid =
      field.type === "integer" ? Number.isInteger(value) : !Number.isNaN(value);
    return valid ? { [field.key]: value } : null;
  }
  if (field.options.length === 0) {
    return field.type === "string" ? { [field.key]: answer } : null;
  }

  const other = (text: string) =>
    field.otherKey && text ? { [field.otherKey]: text } : null;
  if (field.type === "array") {
    const { values, rest } = readSelection(field, answer);
    const extra = other(rest);
    return values.length > 0 || extra
      ? { ...(values.length > 0 ? { [field.key]: values } : {}), ...extra }
      : null;
  }
  const option = field.options.find(({ label }) => label === answer);
  return option ? { [field.key]: option.value } : other(answer);
}

/** Asks each field of an ACP form elicitation as its own question. */
export async function requestAcpElicitation(
  payload: CreateAgentSessionPayload,
  request: CreateElicitationRequest,
): Promise<CreateElicitationResponse> {
  const fields = request.mode === "form" ? readFields(request) : [];
  if (fields.length === 0 || !payload.requestQuestion) {
    return { action: "cancel" };
  }

  const requestId =
    asString((request as Record<string, unknown>).toolCallId) ??
    crypto.randomUUID();
  const content: Record<string, Answer> = {};
  for (const field of fields) {
    const answer = await payload.requestQuestion({
      id: `${requestId}:${field.key}`,
      sessionId: payload.session.id,
      providerId: payload.session.agentType,
      question: field.question,
      ...(field.options.length > 0
        ? {
            options: field.options.map(({ label, description }) => ({
              label,
              description,
            })),
          }
        : {}),
      multiSelect: field.type === "array",
    });
    const value = answer ? readAnswer(field, answer) : null;
    if (value) {
      Object.assign(content, value);
    } else if (field.required) {
      return { action: "cancel" };
    }
  }
  return Object.keys(content).length > 0
    ? { action: "accept", content }
    : { action: "cancel" };
}
