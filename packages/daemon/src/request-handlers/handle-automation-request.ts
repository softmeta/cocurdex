import type {
  DaemonMethod,
  DaemonRequest,
  DaemonResultByMethod,
} from "@cocurdex/rpc";
import type { DaemonRequestContext } from "../host-access/request-context";
import type { CocurdexDaemonService } from "../service";
import { assertLocalPrincipal } from "./principal-guards";

const AUTOMATION_PREFIXES = [
  "agentRequest.",
  "agentRole.",
  "application.",
  "delegation.",
  "followUp.",
  "inbox.",
  "memory.",
  "personalAgent.",
  "routine.",
  "scriptRun.",
  "team.",
  "teamTemplate.",
] as const;

const USER_ACTOR = { kind: "user" } as const;

type AutomationMethod = Extract<
  DaemonMethod,
  `${(typeof AUTOMATION_PREFIXES)[number]}${string}`
>;

type MemoryMethod = Extract<AutomationMethod, `memory.${string}`>;

export function isAutomationRequest(
  request: DaemonRequest,
): request is DaemonRequest<AutomationMethod> {
  return AUTOMATION_PREFIXES.some((prefix) =>
    request.method.startsWith(prefix),
  );
}

function isMemoryRequest(
  request: DaemonRequest<AutomationMethod>,
): request is DaemonRequest<MemoryMethod> {
  return request.method.startsWith("memory.");
}

function remoteSender(
  service: CocurdexDaemonService,
  context: DaemonRequestContext,
  requesterName: string,
) {
  const { principal } = context;
  const device =
    principal.kind === "device"
      ? service.hostAccess
          .listDevices()
          .find((candidate) => candidate.id === principal.deviceId)
      : null;
  return {
    hostName: device?.label ?? service.hostAccess.identity().name,
    senderName: requesterName.trim() || "Assistant",
  };
}

export async function handleAutomationRequest(
  service: CocurdexDaemonService,
  request: DaemonRequest<AutomationMethod>,
  context: DaemonRequestContext,
): Promise<DaemonResultByMethod[AutomationMethod]> {
  if (isMemoryRequest(request)) {
    return handleMemoryRequest(service, request, context);
  }
  switch (request.method) {
    case "agentRole.list":
      return service.listAgentRoles();
    case "agentRole.get":
      return service.getAgentRole(request.params.id);
    case "agentRole.save":
      return service.saveAgentRole(request.params);
    case "agentRole.delete":
      await service.deleteAgentRole(request.params.id);
      return null;
    case "application.list":
      return service.applications.list();
    case "application.add":
      return service.applications.add(request.params);
    case "application.update":
      return service.applications.update(request.params);
    case "application.remove":
      await service.applications.remove(request.params.id);
      return null;
    case "application.check":
      return service.applications.check(request.params.id);
    case "application.logout":
      return service.applications.logout(request.params.id);
    case "application.login.start":
      return service.applications.startLogin(request.params.id);
    case "application.login.wait":
      return service.applications.waitLogin(
        request.params.id,
        request.params.loginId,
      );
    case "application.login.cancel":
      service.applications.cancelLogin(
        request.params.id,
        request.params.loginId,
      );
      return null;
    case "application.login.return":
      service.applications.submitRedirect(
        request.params.id,
        request.params.loginId,
        request.params.url,
      );
      return null;
    case "application.tools":
      return service.applications.tools(request.params.id);
    case "application.read":
      return service.applications.read(
        request.params.id,
        request.params.tool,
        request.params.args,
      );
    case "application.call":
      return service.applications.call(
        request.params.id,
        request.params.tool,
        request.params.args,
      );
    case "team.get":
      return service.team.get(request.params.leadSessionId);
    case "team.create":
      return service.team.create(request.params);
    case "team.spawn": {
      const { leadSessionId, ...payload } = request.params;
      return service.team.spawn(leadSessionId, payload);
    }
    case "team.stopMember":
      return service.team.stopMember(
        request.params.teamId,
        request.params.sessionId,
      );
    case "team.stop":
      return service.team.stop(request.params.teamId);
    case "team.spawnTemplate": {
      const { leadSessionId, ...payload } = request.params;
      return service.team.spawnTemplate(leadSessionId, payload);
    }
    case "teamTemplate.list":
      return service.team.listTemplates();
    case "teamTemplate.save":
      return service.team.saveTemplate(request.params);
    case "teamTemplate.delete":
      await service.team.deleteTemplate(request.params.id);
      return null;
    case "scriptRun.create":
      return service.scriptRuns.create(request.params);
    case "scriptRun.start":
      return service.scriptRuns.start(request.params);
    case "scriptRun.cancel":
      return service.scriptRuns.cancel(request.params.runId);
    case "scriptRun.get":
      return service.scriptRuns.get(request.params.runId);
    case "scriptRun.list":
      return service.scriptRuns.list(request.params);
    case "scriptRun.settings.get":
      return service.scriptRuns.getSettings();
    case "scriptRun.settings.save":
      return service.scriptRuns.saveSettings(request.params);
    case "personalAgent.list":
      return service.personalAgents.list();
    case "personalAgent.draft":
      return service.personalAgents.draft(request.params);
    case "personalAgent.create":
      return service.personalAgents.create(request.params);
    case "personalAgent.ensureDefault":
      return service.personalAgents.ensureDefault(request.params);
    case "personalAgent.greet":
      return service.personalAgents.greet(request.params);
    case "personalAgent.update":
      return service.personalAgents.update(request.params);
    case "personalAgent.duplicate":
      return service.personalAgents.duplicate(request.params);
    case "personalAgent.delete":
      await service.personalAgents.delete(request.params.id);
      return null;
    case "personalAgent.work.catalog":
      return service.delegations.catalog(request.params);
    case "personalAgent.work.list":
      return service.delegations.list(request.params.personaId);
    case "personalAgent.work.start":
      return service.delegations.start(request.params);
    case "personalAgent.work.send":
      return service.delegations.send(request.params);
    case "personalAgent.work.stop":
      return service.delegations.stop(request.params);
    case "personalAgent.work.handBack":
      return service.delegations.handBack(request.params);
    case "personalAgent.work.archive":
      return service.delegations.archive(request.params);
    case "personalAgent.actions.list":
      return service.applicationActions.list(request.params);
    case "personalAgent.applicationRule.list":
      return service.applicationActions.rules(request.params.personaId);
    case "personalAgent.applicationRule.set":
      return service.applicationActions.setRule(request.params);
    case "personalAgent.goal.assign":
      return service.goals.assign(
        request.params.goal,
        request.params.personaId,
        USER_ACTOR,
      );
    case "personalAgent.cleanup.list":
      return service.workCleanup();
    case "personalAgent.metrics.get":
      return service.assistantMetrics.report(
        request.params.personaId,
        request.params.days ?? undefined,
      );
    case "personalAgent.queue.get":
      return service.assistantQueue();
    case "personalAgent.queue.setPaused":
      return service.setAssistantQueuePaused(request.params.paused);
    case "personalAgent.wait.list":
      return service.waits.list(request.params);
    case "personalAgent.wait.create":
      return service.waits.create(request.params);
    case "personalAgent.wait.cancel":
      return service.waits.cancel(request.params.id);
    case "personalAgent.goal.list":
      return service.goals.list(request.params);
    case "personalAgent.goal.get":
      return service.goals.read(request.params);
    case "personalAgent.goal.create":
      return service.goals.create(request.params, USER_ACTOR);
    case "personalAgent.goal.update":
      return service.goals.update(request.params, USER_ACTOR);
    case "personalAgent.goal.accept":
      return service.goals.accept(request.params, USER_ACTOR);
    case "personalAgent.goal.reopen":
      return service.reopenGoal(request.params, USER_ACTOR);
    case "personalAgent.goal.drop":
      return service.goals.drop(request.params, USER_ACTOR);
    case "personalAgent.goal.snooze":
      return service.goals.snooze(request.params, request.params.until);
    case "delegation.remote.catalog":
      return service.remoteWork.catalog();
    case "delegation.remote.start":
      return service.remoteWork.start(
        request.params,
        remoteSender(service, context, request.params.requesterName),
      );
    case "delegation.remote.status":
      return service.remoteWork.status(request.params.sessionIds);
    case "delegation.remote.send":
      return service.remoteWork.send(
        request.params,
        remoteSender(service, context, request.params.requesterName),
      );
    case "delegation.remote.stop":
      return service.remoteWork.stop(request.params);
    case "delegation.remote.handBack":
      return service.remoteWork.handBack(request.params);
    case "delegation.remote.archive":
      return service.remoteWork.archive(request.params);
    case "inbox.list":
      return service.inbox.list();
    case "inbox.brief":
      return service.inbox.getBrief(request.params.timeZone);
    case "inbox.postBrief":
      return service.inbox.postBrief(request.params);
    case "inbox.read":
      await service.inbox.readItem(request.params.id);
      return null;
    case "routine.list":
      return service.routines.list(request.params.agentId);
    case "routine.get":
      return service.routines.get(request.params.id);
    case "routine.create":
      return service.routines.create(request.params);
    case "routine.update":
      return service.routines.update(request.params);
    case "routine.delete":
      await service.deleteRoutine(request.params.id);
      return null;
    case "routine.run":
      return service.routines.runNow(request.params.id).run;
    case "routine.runs":
      return service.routines.runs(
        request.params.routineId ?? null,
        request.params.limit,
      );
    case "followUp.list":
      return service.followUps.list(
        request.params.agentId,
        request.params.status ?? null,
      );
    case "followUp.create":
      return service.followUps.create(request.params);
    case "followUp.cancel":
      return service.followUps.cancel(request.params.id);
    case "agentRequest.list":
      return request.params.sessionId
        ? service.agentRequests.listForSession(request.params.sessionId)
        : service.agentRequests.listOpen();
    case "agentRequest.resolve":
      return service.agentRequests.resolve(request.params);
  }
}

async function handleMemoryRequest(
  service: CocurdexDaemonService,
  request: DaemonRequest<MemoryMethod>,
  context: DaemonRequestContext,
): Promise<DaemonResultByMethod[MemoryMethod]> {
  const memory = service.memory;
  switch (request.method) {
    case "memory.status":
      return memory.getStatus(request.params.refresh);
    case "memory.settings.get":
      return memory.getSettings();
    case "memory.settings.set":
      return memory.setSettings(request.params.settings);
    case "memory.recall":
      return memory.recall(request.params);
    case "memory.show":
      return request.params.deleted
        ? memory.showDeleted(request.params.id)
        : memory.show(request.params.id);
    case "memory.remember":
      return memory.remember(request.params);
    case "memory.session.save":
      return memory.saveSession(request.params);
    case "memory.install":
      return memory.install(request.params.force);
    case "memory.provider.install":
      return memory.installProvider();
    case "memory.provider.deferInstall":
      return memory.deferProviderInstall();
    case "memory.doctor":
      return memory.doctor(request.params);
    case "memory.policy":
      return memory.policy();
    case "memory.list":
      return memory.list(request.params);
    case "memory.update":
      return memory.update(request.params);
    case "memory.forget":
      await memory.forget(request.params.id);
      return null;
    case "memory.restore":
      await memory.restore(request.params.id);
      return null;
    case "memory.history":
      return memory.history(request.params);
    case "memory.revision":
      return memory.revision();
    case "memory.capabilities":
      return memory.capabilities();
    case "memory.export":
      assertLocalPrincipal(context, request.method);
      await memory.exportTo(request.params.file);
      return null;
    case "memory.import":
      assertLocalPrincipal(context, request.method);
      return memory.importFrom(request.params.file);
    case "memory.rsrs.preview":
      return memory.previewSync("rsrs");
    case "memory.rsrs.sync":
      return memory.syncNow("rsrs");
    case "memory.sync":
      return request.params.dryRun ? memory.previewSync() : memory.syncNow();
  }
}
