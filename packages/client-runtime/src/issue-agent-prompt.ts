export interface IssueAgentPromptSource {
  identifier: string;
  title: string;
  description: string | null;
}

const EMBEDDED_IMAGE_SCHEME = "windilo://image/";
const LEGACY_EMBEDDED_IMAGE_SCHEME = "cocurdex://image/";

export function buildIssueAgentPrompt(issue: IssueAgentPromptSource): string {
  const id = issue.identifier;
  const description = (issue.description ?? "")
    .replace(/^(?:[ \t]*\r?\n)+/, "")
    .trimEnd();
  const tracking = [
    `This issue lives in Windilo. Track it with the \`windilo\` CLI:`,
    `- Sub-issues, relations, and comments: \`windilo issue show ${id} --detail --json\``,
    `- Before you start: \`windilo issue update ${id} --status doing\``,
    `- When the acceptance criteria are met and the checks pass: \`windilo issue update ${id} --status review\`, then record what you verified with \`windilo issue comment ${id} --body-file <path>\``,
    `- \`windilo issue statuses --json\` lists the status ids when \`doing\` or \`review\` has been renamed`,
  ];
  if (
    description.includes(EMBEDDED_IMAGE_SCHEME) ||
    description.includes(LEGACY_EMBEDDED_IMAGE_SCHEME)
  ) {
    tracking.push(
      `- Read an embedded \`${EMBEDDED_IMAGE_SCHEME}…\` image from the file path that \`windilo image locate <uri> --json\` prints`,
    );
  }
  return [
    `Implement Windilo issue ${id}: ${issue.title}`,
    description,
    "---",
    tracking.join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
}
