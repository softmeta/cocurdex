import type { DatabaseSync } from "node:sqlite";
import {
  createSqliteAgentProviderDefaultRepository,
  createSqliteProviderConfigRepository,
  createSqliteProviderModelRepository,
} from "./repositories";

export function createProviderRepositories(database: DatabaseSync) {
  return {
    agentProviderDefaults: createSqliteAgentProviderDefaultRepository(database),
    providerConfigs: createSqliteProviderConfigRepository(database),
    providerModels: createSqliteProviderModelRepository(database),
  };
}
