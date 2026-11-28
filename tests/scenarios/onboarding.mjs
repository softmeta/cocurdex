import { openScenarioApp } from "./lib/app.mjs";
import { check, readScenarioArgs, runScenario } from "./lib/app-session.mjs";
import { daemonRequest } from "./lib/daemon-rpc.mjs";
import {
  clickByRole,
  queryAllByRole,
  waitForNoRole,
  waitForRole,
} from "./lib/locate.mjs";
import {
  openAssistantsTab,
  openSettingsSection,
  translate,
} from "./lib/navigate.mjs";

const UI_TIMEOUT_MS = 30_000;
const UNREACHABLE_AI_MEMORY = "http://127.0.0.1:9";
const NEXT_LABEL_KEYS = [
  "onboarding:action.next",
  "onboarding:action.later",
  "onboarding:welcome.start",
];
const args = readScenarioArgs();
const state = {};

async function stepRegion(session, step) {
  return {
    role: "region",
    name: await translate(session, `onboarding:${step}.title`),
  };
}

async function waitForStep(session, step) {
  await waitForRole(session, await stepRegion(session, step), UI_TIMEOUT_MS);
}

async function clickNext(session, step) {
  const within = await stepRegion(session, step);
  for (const key of NEXT_LABEL_KEYS) {
    const query = {
      role: "button",
      name: await translate(session, key),
      within,
    };
    const [button] = await queryAllByRole(session, query);
    if (button) {
      await clickByRole(session, query, UI_TIMEOUT_MS);
      return;
    }
  }
  throw new Error(`No continue button on the ${step} step`);
}

async function currentRailLabel(session) {
  return session.run(
    () =>
      document
        .querySelector('[data-testid="app-rail"] [aria-current="page"]')
        ?.getAttribute("aria-label") ?? null,
  );
}

runScenario("onboarding", {
  open: () => openScenarioApp(args),
  setup: async ({ session }) => {
    state.memory = await daemonRequest(session, "memory.settings.get");
    await daemonRequest(session, "memory.settings.set", {
      settings: {
        ...state.memory,
        enabled: true,
        rsrs: false,
        provider: null,
        providers: {
          ...state.memory.providers,
          aiMemory: { serverUrl: UNREACHABLE_AI_MEMORY },
        },
      },
    });
    await daemonRequest(session, "onboarding.update", {
      step: "memory",
      completed: false,
    });
    await session.reload();
    return {};
  },
  steps: [
    [
      "an unfinished guide resumes at its saved step with ai-memory preselected",
      async ({ session }) => {
        await waitForStep(session, "memory");
        await waitForRole(
          session,
          {
            role: "combobox",
            name: await translate(session, "memory:settings.provider.title"),
          },
          UI_TIMEOUT_MS,
        );
        const shown = await session.run(
          () =>
            document.querySelector('[role="combobox"]')?.textContent?.trim() ??
            null,
        );
        check(shown === "ai-memory", "ai-memory is the preselected library", {
          shown,
        });
        return {};
      },
    ],
    [
      "continuing saves ai-memory and the last step opens the chosen feature",
      async ({ session }) => {
        await clickNext(session, "memory");
        await waitForStep(session, "workspace");
        const memory = await daemonRequest(session, "memory.settings.get");
        check(
          memory.enabled && memory.provider === "ai-memory",
          "the memory step saved ai-memory",
          { enabled: memory.enabled, provider: memory.provider },
        );
        const saved = await daemonRequest(session, "onboarding.get");
        check(
          saved.step === "workspace",
          "the reached step is persisted",
          saved,
        );

        await clickNext(session, "workspace");
        await waitForStep(session, "start");
        const notes = await translate(
          session,
          "onboarding:start.destinations.notes.title",
        );
        await clickByRole(
          session,
          {
            role: "button",
            name: await translate(session, "onboarding:start.open", {
              name: notes,
            }),
          },
          UI_TIMEOUT_MS,
        );
        await waitForNoRole(
          session,
          await stepRegion(session, "start"),
          UI_TIMEOUT_MS,
        );
        const railNotes = await translate(session, "editor:actions.showNotes");
        await session.waitUntil(
          (label) =>
            document
              .querySelector('[data-testid="app-rail"] [aria-current="page"]')
              ?.getAttribute("aria-label") === label,
          railNotes,
          UI_TIMEOUT_MS,
        );
        const done = await daemonRequest(session, "onboarding.get");
        check(
          done.step === null && typeof done.completedAt === "string",
          "finishing records completion",
          done,
        );
        return { rail: await currentRailLabel(session) };
      },
    ],
    [
      "settings reopen the guide at welcome and skipping completes it again",
      async ({ session }) => {
        await openAssistantsTab(session);
        await openSettingsSection(session, "general");
        await clickByRole(
          session,
          {
            role: "button",
            name: await translate(session, "settings:onboarding.reopen"),
          },
          UI_TIMEOUT_MS,
        );
        await waitForStep(session, "welcome");
        await clickByRole(
          session,
          {
            role: "button",
            name: await translate(session, "onboarding:action.skip"),
          },
          UI_TIMEOUT_MS,
        );
        await waitForNoRole(
          session,
          await stepRegion(session, "welcome"),
          UI_TIMEOUT_MS,
        );
        const done = await daemonRequest(session, "onboarding.get");
        check(
          typeof done.completedAt === "string",
          "skipping completes the guide",
          done,
        );
        return {};
      },
    ],
  ],
  teardown: async ({ session }) => {
    if (state.memory) {
      await daemonRequest(session, "memory.settings.set", {
        settings: state.memory,
      });
    }
  },
});
