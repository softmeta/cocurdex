import type { IssuePlace } from "@windilo/client-runtime";

export function issuePlaceKey(place: IssuePlace) {
  switch (place.kind) {
    case "all":
      return "all";
    case "agent":
      return place.activity;
    case "workspace":
      return `workspace-${place.workspaceId}`;
  }
}
