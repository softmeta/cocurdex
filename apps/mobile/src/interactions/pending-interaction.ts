import type {
  AgentPermissionRequestRecord,
  AgentPlanApprovalRecord,
  AgentQuestionRequestRecord,
  SessionInteractionSnapshot,
} from "@cocurdex/shared";

export type PendingInteraction =
  | { kind: "permission"; record: AgentPermissionRequestRecord }
  | { kind: "question"; record: AgentQuestionRequestRecord }
  | { kind: "plan"; record: AgentPlanApprovalRecord };

export function pendingInteraction(
  interactions: SessionInteractionSnapshot,
): PendingInteraction | null {
  const candidates: PendingInteraction[] = [
    ...interactions.permissions
      .filter((record) => record.status === "pending")
      .map((record) => ({ kind: "permission" as const, record })),
    ...interactions.questions
      .filter((record) => record.status === "pending")
      .map((record) => ({ kind: "question" as const, record })),
    ...interactions.planApprovals
      .filter((record) => record.status === "pending")
      .map((record) => ({ kind: "plan" as const, record })),
  ];
  candidates.sort((left, right) =>
    left.record.createdAt.localeCompare(right.record.createdAt),
  );
  return candidates[0] ?? null;
}
