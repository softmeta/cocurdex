import type { BuiltInAgentManifest } from "./manifest";

const inSession = "in-session" as const;

export const piManifest: BuiltInAgentManifest = {
  label: "Pi",
  transport: "native",
  planMode: false,
  writeModes: ["read-only"],
  defaultWriteMode: "read-only",
  supportsSteering: true,
  sessionTitleStrategy: "app-generated",
  runtimeAxes: { model: inSession, thinking: inSession },
  thinkingLevels: "app",
  fastMode: false,
  documentAttachments: false,
  modelCatalog: "app-providers",
  disableable: false,
  planUsage: false,
  rewind: true,
  executable: null,
  minimumVersion: null,
  installHint: null,
  /** The first mode is what a session without one runs with, so existing sessions keep full access. */
  permissionModes: [
    { id: "pi-full-access", risk: "dangerous" },
    { id: "pi-accept-edits", risk: "elevated" },
    { id: "pi-ask", risk: "normal" },
  ],
  rsrsHost: "pi",
  acpRegistryEquivalents: ["pi-acp"],
  skills: {
    rootIds: ["agents"],
    invocation: (name) => `/skill:${name} `,
  },
};
