import type {
  SearchDocumentResult,
  SearchDocumentsPayload,
} from "@windilo/shared";

export interface SearchRepository {
  search(payload: SearchDocumentsPayload): Promise<SearchDocumentResult[]>;
}
