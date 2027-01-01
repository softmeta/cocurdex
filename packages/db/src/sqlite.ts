import { existsSync, renameSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  type AgentRequestRepository,
  createSqliteAgentRequestRepository,
} from "./agent-requests";
import {
  type AgentCapabilityCacheRepository,
  createSqliteAgentCapabilityCacheRepository,
} from "./agents";
import {
  type ApplicationActionRepository,
  type AssistantCounterRepository,
  type AssistantEventRepository,
  createSqliteApplicationActionRepository,
  createSqliteAssistantCounterRepository,
  createSqliteAssistantEventRepository,
  createSqliteGoalRepository,
  createSqliteWaitRepository,
  type GoalRepository,
  type WaitRepository,
} from "./assistant";
import { createSqliteDecksRepository, type DecksRepository } from "./decks";
import {
  createSqliteDelegationRepository,
  type DelegationRepository,
} from "./delegation";
import { durableDatabasePath } from "./durable-database";
import {
  createSqliteEntityLinksRepository,
  type EntityLinksRepository,
} from "./entity-links";
import {
  createSqliteFollowUpRepository,
  type FollowUpRepository,
} from "./follow-ups";
import {
  createSqliteHostAccessRepository,
  type HostAccessRepository,
} from "./host-access";
import {
  createSqliteIssueTrackerRepository,
  type IssueTrackerRepository,
} from "./issues";
import {
  createSqliteMemoryEntriesRepository,
  type MemoryEntriesRepository,
} from "./memory";
import {
  hasPendingMigration,
  initializeDatabase,
  shouldRecreateDatabase,
} from "./migrations";
import { createSqliteNotesRepository, type NotesRepository } from "./notes";
import {
  createSqlitePushOutboxRepository,
  type PushOutboxRepository,
} from "./outbox";
import {
  createSqlitePersonalAgentRepository,
  type PersonalAgentRepository,
} from "./personal";
import {
  clearSnapshotProviderSecrets,
  preMigrationSnapshotPath,
  prunePreMigrationSnapshots,
  snapshotSuffix,
} from "./pre-migration-snapshots";
import { createProviderRepositories } from "./provider-repositories";
import type {
  AgentRoleRepository,
  AppSettingsRepository,
  CommandReceiptRepository,
  ContextTransferRepository,
  EditorViewRepository,
  MessageRepository,
  MessageTurnStatsRepository,
  PendingSettingsChangeRepository,
  ProviderSessionRepository,
  QueuedAgentInputRepository,
  RunRepository,
  SessionAttentionRepository,
  SessionRepository,
  SessionUsageRepository,
  TimelineRepository,
  ToolCallRepository,
  TurnChangeSetRepository,
  WorkspaceRepository,
  WorktreeEnvironmentRepository,
} from "./repositories";
import {
  createSqliteAgentRoleRepository,
  createSqliteAppSettingsRepository,
  createSqliteCommandReceiptRepository,
  createSqliteContextTransferRepository,
  createSqliteEditorViewRepository,
  createSqliteMessageRepository,
  createSqliteMessageTurnStatsRepository,
  createSqlitePendingSettingsChangeRepository,
  createSqliteProviderSessionRepository,
  createSqliteQueuedAgentInputRepository,
  createSqliteRunRepository,
  createSqliteSessionAttentionRepository,
  createSqliteSessionRepository,
  createSqliteSessionUsageRepository,
  createSqliteTimelineRepository,
  createSqliteToolCallRepository,
  createSqliteTurnChangeSetRepository,
  createSqliteWorkspaceRepository,
  createSqliteWorktreeEnvironmentRepository,
} from "./repositories";
import {
  createSqliteRoutineRepository,
  type RoutineRepository,
} from "./routines";
import {
  createSqliteScriptRunRepository,
  type ScriptRunRepository,
} from "./script-run";
import { createSqliteSearchRepository, type SearchRepository } from "./search";
import { createSqliteSyncRepository, type SyncRepository } from "./sync";
import { createSqliteTeamRepository, type TeamRepository } from "./team";
import {
  createSqliteWorkReportRepository,
  type WorkReportRepository,
} from "./work-reports";
import {
  createSqliteWorkspaceTrustRepository,
  type WorkspaceTrustRepository,
} from "./workspace-trust";

export interface WindiloDatabase {
  /** Where pi-durable keeps its own database for this one. */
  durableDatabasePath: string;
  notes: NotesRepository;
  decks: DecksRepository;
  entityLinks: EntityLinksRepository;
  issues: IssueTrackerRepository;
  search: SearchRepository;
  workspaces: WorkspaceRepository;
  worktreeEnvironments: WorktreeEnvironmentRepository;
  sessions: SessionRepository;
  messages: MessageRepository;
  runs: RunRepository;
  messageTurnStats: MessageTurnStatsRepository;
  turnChangeSets: TurnChangeSetRepository;
  teams: TeamRepository;
  scriptRuns: ScriptRunRepository;
  hostAccess: HostAccessRepository;
  sessionUsage: SessionUsageRepository;
  toolCalls: ToolCallRepository;
  timeline: TimelineRepository;
  editorViews: EditorViewRepository;
  providerSessions: ProviderSessionRepository;
  contextTransfers: ContextTransferRepository;
  queuedAgentInputs: QueuedAgentInputRepository;
  sessionAttention: SessionAttentionRepository;
  appSettings: AppSettingsRepository;
  commandReceipts: CommandReceiptRepository;
  sync: SyncRepository;
  pendingSettingsChanges: PendingSettingsChangeRepository;
  providerConfigs: ReturnType<
    typeof createProviderRepositories
  >["providerConfigs"];
  providerModels: ReturnType<
    typeof createProviderRepositories
  >["providerModels"];
  agentProviderDefaults: ReturnType<
    typeof createProviderRepositories
  >["agentProviderDefaults"];
  agentRoles: AgentRoleRepository;
  agentCapabilityCache: AgentCapabilityCacheRepository;
  personalAgents: PersonalAgentRepository;
  routines: RoutineRepository;
  followUps: FollowUpRepository;
  agentRequests: AgentRequestRepository;
  memoryEntries: MemoryEntriesRepository;
  pushOutbox: PushOutboxRepository;
  delegations: DelegationRepository;
  workReports: WorkReportRepository;
  goals: GoalRepository;
  assistantEvents: AssistantEventRepository;
  applicationActions: ApplicationActionRepository;
  waits: WaitRepository;
  assistantCounters: AssistantCounterRepository;
  workspaceTrust: WorkspaceTrustRepository;
  transaction<T>(fn: () => T): T;
  reclaimFreePages(maxPages: number): { reclaimed: number; remaining: number };
  close(): void;
}

function backUpPreReleaseDatabase(databasePath: string): void {
  const suffix = `.bak-${snapshotSuffix()}`;
  for (const part of ["", "-wal", "-shm"]) {
    const source = `${databasePath}${part}`;
    if (existsSync(source)) {
      renameSync(source, `${source}${suffix}`);
    }
  }
}

function snapshotBeforeMigration(
  database: DatabaseSync,
  databasePath: string,
): void {
  database.prepare("VACUUM INTO ?").run(preMigrationSnapshotPath(databasePath));
}

const INCREMENTAL_AUTO_VACUUM = 2;

function readPragmaNumber(database: DatabaseSync, pragma: string): number {
  const row = database.prepare(`PRAGMA ${pragma}`).get() as
    | Record<string, number>
    | undefined;
  return row?.[pragma] ?? 0;
}

function ensureIncrementalAutoVacuum(database: DatabaseSync): void {
  if (readPragmaNumber(database, "auto_vacuum") === INCREMENTAL_AUTO_VACUUM) {
    return;
  }
  database.exec("PRAGMA auto_vacuum = INCREMENTAL");
  database.exec("VACUUM");
}

function openDatabase(databasePath: string): {
  database: DatabaseSync;
  migrating: boolean;
} {
  let database = new DatabaseSync(databasePath);
  if (shouldRecreateDatabase(database)) {
    database.close();
    backUpPreReleaseDatabase(databasePath);
    database = new DatabaseSync(databasePath);
  }
  const migrating = hasPendingMigration(database);
  if (migrating) {
    snapshotBeforeMigration(database, databasePath);
  }
  prunePreMigrationSnapshots(databasePath);
  if (migrating) {
    clearSnapshotProviderSecrets(databasePath);
  }
  return { database, migrating };
}

export function createWindiloDatabase(databasePath: string): WindiloDatabase {
  const { database, migrating } = openDatabase(databasePath);
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("PRAGMA synchronous = NORMAL");
  database.exec("PRAGMA busy_timeout = 5000");
  database.exec("PRAGMA foreign_keys = ON");
  initializeDatabase(database);
  ensureIncrementalAutoVacuum(database);
  if (migrating) {
    // Until a checkpoint, the main file still holds the pages a migration erased.
    database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  return {
    durableDatabasePath:
      databasePath === ":memory:"
        ? databasePath
        : durableDatabasePath(databasePath),
    notes: createSqliteNotesRepository(database),
    decks: createSqliteDecksRepository(database),
    entityLinks: createSqliteEntityLinksRepository(database),
    issues: createSqliteIssueTrackerRepository(database),
    search: createSqliteSearchRepository(database),
    workspaces: createSqliteWorkspaceRepository(database),
    worktreeEnvironments: createSqliteWorktreeEnvironmentRepository(database),
    sessions: createSqliteSessionRepository(database),
    messages: createSqliteMessageRepository(database),
    runs: createSqliteRunRepository(database),
    messageTurnStats: createSqliteMessageTurnStatsRepository(database),
    turnChangeSets: createSqliteTurnChangeSetRepository(database),
    teams: createSqliteTeamRepository(database),
    scriptRuns: createSqliteScriptRunRepository(database),
    hostAccess: createSqliteHostAccessRepository(database),
    sessionUsage: createSqliteSessionUsageRepository(database),
    toolCalls: createSqliteToolCallRepository(database),
    timeline: createSqliteTimelineRepository(database),
    editorViews: createSqliteEditorViewRepository(database),
    providerSessions: createSqliteProviderSessionRepository(database),
    contextTransfers: createSqliteContextTransferRepository(database),
    queuedAgentInputs: createSqliteQueuedAgentInputRepository(database),
    sessionAttention: createSqliteSessionAttentionRepository(database),
    appSettings: createSqliteAppSettingsRepository(database),
    commandReceipts: createSqliteCommandReceiptRepository(database),
    sync: createSqliteSyncRepository(database),
    pendingSettingsChanges:
      createSqlitePendingSettingsChangeRepository(database),
    agentRoles: createSqliteAgentRoleRepository(database),
    agentCapabilityCache: createSqliteAgentCapabilityCacheRepository(database),
    personalAgents: createSqlitePersonalAgentRepository(database),
    routines: createSqliteRoutineRepository(database),
    followUps: createSqliteFollowUpRepository(database),
    agentRequests: createSqliteAgentRequestRepository(database),
    memoryEntries: createSqliteMemoryEntriesRepository(database),
    pushOutbox: createSqlitePushOutboxRepository(database),
    delegations: createSqliteDelegationRepository(database),
    workReports: createSqliteWorkReportRepository(database),
    goals: createSqliteGoalRepository(database),
    assistantEvents: createSqliteAssistantEventRepository(database),
    applicationActions: createSqliteApplicationActionRepository(database),
    waits: createSqliteWaitRepository(database),
    assistantCounters: createSqliteAssistantCounterRepository(database),
    workspaceTrust: createSqliteWorkspaceTrustRepository(database),
    ...createProviderRepositories(database),
    transaction(fn) {
      database.exec("BEGIN");
      try {
        const result = fn();
        database.exec("COMMIT");
        return result;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
    reclaimFreePages(maxPages) {
      const before = readPragmaNumber(database, "freelist_count");
      if (before === 0) {
        return { reclaimed: 0, remaining: 0 };
      }
      database.exec(`PRAGMA incremental_vacuum(${Math.max(1, maxPages)})`);
      const remaining = readPragmaNumber(database, "freelist_count");
      return { reclaimed: before - remaining, remaining };
    },
    close() {
      if (database.isOpen) database.close();
    },
  };
}
