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

async function providerPicker(session) {
  return {
    role: "combobox",
    name: await translate(session, "memory:settings.provider.title"),
  };
}

async function shownProvider(session) {
  await waitForRole(session, await providerPicker(session), UI_TIMEOUT_MS);
  return session.run(
    () =>
      document.querySelector('[role="combobox"]')?.textContent?.trim() ?? null,
  );
}

async function clickBack(session, step) {
  await clickByRole(
    session,
    {
      role: "button",
      name: await translate(session, "onboarding:action.back"),
      within: await stepRegion(session, step),
    },
    UI_TIMEOUT_MS,
  );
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
      memoryChosen: false,
    });
    await session.reload();
    return {};
  },
  steps: [
    [
      "an unfinished guide resumes at its saved step with ai-memory preselected",
      async ({ session }) => {
        await waitForStep(session, "memory");
        const shown = await shownProvider(session);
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
          saved.step === "workspace" && saved.memoryChosen,
          "the reached step and the library choice are persisted",
          saved,
        );
        return {};
      },
    ],
    [
      "choosing None survives going back and continuing again",
      async ({ session }) => {
        const none = await translate(session, "memory:settings.provider.none");
        await clickBack(session, "workspace");
        await waitForStep(session, "memory");
        await clickByRole(session, await providerPicker(session));
        await clickByRole(
          session,
          { role: "option", name: none },
          UI_TIMEOUT_MS,
        );
        await clickNext(session, "memory");
        await waitForStep(session, "workspace");
        await clickBack(session, "workspace");
        await waitForStep(session, "memory");
        const shown = await shownProvider(session);
        check(shown === none, "None stays selected after Back", { shown });
        await clickNext(session, "memory");
        await waitForStep(session, "workspace");
        const memory = await daemonRequest(session, "memory.settings.get");
        check(memory.provider === null, "continuing keeps None", {
          provider: memory.provider,
        });
        return {};
      },
    ],
    [
      "the progress steps jump to any step and save it",
      async ({ session }) => {
        const progress = {
          role: "list",
          name: await translate(session, "onboarding:progress.label"),
        };
        const jump = async (step) => {
          await clickByRole(
            session,
            {
              role: "button",
              name: await translate(
                session,
                `onboarding:progress.steps.${step}`,
              ),
              within: progress,
            },
            UI_TIMEOUT_MS,
          );
          await waitForStep(session, step);
        };
        await jump("providers");
        const saved = await daemonRequest(session, "onboarding.get");
        check(
          saved.step === "providers",
          "a jumped-to step is persisted",
          saved,
        );
        await jump("workspace");
        return {};
      },
    ],
    [
      "the last step opens the chosen feature",
      async ({ session }) => {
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
          typeof done.completedAt === "string" && done.memoryChosen,
          "skipping completes the guide and keeps the library choice",
          done,
        );

        await daemonRequest(session, "onboarding.update", {
          step: "memory",
          completed: false,
        });
        await session.reload();
        await waitForStep(session, "memory");
        const none = await translate(session, "memory:settings.provider.none");
        const shown = await shownProvider(session);
        check(shown === none, "a reopened guide does not re-recommend", {
          shown,
        });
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
          await stepRegion(session, "memory"),
          UI_TIMEOUT_MS,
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
