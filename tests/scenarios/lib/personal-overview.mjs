import { check } from "./app-session.mjs";
import { clearColorScheme, emulateColorScheme } from "./appearance.mjs";
import { daemonRequest } from "./daemon-rpc.mjs";
import {
  clickByRole,
  queryAllByRole,
  waitForNoRole,
  waitForRole,
} from "./locate.mjs";
import { openAssistantsTab, showPanelView, translate } from "./navigate.mjs";

const UI_TIMEOUT_MS = 30_000;

function rowName(name) {
  return new RegExp(`^${name}\\s`);
}

export function assistantPanelsStep() {
  return [
    "assistant panels expose personal tools and conversation files in both themes",
    async ({ session }) => {
      for (const theme of ["light", "dark"]) {
        await emulateColorScheme(session, theme);
        await showPanelView(session, "overview");
        await waitForRole(session, {
          role: "region",
          name: await translate(
            session,
            "editor:actions.showAssistantOverview",
          ),
        });
        const group = {
          role: "group",
          name: await translate(session, "editor:actions.panelViews"),
        };
        for (const key of [
          "showGitChanges",
          "showTerminal",
          "showBrowser",
          "showDecks",
          "showEditor",
        ]) {
          const tabs = await queryAllByRole(session, {
            role: "button",
            name: await translate(session, `editor:actions.${key}`),
            within: group,
          });
          check(tabs.length === 0, `${key} is not a primary assistant tab`);
        }
        for (const view of ["notes", "memory", "issues", "routines", "files"])
          await showPanelView(session, view);
        await waitForRole(session, {
          role: "region",
          name: await translate(session, "editor:actions.conversationFiles"),
        });
        const roots = await session.run(
          () =>
            document.querySelectorAll(
              '[data-testid="editor-sidebar-pane"] [role="tree"]',
            ).length,
        );
        check(roots === 0, "assistant files do not inherit a workspace tree");
      }
      await clearColorScheme(session);
      return { themes: ["light", "dark"] };
    },
  ];
}

export function assistantFilesStep() {
  return [
    "assistant output opens from the thread and stays reachable in conversation files",
    async ({ session }) => {
      await clickByRole(
        session,
        { role: "link", name: "Assistant result" },
        UI_TIMEOUT_MS,
      );
      await showPanelView(session, "files");
      const region = {
        role: "region",
        name: await translate(session, "editor:actions.conversationFiles"),
      };
      await clickByRole(session, {
        role: "button",
        name: "assistant-result.txt",
        within: region,
      });
      await session.waitUntil(
        () =>
          [...document.querySelectorAll(".monaco-editor")].some((node) =>
            node.textContent
              .replace(/\u00a0/g, " ")
              .includes("Assistant result content"),
          ),
        null,
        UI_TIMEOUT_MS,
      );
      return {};
    },
  ];
}

export function assistantWorkStep(state, getStub) {
  return [
    "the overview links this assistant's delegated work and routine configuration",
    async ({ session }) => {
      const role = await daemonRequest(session, "agentRole.save", {
        name: "Overview builder",
        agentId: "pi",
        providerId: "personal-scenario",
        modelId: "personal-model",
        modelName: "Personal model",
        permissionMode: null,
        sessionModeId: null,
        reasoningEffort: null,
        serviceTier: null,
        fastMode: null,
        thinkingLevel: null,
        openCodeAgent: null,
        openCodeVariant: null,
      });
      getStub().plan = {
        kind: "script",
        turns: [
          { text: ["Overview work complete."] },
          {
            toolCalls: [
              {
                name: "background_report",
                arguments: { message: "The storefront review is done." },
              },
            ],
          },
          { text: ["Reported."] },
        ],
      };
      const work = await daemonRequest(session, "personalAgent.work.start", {
        personaId: state.personaId,
        workspace: "scenario-workspace",
        agentRole: role.id,
        title: "Overview code review",
        prompt: "Inspect the synthetic storefront",
      });
      state.workSessionId = work.sessionId;
      await showPanelView(session, "overview");
      const overview = {
        role: "region",
        name: await translate(session, "editor:actions.showAssistantOverview"),
      };
      await clickByRole(
        session,
        { role: "button", name: /^Overview code review/, within: overview },
        UI_TIMEOUT_MS,
      );
      await clickByRole(
        session,
        {
          role: "button",
          name: /^Overview code review.* · /,
          within: overview,
        },
        UI_TIMEOUT_MS,
      );
      await session.waitUntil(
        () =>
          [...document.querySelectorAll("article")].some((node) =>
            node.textContent.includes("Inspect the synthetic storefront"),
          ),
        null,
        UI_TIMEOUT_MS,
      );
      await openAssistantsTab(session);
      await clickByRole(session, {
        role: "button",
        name: rowName(state.assistantName),
        within: {
          role: "region",
          name: await translate(session, "personal:roster.label"),
        },
      });
      const basedOn = await translate(session, "agent:delegation.basedOn");
      await session.waitUntil(
        (label) =>
          [...document.querySelectorAll("article")].some((node) =>
            node.textContent.includes(`${label}Overview code review`),
          ),
        basedOn,
        UI_TIMEOUT_MS,
      );
      const reportShown = await session.run(() =>
        [...document.querySelectorAll("article")].some((node) =>
          node.textContent.includes('Work session "Overview code review"'),
        ),
      );
      check(!reportShown, "the work report stays out of the assistant thread");
      await showPanelView(session, "overview");
      await clickByRole(session, {
        role: "button",
        name: /Morning brief/,
        within: overview,
      });
      await waitForRole(
        session,
        {
          role: "textbox",
          name: await translate(session, "personal:routines.name"),
        },
        UI_TIMEOUT_MS,
      );
      await waitForRole(
        session,
        { role: "form", name: "Morning brief" },
        UI_TIMEOUT_MS,
      );
      return { workSessionId: work.sessionId };
    },
  ];
}

export function assistantGoalsStep(state, getStub) {
  return [
    "decisions and finished goals are settled from the overview",
    async ({ session }) => {
      await openAssistantsTab(session);
      await clickByRole(session, {
        role: "button",
        name: rowName(state.assistantName),
        within: {
          role: "region",
          name: await translate(session, "personal:roster.label"),
        },
      });
      const { homeSessionId, personaId } = state;
      const totals = await daemonRequest(session, "personalAgent.goal.create", {
        personaId,
        title: "Round the order totals",
        checks: [{ text: "Totals match the receipt" }],
      });
      await daemonRequest(session, "personalAgent.queue.setPaused", {
        paused: true,
      });
      await daemonRequest(session, "personalAgent.goal.create", {
        personaId,
        title: "Tidy the product photos",
        queue: {},
      });
      getStub().plan = {
        kind: "script",
        turns: [
          {
            toolCalls: [
              {
                name: "request_decide",
                arguments: {
                  key: "tax",
                  question: "Show prices with tax?",
                  options: [
                    { label: "With tax", detail: "What the customer pays" },
                    { label: "Without tax" },
                  ],
                  recommended: "With tax",
                  reason: "Shoppers compare final prices.",
                },
              },
              {
                name: "goal_finish",
                arguments: {
                  goal: totals.identifier,
                  conclusion: "Totals round per order now.",
                  deliverable: true,
                  acceptanceSteps: ["Open the cart and compare the total"],
                  checks: [
                    {
                      id: totals.checks[0].id,
                      state: "done",
                      result: "Three sample receipts match",
                    },
                  ],
                },
              },
            ],
          },
          { text: ["Both are in the overview."] },
        ],
      };
      await daemonRequest(session, "session.send", {
        sessionId: homeSessionId,
        messageId: crypto.randomUUID(),
        content: "How far are you?",
        attachments: [],
      });
      await showPanelView(session, "overview");
      const overview = {
        role: "region",
        name: await translate(session, "editor:actions.showAssistantOverview"),
      };
      const section = async (key) => ({
        role: "region",
        name: await translate(session, key),
        within: overview,
      });
      const queue = await section("personal:goal.queue.title");
      await waitForRole(session, queue, UI_TIMEOUT_MS);
      await waitForRole(session, {
        role: "button",
        name: /Tidy the product photos/,
        within: queue,
      });
      await clickByRole(
        session,
        {
          role: "button",
          name: /^With tax/,
          within: await section("personal:overview.needsYou"),
        },
        UI_TIMEOUT_MS,
      );
      await waitForNoRole(
        session,
        { role: "article", name: "Show prices with tax?" },
        UI_TIMEOUT_MS,
      );
      const answered = (
        await daemonRequest(session, "agentRequest.list", {
          sessionId: homeSessionId,
        })
      ).find((request) => request.key === "tax");
      check(
        answered.status === "done" &&
          answered.options.find(({ id }) => id === answered.answer.option)
            ?.label === "With tax",
        "the picked option is the answer",
        answered,
      );
      const review = await section("personal:overview.review");
      await clickByRole(
        session,
        {
          role: "button",
          name: await translate(session, "personal:goal.accept"),
          within: review,
        },
        UI_TIMEOUT_MS,
      );
      await waitForNoRole(session, review, UI_TIMEOUT_MS);
      const settled = await daemonRequest(session, "personalAgent.goal.get", {
        goal: totals.identifier,
      });
      check(settled.phase === "done", "the accepted goal is done", settled);
      return { goal: totals.identifier };
    },
  ];
}
