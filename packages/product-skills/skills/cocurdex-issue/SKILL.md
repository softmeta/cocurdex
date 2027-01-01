---
name: cocurdex-issue
description: Create and manage app-owned Cocurdex issues through the CLI. Use when the user mentions an issue, todo, ticket, backlog item, or asks to remember work for later.
---

# Cocurdex Issue

Issues are records in app-owned SQLite. Never open the database, invent an id,
or write `.cocurdex/issues` files.

Use only these structural commands:

```bash
cocurdex issue list [--status <column>] [--label <name>] [--parent <id>] [--open] [--workspace <id|path>] [--agent working|needs-you] --json
cocurdex issue show <id> [--detail] --json
cocurdex issue create --title <title> [--status <column>] [--priority <id>] [--body <markdown>|--body-file <path>] [--parent <id>] [--labels <a,b>] --json
cocurdex issue update <id> [--title <title>] [--body <markdown>|--body-file <path>] [--status <column>] [--priority <id>] [--parent <id>|none] [--labels <a,b>] --json
cocurdex issue move <id> <column> [--from <column>] [--view <id>] --json
cocurdex issue comment <id> --body <markdown>|--body-file <path> --json
cocurdex issue relate|unrelate <id> blocks|related|duplicate <other-id> --json
cocurdex issue labels --json
cocurdex issue label create --name <name> [--color <color>] --json
cocurdex issue label update <id|name> [--name <name>] [--color <color>] --json
cocurdex issue statuses --json
cocurdex issue status create --name <name> --category <category> [--color <color>] --json
cocurdex issue status update <id|name> [--name <name>] [--category <category>] [--color <color>] --json
cocurdex issue status move <id|name> --position <n> --json
cocurdex issue status delete <id|name> --json
cocurdex issue delete <id> --json
cocurdex issue views --json
cocurdex issue view update <view-id> [--title <title>] [--group-by status|priority|label|workspace|parent] [--layout board|list] [--show-empty true|false] [--properties <a,b>] [--pinned true|false] --json
```

Pass long or multi-line Markdown with `--body-file <path>` or pipe it with
`--body -`. An unknown flag fails the command and lists the accepted ones.

Every `<id>` accepts the issue's stable id or its short identifier such as
`COC-12`. Prefer the identifier when you mention an issue to the user.
`--labels` replaces the issue's label set and accepts label ids or names;
create a missing label first. `--parent none` detaches a sub-issue.
`--agent working` lists issues whose linked agent session is running;
`--agent needs-you` lists issues whose linked session waits on a person
(approval, question, plan, failure, or an unread result), matching the
issues panel's Agent sections.
Issue records include `sessionIds`, the agent sessions linked to the issue.
`show --detail` adds the parent, sub-issues, relations, linked sessions, and
the activity log. Relate an issue to a note, deck, or session with
`cocurdex link add issue:COC-12 note:<note-id>`, and list everything connected
to it, including notes that mention it, with `cocurdex link list issue:COC-12`
(see `/cocurdex-note` for link URIs).

Descriptions and comments are Markdown. Embed an image (a screenshot of a
bug, a mockup) by running `cocurdex image import <path> --json` and adding its
`markdown` to the body; read an embedded `cocurdex://image/<file>` back with
`cocurdex image locate <uri> --json`, which prints its local `filePath`.

If the prompt already contains an attached `<issue … complete="true">` block,
treat it as the full issue and do not run `cocurdex issue show` for it. Use the
CLI only to change the issue, or when the user asks for its current state.

When you implement an issue, set its status to the in-progress one (`doing` by
default) with `issue update <id> --status doing` before you start, and to
`review` once its acceptance criteria are met and the relevant checks pass
(`done` when the user does not review). Use `update --status`, not `move`:
`move` targets the default view's columns, which are priorities or labels when
that view is grouped by them. Record
what you verified with `cocurdex issue comment`. Split large work into
sub-issues with `--parent`, and record ordering constraints with
`issue relate <id> blocks <other-id>`. Stop and ask when the issue has no clear
scope or acceptance criteria.

Each status column has a category (`backlog`, `unstarted`, `started`,
`completed`, `canceled`); `show` reports it as `statusCategory`, and
`list --open` hides completed and canceled issues. Statuses are ordered by
category, then by their position inside it: `issue statuses` lists them in
board order, `status move --position` places a status within its category
(0 is first), and changing `--category` moves it to the end of the new one.
Deleting a status moves its issues to another status of the same category,
or to the first status when none is left. Change statuses only when the user
asks; the user manages them in the issues panel under Manage statuses.

`view update --pinned true` pins a saved view as a tab next to the issues
panel's All / Active / Backlog tabs (`pinnedAt` in `issue views`); `false`
unpins it.

A view groups its issues by `status` (default), `priority`, `label`,
`workspace`, or `parent`. `move` targets a column of the view's grouping: a
status or priority id, a label id, a workspace id, or a parent issue id, and
`__none__` for the "No label/workspace/parent" column. Under label grouping an
issue sits in one column per label; pass `--from <label-id>` to swap that label
for the target, otherwise the target label is added, and moving to `__none__`
clears its labels. `views --json` includes each view's `display`: the card
`properties` shown (`identifier`, `status`, `priority`, `labels`, `workspace`,
`parent`, `description`, `created`, `updated`) and `showEmptyGroups`. Change a
view's grouping or display only when the user asks.

Status and priority ids are shared by every view; an unknown id is rejected
with the valid ids in the error. Omit `--status` to use the first status.
Use `--view <id>` when the user names a non-default view. Treat `todo` and
`ticket` as aliases for the same Issue domain. Report stable ids returned by the
CLI. Repository publication is a separate explicit export action.

An issue can also be a goal a personal assistant tracks for the user; its phase,
checks, and conclusion live with the assistant (`cocurdex persona goal show
<COC-12>`, see `/cocurdex-persona`). Closing such an issue ends the goal and
reopening it resumes it, so change its status only when the user asks.
