import crypto from "node:crypto";
import type { PersonalAgentRepository, PersonalAgentRow } from "@cocurdex/db";
import {
  type AgentRoleRecord,
  ASSISTANT_QUEUE_LIMIT,
  type AssistantAutonomy,
  assertPersonalAgentRuntime,
  type CompatibleProviderModel,
  type CreatePersonalAgentPayload,
  comparePersonalAgents,
  DEFAULT_ASSISTANT_NAMES,
  type DraftPersonalAgentPayload,
  type DuplicatePersonalAgentPayload,
  type EnsureDefaultPersonalAgentPayload,
  type GreetPersonalAgentPayload,
  matchSupportedLocale,
  normalizePersonalAgentAllowedSkills,
  normalizePersonalAgentSoul,
  normalizePersonalAgentToolProfile,
  normalizePersonalAgentUserAddress,
  PERSONA_NAME_POOLS,
  type PersonalAgentDraft,
  type PersonalAgentRecord,
  type PersonalAgentRolePayload,
  type PersonalAgentToolProfile,
  personalAgentRoleDraft,
  pickPersonaName,
  ReasonError,
  resolveAgentRoleAvatar,
  type SaveAgentRolePayload,
  type SessionRecord,
  type SupportedLocale,
  type UpdatePersonalAgentPayload,
  uniqueName,
} from "@cocurdex/shared";
import { logDaemonDiagnostic } from "../diagnostics";
import {
  fallbackPersonaGreeting,
  type PersonaGreetingInput,
} from "./persona-greeting";

export interface PersonalAgentServiceDeps {
  repository: PersonalAgentRepository;
  getRole(id: string): Promise<AgentRoleRecord | null>;
  listRoles(): Promise<AgentRoleRecord[]>;
  saveRole(payload: SaveAgentRolePayload): Promise<AgentRoleRecord>;
  deleteRole(id: string): Promise<void>;
  createHomeSession(role: AgentRoleRecord): Promise<SessionRecord>;
  removeSession(sessionId: string): Promise<void>;
  listModels(): Promise<CompatibleProviderModel[]>;
  /** The model the user picked for the engine assistants run on. */
  preferredModel(): Promise<{ providerId: string; modelId: string } | null>;
  hasMessages(sessionId: string): Promise<boolean>;
  writeGreeting(
    sessionId: string,
    input: PersonaGreetingInput,
  ): Promise<string | null>;
  greet(sessionId: string, content: string): Promise<void>;
  removeDependents(agentId: string): Promise<void>;
  applyRole(
    agentId: string,
    homeSessionId: string,
    role: AgentRoleRecord,
  ): Promise<void>;
  announceChanged(): void;
  now?: () => string;
}

function resolveLocale(locale: SupportedLocale | null | undefined) {
  return (
    locale ??
    matchSupportedLocale([Intl.DateTimeFormat().resolvedOptions().locale])
  );
}

function roleCopy(
  role: AgentRoleRecord,
  name: string,
): PersonalAgentRolePayload {
  const { id: _id, createdAt: _created, updatedAt: _updated, ...rest } = role;
  return { ...rest, name };
}

export class PersonalAgentService {
  private readonly now: () => string;
  private readonly greetings = new Map<string, Promise<boolean>>();
  private ensuringDefault: Promise<PersonalAgentRecord[]> | null = null;

  constructor(private readonly deps: PersonalAgentServiceDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  async list(): Promise<PersonalAgentRecord[]> {
    const records = await Promise.all(
      this.deps.repository.list().map((row) => this.toRecord(row)),
    );
    return records
      .filter((record): record is PersonalAgentRecord => record !== null)
      .sort(comparePersonalAgents);
  }

  async get(id: string) {
    const row = this.deps.repository.getById(id);
    return row ? this.toRecord(row) : null;
  }

  ownsRole(roleId: string) {
    return this.deps.repository.findByRole(roleId) !== null;
  }

  async roleSaved(role: AgentRoleRecord) {
    const row = this.deps.repository.findByRole(role.id);
    if (!row) return;
    await this.deps.applyRole(row.id, row.homeSessionId, role);
    this.deps.announceChanged();
  }

  async reconcileRoles() {
    for (const row of this.deps.repository.list()) {
      const role = await this.deps.getRole(row.roleId);
      if (!role) continue;
      try {
        await this.deps.applyRole(row.id, row.homeSessionId, role);
      } catch (error) {
        logDaemonDiagnostic("warn", "personal.reconcileFailed", {
          agentId: row.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  ownsHomeSession(sessionId: string) {
    return this.deps.repository.findByHomeSession(sessionId) !== null;
  }

  setBackgroundSession(id: string, sessionId: string) {
    const row = this.require(id);
    this.deps.repository.upsert({ ...row, backgroundSessionId: sessionId });
  }

  personaForSession(
    session: Pick<SessionRecord, "id" | "sessionKind" | "agentRoleId">,
  ): {
    id: string;
    roleId: string;
    soul: string | null;
    userAddress: string | null;
    toolProfile: PersonalAgentToolProfile;
    allowedSkills: string[] | null;
  } | null {
    if (session.sessionKind !== "personal") return null;
    const row =
      this.deps.repository.findByHomeSession(session.id) ??
      (session.agentRoleId
        ? this.deps.repository.findByRole(session.agentRoleId)
        : null);
    return row
      ? {
          id: row.id,
          roleId: row.roleId,
          soul: row.soul,
          userAddress: row.userAddress,
          toolProfile: row.toolProfile,
          allowedSkills: row.allowedSkills,
        }
      : null;
  }

  async draft(
    payload: DraftPersonalAgentPayload = {},
  ): Promise<PersonalAgentDraft> {
    const agents = await this.list();
    const locale = resolveLocale(payload.locale);
    const name = pickPersonaName(
      PERSONA_NAME_POOLS[locale],
      (await this.deps.listRoles()).map((role) => role.name),
    );
    const model = await this.defaultModel(agents);
    return {
      role: {
        ...personalAgentRoleDraft(name),
        ...model,
        avatar: resolveAgentRoleAvatar({
          id: crypto.randomUUID(),
          avatar: null,
        }),
      },
      modelAvailable: model !== null,
      userAddress: this.knownUserAddress(),
    };
  }

  /**
   * Gives the user the assistant everyone starts with and answers the roster. Waits for a model that
   * can run it.
   */
  ensureDefault(payload: EnsureDefaultPersonalAgentPayload) {
    this.ensuringDefault ??= this.createDefault(
      resolveLocale(payload.locale),
    ).finally(() => {
      this.ensuringDefault = null;
    });
    return this.ensuringDefault;
  }

  private async createDefault(locale: SupportedLocale) {
    const agents = await this.list();
    if (agents.length > 0) return agents;
    const model = await this.defaultModel(agents);
    if (!model) return agents;
    const name = uniqueName(
      DEFAULT_ASSISTANT_NAMES[locale],
      (await this.deps.listRoles()).map((role) => role.name),
    );
    await this.create({ role: { ...personalAgentRoleDraft(name), ...model } });
    return this.list();
  }

  async create(payload: CreatePersonalAgentPayload) {
    const role =
      payload.role.providerId !== null
        ? payload.role
        : { ...payload.role, ...(await this.defaultModel(await this.list())) };
    return this.insert(role, {
      soul: payload.soul ?? null,
      userAddress:
        payload.userAddress === undefined
          ? this.knownUserAddress()
          : payload.userAddress,
      toolProfile: payload.toolProfile ?? "delegated",
      allowedSkills: normalizePersonalAgentAllowedSkills(payload.allowedSkills),
      autonomy: payload.autonomy ?? "balanced",
    });
  }

  private async defaultModel(agents: readonly PersonalAgentRecord[]) {
    const template =
      agents.find((agent) => agent.isDefault)?.role ??
      (await this.deps.preferredModel());
    const models = await this.deps.listModels();
    const chosen =
      models.find(
        ({ provider, model }) =>
          provider.id === template?.providerId &&
          model.modelId === template?.modelId,
      ) ?? models[0];
    if (!chosen) return null;
    return {
      providerId: chosen.provider.id,
      modelId: chosen.model.modelId,
      modelName: chosen.model.name,
    };
  }

  greet(payload: GreetPersonalAgentPayload) {
    const row = this.require(payload.id);
    const pending = this.greetings.get(row.id);
    if (pending) return pending;
    const greeting = this.postGreeting(row, payload.locale ?? null).finally(
      () => this.greetings.delete(row.id),
    );
    this.greetings.set(row.id, greeting);
    return greeting;
  }

  private async postGreeting(
    row: PersonalAgentRow,
    locale: SupportedLocale | null,
  ) {
    if (await this.deps.hasMessages(row.homeSessionId)) return false;
    const role = await this.deps.getRole(row.roleId);
    if (!role) return false;
    const input = {
      role,
      soul: row.soul,
      userAddress: row.userAddress,
      otherAddresses: this.otherUserAddresses(row.id),
      locale,
    };
    const written = await this.deps
      .writeGreeting(row.homeSessionId, input)
      .catch((error: unknown) => {
        logDaemonDiagnostic("warn", "personal.greetingFailed", {
          agentId: row.id,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      });
    if (!this.deps.repository.getById(row.id)) return false;
    if (await this.deps.hasMessages(row.homeSessionId)) return false;
    await this.deps.greet(
      row.homeSessionId,
      written?.trim() ||
        fallbackPersonaGreeting(role.name, row.userAddress, locale),
    );
    return true;
  }

  async update(payload: UpdatePersonalAgentPayload) {
    const row = this.require(payload.id);
    if (payload.role) {
      assertPersonalAgentRuntime(payload.role.agentId);
      await this.deps.saveRole({ ...payload.role, id: row.roleId });
    }
    const now = this.now();
    const pinnedAt = this.toggleStamp(row.pinnedAt, payload.pinned, now);
    const mutedAt = this.toggleStamp(row.mutedAt, payload.muted, now);
    this.deps.repository.upsert({
      ...row,
      soul:
        payload.soul === undefined
          ? row.soul
          : normalizePersonalAgentSoul(payload.soul),
      userAddress:
        payload.userAddress === undefined
          ? row.userAddress
          : normalizePersonalAgentUserAddress(payload.userAddress),
      toolProfile:
        payload.toolProfile === undefined
          ? row.toolProfile
          : normalizePersonalAgentToolProfile(payload.toolProfile),
      allowedSkills:
        payload.allowedSkills === undefined
          ? row.allowedSkills
          : normalizePersonalAgentAllowedSkills(payload.allowedSkills),
      pinnedAt,
      mutedAt,
      sortOrder: payload.sortOrder ?? row.sortOrder,
      updatedAt: now,
      autonomy: payload.autonomy ?? row.autonomy,
      autonomyNoticeAt: this.toggleStamp(
        row.autonomyNoticeAt,
        payload.autonomyNoticeSeen,
        now,
      ),
      background: payload.background ?? row.background,
      queuePausedAt: this.toggleStamp(
        row.queuePausedAt,
        payload.queuePaused,
        now,
      ),
      queueLimit: payload.queueLimit ?? row.queueLimit,
      relayRoleIds: payload.relayRoleIds ?? row.relayRoleIds,
    });
    this.deps.announceChanged();
    return this.requireRecord(row.id);
  }

  async duplicate(payload: DuplicatePersonalAgentPayload) {
    const row = this.require(payload.id);
    const role = await this.deps.getRole(row.roleId);
    if (!role) throw new Error(`Agent role ${row.roleId} was not found.`);
    const roles = await this.deps.listRoles();
    const name = uniqueName(
      payload.name,
      roles.map((other) => other.name),
    );
    return this.insert(roleCopy(role, name), {
      soul: row.soul,
      userAddress: row.userAddress,
      toolProfile: row.toolProfile,
      allowedSkills: row.allowedSkills,
      autonomy: row.autonomy,
    });
  }

  async delete(id: string) {
    const row = this.require(id);
    if (row.isDefault) {
      throw new ReasonError(
        "personalAgent.defaultDelete",
        "The default assistant cannot be deleted",
      );
    }
    this.greetings.delete(row.id);
    await this.deps.removeDependents(row.id);
    this.deps.repository.delete(row.id);
    await this.deps.removeSession(row.homeSessionId);
    await this.deps.deleteRole(row.roleId);
    this.deps.announceChanged();
  }

  private async insert(
    rolePayload: PersonalAgentRolePayload,
    persona: {
      soul: string | null;
      userAddress: string | null;
      toolProfile: PersonalAgentToolProfile;
      allowedSkills: string[] | null;
      autonomy: AssistantAutonomy;
    },
  ) {
    assertPersonalAgentRuntime(rolePayload.agentId);
    const role = await this.deps.saveRole({ ...rolePayload, id: undefined });
    let session: SessionRecord | null = null;
    try {
      session = await this.deps.createHomeSession(role);
      const now = this.now();
      const row: PersonalAgentRow = {
        id: crypto.randomUUID(),
        roleId: role.id,
        homeSessionId: session.id,
        soul: normalizePersonalAgentSoul(persona.soul),
        userAddress: normalizePersonalAgentUserAddress(persona.userAddress),
        toolProfile: normalizePersonalAgentToolProfile(persona.toolProfile),
        allowedSkills: normalizePersonalAgentAllowedSkills(
          persona.allowedSkills,
        ),
        isDefault: this.deps.repository.getDefault() === null,
        pinnedAt: null,
        mutedAt: null,
        sortOrder: this.nextSortOrder(),
        createdAt: now,
        updatedAt: now,
        autonomy: persona.autonomy,
        autonomyNoticeAt: null,
        background: true,
        backgroundSessionId: null,
        queuePausedAt: null,
        queueLimit: ASSISTANT_QUEUE_LIMIT.default,
        relayRoleIds: [],
      };
      this.deps.repository.upsert(row);
      this.deps.announceChanged();
      return this.requireRecord(row.id);
    } catch (error) {
      if (session) await this.deps.removeSession(session.id);
      await this.deps.deleteRole(role.id);
      throw error;
    }
  }

  private knownUserAddress() {
    const latest = this.deps.repository
      .list()
      .filter((row) => row.userAddress !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    return latest?.userAddress ?? null;
  }

  private otherUserAddresses(personaId: string) {
    const addresses = this.deps.repository
      .list()
      .filter((row) => row.id !== personaId)
      .map((row) => row.userAddress)
      .filter((address): address is string => address !== null);
    return [...new Set(addresses)];
  }

  private nextSortOrder() {
    const orders = this.deps.repository.list().map((row) => row.sortOrder);
    return orders.length === 0 ? 0 : Math.max(...orders) + 1;
  }

  private toggleStamp(
    current: string | null,
    enabled: boolean | undefined,
    now: string,
  ) {
    if (enabled === undefined) return current;
    if (!enabled) return null;
    return current ?? now;
  }

  private require(id: string) {
    const row = this.deps.repository.getById(id);
    if (!row) throw new Error(`Personal agent ${id} was not found`);
    return row;
  }

  private async requireRecord(id: string) {
    const record = await this.get(id);
    if (!record) throw new Error(`Personal agent ${id} was not found`);
    return record;
  }

  private async toRecord(
    row: PersonalAgentRow,
  ): Promise<PersonalAgentRecord | null> {
    const role = await this.deps.getRole(row.roleId);
    if (!role) return null;
    return {
      id: row.id,
      role,
      homeSessionId: row.homeSessionId,
      soul: row.soul,
      userAddress: row.userAddress,
      toolProfile: row.toolProfile,
      allowedSkills: row.allowedSkills,
      isDefault: row.isDefault,
      pinnedAt: row.pinnedAt,
      mutedAt: row.mutedAt,
      sortOrder: row.sortOrder,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      autonomy: row.autonomy,
      autonomyNoticeAt: row.autonomyNoticeAt,
      background: row.background,
      queuePausedAt: row.queuePausedAt,
      queueLimit: row.queueLimit,
      relayRoleIds: row.relayRoleIds,
    };
  }
}
