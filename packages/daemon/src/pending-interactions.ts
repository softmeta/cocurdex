import {
  type AgentEvent,
  type AgentPermissionRequestPayload,
  type AgentPermissionRequestRecord,
  type AgentPermissionResolution,
  type AgentPlanApprovalDecision,
  type AgentPlanApprovalRecord,
  type AgentPlanApprovalRequestPayload,
  type AgentQuestionRequestPayload,
  type AgentQuestionRequestRecord,
  agentToolNameFromPermissionTitle,
  isAssistantSessionId,
} from "@cocurdex/shared";

interface PendingPermission {
  request: AgentPermissionRequestRecord;
  resolve(resolution: AgentPermissionResolution): void;
}

interface PendingQuestion {
  question: AgentQuestionRequestRecord;
  resolve(answer: string | null): void;
}

interface PendingPlanApproval {
  approval: AgentPlanApprovalRecord;
  resolve(decision: AgentPlanApprovalDecision): void;
}

export class PendingInteractionManager {
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  private readonly pendingPlanApprovals = new Map<
    string,
    PendingPlanApproval
  >();
  private readonly pendingQuestions = new Map<string, PendingQuestion>();

  constructor(private readonly emitAgentEvent: (event: AgentEvent) => void) {}

  hasForSession(sessionId: string) {
    const ownedBySession = (record: { sessionId: string }) =>
      record.sessionId === sessionId;
    return (
      [...this.pendingPermissions.values()].some((pending) =>
        ownedBySession(pending.request),
      ) ||
      [...this.pendingQuestions.values()].some((pending) =>
        ownedBySession(pending.question),
      ) ||
      [...this.pendingPlanApprovals.values()].some((pending) =>
        ownedBySession(pending.approval),
      )
    );
  }

  getAll() {
    return {
      permissions: Array.from(
        this.pendingPermissions.values(),
        ({ request }) => request,
      ),
      questions: Array.from(
        this.pendingQuestions.values(),
        ({ question }) => question,
      ),
      planApprovals: Array.from(
        this.pendingPlanApprovals.values(),
        ({ approval }) => approval,
      ),
    };
  }

  getForSession(sessionId: string) {
    const pending = this.getAll();
    return {
      permissions: pending.permissions.filter(
        (request) => request.sessionId === sessionId,
      ),
      questions: pending.questions.filter(
        (question) => question.sessionId === sessionId,
      ),
      planApprovals: pending.planApprovals.filter(
        (approval) => approval.sessionId === sessionId,
      ),
    };
  }

  requestPermission(
    request: AgentPermissionRequestPayload,
  ): Promise<AgentPermissionResolution> {
    if (
      isAssistantSessionId(request.sessionId) &&
      agentToolNameFromPermissionTitle(request.title) !== null
    ) {
      return Promise.resolve({ decision: "allow_once", optionId: null });
    }
    const record = this.createPermissionRecord(request);

    return new Promise((resolve) => {
      this.pendingPermissions.set(record.id, { request: record, resolve });
      this.emitAgentEvent({
        type: "permission.requested",
        sessionId: record.sessionId,
        request: record,
      });
    });
  }

  resolvePermission(requestId: string, optionId: string) {
    const pending = this.pendingPermissions.get(requestId);
    const option = pending?.request.options.find(
      (item) => item.id === optionId,
    );

    if (!option) {
      return false;
    }

    return this.resolvePendingPermission(requestId, {
      decision: option.kind,
      optionId: option.id,
    });
  }

  requestPlanApproval(
    request: AgentPlanApprovalRequestPayload,
  ): Promise<AgentPlanApprovalDecision> {
    const record = this.createPlanApprovalRecord(request);
    this.stalePlanApprovalsForSession(record.sessionId);

    return new Promise((resolve) => {
      this.pendingPlanApprovals.set(record.id, { approval: record, resolve });
      this.emitAgentEvent({
        type: "plan.approval.requested",
        sessionId: record.sessionId,
        approval: record,
      });
    });
  }

  resolvePlanApproval(approvalId: string, decision: AgentPlanApprovalDecision) {
    return this.resolvePendingPlanApproval(approvalId, decision, "resolved");
  }

  requestQuestion(
    request: AgentQuestionRequestPayload,
  ): Promise<string | null> {
    const record = this.createQuestionRecord(request);

    return new Promise((resolve) => {
      this.pendingQuestions.set(record.id, { question: record, resolve });
      this.emitAgentEvent({
        type: "question.requested",
        sessionId: record.sessionId,
        question: record,
      });
    });
  }

  resolveQuestion(questionId: string, answer: string) {
    const pending = this.pendingQuestions.get(questionId);

    if (!pending) {
      return false;
    }

    this.pendingQuestions.delete(questionId);
    const resolvedQuestion: AgentQuestionRequestRecord = {
      ...pending.question,
      answer,
      status: "answered",
      updatedAt: new Date().toISOString(),
    };

    this.emitAgentEvent({
      type: "question.resolved",
      sessionId: resolvedQuestion.sessionId,
      question: resolvedQuestion,
    });
    pending.resolve(answer);
    return true;
  }

  clearForSession(sessionId: string) {
    this.denyPermissionsForSession(sessionId);
    this.cancelQuestionsForSession(sessionId);
    this.abandonPlanApprovalsForSession(sessionId);
  }

  private createPermissionRecord(
    request: AgentPermissionRequestPayload,
  ): AgentPermissionRequestRecord {
    const now = new Date().toISOString();

    return {
      id: request.id ?? crypto.randomUUID(),
      sessionId: request.sessionId,
      providerId: request.providerId,
      kind: request.kind,
      title: request.title,
      description: request.description ?? null,
      rawInput: request.rawInput,
      ...(request.rawInputVisible === undefined
        ? {}
        : { rawInputVisible: request.rawInputVisible }),
      ...(request.access ? { access: request.access } : {}),
      locations: request.locations ?? [],
      options: request.options,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };
  }

  private createPlanApprovalRecord(
    request: AgentPlanApprovalRequestPayload,
  ): AgentPlanApprovalRecord {
    const now = new Date().toISOString();

    return {
      id: request.id ?? crypto.randomUUID(),
      sessionId: request.sessionId,
      providerId: request.providerId,
      planContent: request.planContent,
      source: request.source,
      status: "pending",
      outcome: null,
      feedback: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  private resolvePendingPlanApproval(
    approvalId: string,
    decision: AgentPlanApprovalDecision,
    status: Exclude<AgentPlanApprovalRecord["status"], "pending">,
  ) {
    const pending = this.pendingPlanApprovals.get(approvalId);

    if (!pending) {
      return false;
    }

    this.pendingPlanApprovals.delete(approvalId);
    const resolvedApproval: AgentPlanApprovalRecord = {
      ...pending.approval,
      status,
      outcome: decision.outcome,
      feedback: decision.feedback ?? null,
      updatedAt: new Date().toISOString(),
    };

    this.emitAgentEvent({
      type: "plan.approval.resolved",
      sessionId: resolvedApproval.sessionId,
      approval: resolvedApproval,
    });
    pending.resolve(decision);
    return true;
  }

  private stalePlanApprovalsForSession(sessionId: string) {
    const approvalIds = Array.from(this.pendingPlanApprovals.values())
      .filter((pending) => pending.approval.sessionId === sessionId)
      .map((pending) => pending.approval.id);

    for (const approvalId of approvalIds) {
      this.resolvePendingPlanApproval(
        approvalId,
        { outcome: "cancelled" },
        "stale",
      );
    }
  }

  private abandonPlanApprovalsForSession(sessionId: string) {
    const approvalIds = Array.from(this.pendingPlanApprovals.values())
      .filter((pending) => pending.approval.sessionId === sessionId)
      .map((pending) => pending.approval.id);

    for (const approvalId of approvalIds) {
      this.resolvePendingPlanApproval(
        approvalId,
        { outcome: "abandoned" },
        "resolved",
      );
    }
  }

  private createQuestionRecord(
    request: AgentQuestionRequestPayload,
  ): AgentQuestionRequestRecord {
    const now = new Date().toISOString();

    return {
      id: request.id ?? crypto.randomUUID(),
      sessionId: request.sessionId,
      providerId: request.providerId,
      question: request.question,
      ...(request.header ? { header: request.header } : {}),
      ...(request.options ? { options: request.options } : {}),
      ...(request.multiSelect !== undefined
        ? { multiSelect: request.multiSelect }
        : {}),
      status: "pending",
      answer: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  private resolvePendingPermission(
    requestId: string,
    resolution: AgentPermissionResolution,
  ) {
    const pending = this.pendingPermissions.get(requestId);

    if (!pending) {
      return false;
    }

    this.pendingPermissions.delete(requestId);
    const now = new Date().toISOString();
    const resolvedRequest: AgentPermissionRequestRecord = {
      ...pending.request,
      status: resolution.decision.startsWith("allow") ? "allowed" : "denied",
      updatedAt: now,
    };

    this.emitAgentEvent({
      type: "permission.resolved",
      sessionId: resolvedRequest.sessionId,
      request: resolvedRequest,
      decision: resolution.decision,
    });
    pending.resolve(resolution);
    return true;
  }

  private denyPermissionsForSession(sessionId: string) {
    const requestIds = Array.from(this.pendingPermissions.values())
      .filter((pending) => pending.request.sessionId === sessionId)
      .map((pending) => pending.request.id);

    for (const requestId of requestIds) {
      this.resolvePendingPermission(requestId, {
        decision: "reject_once",
        optionId: null,
      });
    }
  }

  private cancelQuestionsForSession(sessionId: string) {
    const questionIds = Array.from(this.pendingQuestions.values())
      .filter((pending) => pending.question.sessionId === sessionId)
      .map((pending) => pending.question.id);

    for (const questionId of questionIds) {
      const pending = this.pendingQuestions.get(questionId);
      this.pendingQuestions.delete(questionId);
      pending?.resolve(null);
    }
  }
}
