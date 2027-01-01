import {
  compareIssueColumns,
  DEFAULT_VIEW_ID,
  type IssueStatusCategory,
} from "@cocurdex/shared";
import type { DaemonDataService } from "../data-service";
import type { GoalIssues } from "./goal-service";

/** Goals move through statuses by category only: users name and arrange their own. */
export function createGoalIssues(data: DaemonDataService): GoalIssues {
  return {
    resolve: (ref) => data.resolveIssue(ref),
    create: ({ title, description, workspaceId, priority, actor }) =>
      data.createIssue({
        viewId: DEFAULT_VIEW_ID,
        title,
        description,
        workspaceId,
        ...(priority ? { priority } : {}),
        actor,
      }),
    async rename(issueId, title, actor) {
      await data.updateIssue({
        viewId: DEFAULT_VIEW_ID,
        id: issueId,
        title,
        actor,
      });
    },
    async moveTo(issueId, categories, actor) {
      const issue = await data.resolveIssue(issueId);
      if (!issue) return;
      const inPlace = (category: IssueStatusCategory | null) =>
        category !== null && categories.includes(category);
      if (inPlace(issue.statusCategory)) return;
      const columns = [
        ...(await data.listIssueColumns({ field: "status" })),
      ].sort(compareIssueColumns);
      for (const category of categories) {
        const column = columns.find((item) => item.category === category);
        if (!column) continue;
        await data.updateIssue({
          viewId: DEFAULT_VIEW_ID,
          id: issueId,
          status: column.id,
          actor,
        });
        return;
      }
    },
    async comment(issueId, body, actor) {
      await data.commentIssue({ id: issueId, body, actor });
    },
    delete: (issueId) => data.deleteIssue({ id: issueId }),
  };
}
