import { readFile } from "node:fs/promises";
import { requestDaemon } from "@windilo/daemon/client";
import {
  buildHostPairingLink,
  type HostAccessScope,
  type HostAddress,
  type HostDeviceApprovalFailure,
  type HostPushStatus,
  type HostRemoteAccessStatus,
  hostPairingAddresses,
  isHostAccessScope,
  OFFICIAL_PUSH_GATEWAY_URL,
  OFFICIAL_RELAY_URL,
  parseRelayCredential,
} from "@windilo/shared";
import { withDaemon } from "./daemon-command";
import {
  getRequiredFlag,
  type ParsedArgs,
  printResult,
  printRows,
  stringFlag,
} from "./parse-args";
import {
  handleRemoteHostCommand,
  isRemoteHostAction,
  REMOTE_HOST_USAGE_LINES,
} from "./remote-host-commands";

const DEFAULT_PAIRING_SCOPES: HostAccessScope[] = [
  "read",
  "interact",
  "approvals",
];

export function hostUsageLines() {
  return [
    "  windilo host status [--json]",
    "  windilo host remote enable [--port <port>] [--keep-awake on|off] | disable [--json]",
    "  windilo host relay set official|<url> [--relay-only on|off] [--credential <file>] | relay set --credential <file> | relay off [--json]",
    "  windilo host push set official|<url> | push off | push status [--json]",
    "  windilo host pair --label <name> [--scopes read,interact,approvals] [--ttl <minutes>] [--json]",
    "  windilo host pairings [--json] | host pairing cancel <pairing-id>",
    "  windilo host devices [--json] | host approve <device-id> --code <safety code> | host revoke <device-id>",
    "  windilo host scopes <device-id> --scopes read,interact,approvals,files.read [--json]",
    "  windilo host audit [--limit <n>] [--json]",
    "  windilo host traffic [--reset] [--json]",
    ...REMOTE_HOST_USAGE_LINES,
  ];
}

export function parseScopesFlag(value: string | undefined): HostAccessScope[] {
  if (!value) return DEFAULT_PAIRING_SCOPES;
  const scopes = value
    .split(",")
    .map((scope) => scope.trim())
    .filter(Boolean);
  const unknown = scopes.filter((scope) => !isHostAccessScope(scope));
  if (unknown.length > 0) {
    throw new Error(`Unknown scopes: ${unknown.join(", ")}`);
  }
  return scopes as HostAccessScope[];
}

export function buildPairingLinks(
  addresses: HostAddress[],
  code: string,
  hostKey: string,
) {
  return addresses.map((address) => ({
    kind: address.kind,
    url: buildHostPairingLink(address.url, code, hostKey),
  }));
}

function integerFlag(parsed: ParsedArgs, name: string) {
  const value = stringFlag(parsed, name);
  if (value === undefined) return undefined;
  const parsedValue = Number(value);
  if (!Number.isInteger(parsedValue)) {
    throw new Error(`--${name} must be an integer`);
  }
  return parsedValue;
}

function onOffFlag(parsed: ParsedArgs, name: string) {
  const value = stringFlag(parsed, name);
  if (value === undefined) return undefined;
  if (value === "on") return true;
  if (value === "off") return false;
  throw new Error(`--${name} must be on or off`);
}

function keepAwakeFlag(parsed: ParsedArgs) {
  return onOffFlag(parsed, "keep-awake");
}

function printRelayStatus(status: HostRemoteAccessStatus) {
  const { relay } = status;
  if (!relay.url) return;
  const mode = relay.relayOnly ? "relay only" : "relay and direct";
  console.log(`Relay ${relay.url} (${mode}): ${relay.state}`);
  if (relay.error) console.log(`  error: ${relay.error}`);
  if (relay.endpoint) console.log(`  relay     ${relay.endpoint}`);
}

async function readRelayCredential(file: string) {
  const token = (await readFile(file, "utf8")).trim();
  const credential = parseRelayCredential(token);
  if (!credential) {
    throw new Error(`${file} does not hold a relay credential token`);
  }
  return { token, relayUrl: credential.relayUrl };
}

async function setRelay(url: string | null | undefined, parsed: ParsedArgs) {
  const relayOnly = onOffFlag(parsed, "relay-only");
  const credentialFile = stringFlag(parsed, "credential");
  const credential = credentialFile
    ? await readRelayCredential(credentialFile)
    : undefined;
  const target = url === undefined ? credential?.relayUrl : url;
  if (target === undefined) {
    throw new Error("Pass a relay URL or --credential <file>");
  }
  const status = await withDaemon(() =>
    requestDaemon("host.relay.set", {
      url: target,
      ...(relayOnly === undefined ? {} : { relayOnly }),
      ...(credential === undefined ? {} : { credential: credential.token }),
    }),
  );
  if (parsed.flags.has("json")) {
    printResult(status, parsed);
    return;
  }
  if (!status.relay.url) {
    console.log("The relay is off");
    return;
  }
  if (!status.settings.enabled) {
    console.log(
      "The relay is set; run `windilo host remote enable` to connect.",
    );
  }
  printRelayStatus(status);
}

async function setPush(url: string | null, parsed: ParsedArgs) {
  const status = await withDaemon(() =>
    requestDaemon("host.push.set", { url }),
  );
  printPushStatus(status, parsed);
}

function printPushStatus(status: HostPushStatus, parsed: ParsedArgs) {
  if (parsed.flags.has("json")) {
    printResult(status, parsed);
    return;
  }
  console.log(
    status.url
      ? `Notifications go through the push gateway ${status.url}`
      : "Notifications are off",
  );
}

async function setRemoteAccess(enabled: boolean, parsed: ParsedArgs) {
  const keepAwake = keepAwakeFlag(parsed);
  const status = await withDaemon(async () => {
    const current = await requestDaemon("host.remoteAccess.get");
    return requestDaemon("host.remoteAccess.set", {
      enabled,
      port: integerFlag(parsed, "port") ?? current.settings.port,
      ...(keepAwake === undefined ? {} : { keepAwake }),
    });
  });
  if (parsed.flags.has("json")) {
    printResult(status, parsed);
    return;
  }
  if (status.error) throw new Error(status.error);
  if (!status.settings.enabled) {
    console.log("Remote access is off");
    return;
  }
  if (status.listening) {
    console.log(`Remote access is listening on port ${status.settings.port}`);
  }
  printRelayStatus(status);
  if (status.settings.keepAwake) {
    console.log("The desktop app keeps this computer awake while it is on.");
  }
  console.log(
    "Paired devices connect end-to-end encrypted to this computer's key.",
  );
  for (const address of status.addresses) {
    console.log(`  ${address.kind.padEnd(9)} ${address.url}`);
  }
}

const approvalFailureMessages: Record<HostDeviceApprovalFailure, string> = {
  notPending:
    "That device is not waiting for approval; its approval window may have expired",
  codeMismatch: "The safety code does not match the one the device shows",
  tooManyAttempts:
    "Too many wrong safety codes; the device was revoked and must pair again",
};

async function createPairing(parsed: ParsedArgs) {
  const ttl = integerFlag(parsed, "ttl");
  const { created, status } = await withDaemon(async () => ({
    created: await requestDaemon("host.pairing.create", {
      label: getRequiredFlag(parsed, "label"),
      scopes: parseScopesFlag(stringFlag(parsed, "scopes")),
      ...(ttl === undefined ? {} : { ttlMinutes: ttl }),
    }),
    status: await requestDaemon("host.remoteAccess.get"),
  }));
  const links = buildPairingLinks(
    hostPairingAddresses(status),
    created.code,
    created.hostKey,
  );
  if (parsed.flags.has("json")) {
    printResult({ ...created, links }, parsed);
    return;
  }
  console.log(`Pairing code: ${created.code}`);
  console.log(`Scopes: ${created.pairing.scopes.join(", ")}`);
  console.log(`Expires: ${created.pairing.expiresAt}`);
  console.log(
    "The device then waits for approval: run `windilo host approve <device-id> --code <safety code>` with the code the device shows.",
  );
  if (links.length === 0) {
    console.log(
      "Remote access is off. Run `windilo host remote enable` to get a pairing link.",
    );
    return;
  }
  for (const link of links) console.log(`  ${link.kind.padEnd(9)} ${link.url}`);
}

export async function handleHostCommand(
  action: string | undefined,
  args: string[],
  parsed: ParsedArgs,
): Promise<boolean> {
  if (action === "status") {
    const result = await withDaemon(async () => ({
      host: await requestDaemon("host.identity"),
      remoteAccess: await requestDaemon("host.remoteAccess.get"),
    }));
    printResult(result, parsed);
    return true;
  }
  if (action === "remotes" && isRemoteHostAction(args[0])) {
    await handleRemoteHostCommand(args[0], args.slice(1), parsed);
    return true;
  }
  if (action === "remote" && (args[0] === "enable" || args[0] === "disable")) {
    await setRemoteAccess(args[0] === "enable", parsed);
    return true;
  }
  if (action === "relay" && args[0] === "set") {
    const url = args[1] === "official" ? OFFICIAL_RELAY_URL : args[1];
    await setRelay(url, parsed);
    return true;
  }
  if (action === "relay" && args[0] === "off") {
    await setRelay(null, parsed);
    return true;
  }
  if (action === "push" && args[0] === "set" && args[1]) {
    const url = args[1] === "official" ? OFFICIAL_PUSH_GATEWAY_URL : args[1];
    await setPush(url, parsed);
    return true;
  }
  if (action === "push" && args[0] === "off") {
    await setPush(null, parsed);
    return true;
  }
  if (action === "push" && args[0] === "status") {
    const status = await withDaemon(() => requestDaemon("host.push.get"));
    printPushStatus(status, parsed);
    return true;
  }
  if (action === "pair") {
    await createPairing(parsed);
    return true;
  }
  if (action === "pairings") {
    const pairings = await withDaemon(() => requestDaemon("host.pairing.list"));
    printRows(pairings, ["id", "label", "expiresAt"], parsed);
    return true;
  }
  if (action === "pairing" && args[0] === "cancel" && args[1]) {
    const pairingId = args[1];
    const cancelled = await withDaemon(() =>
      requestDaemon("host.pairing.cancel", { pairingId }),
    );
    if (!cancelled) throw new Error(`No pending pairing ${pairingId}`);
    printResult(cancelled, parsed);
    return true;
  }
  if (action === "devices") {
    const devices = await withDaemon(() => requestDaemon("host.devices.list"));
    printRows(
      devices.map((device) => ({ ...device, scopes: device.scopes.join(",") })),
      [
        "id",
        "label",
        "scopes",
        "safetyCode",
        "pushPlatform",
        "lastSeenAt",
        "approvedAt",
        "approvalExpiresAt",
        "revokedAt",
      ],
      parsed,
    );
    return true;
  }
  if (action === "approve" && args[0]) {
    const deviceId = args[0];
    const code = getRequiredFlag(parsed, "code");
    const approval = await withDaemon(() =>
      requestDaemon("host.devices.approve", { deviceId, code }),
    );
    if (!approval.ok) throw new Error(approvalFailureMessages[approval.reason]);
    printResult(approval.device, parsed);
    return true;
  }
  if (action === "revoke" && args[0]) {
    const deviceId = args[0];
    const revoked = await withDaemon(() =>
      requestDaemon("host.devices.revoke", { deviceId }),
    );
    if (!revoked) throw new Error(`No device ${deviceId}`);
    printResult(revoked, parsed);
    return true;
  }
  if (action === "scopes" && args[0]) {
    const deviceId = args[0];
    const scopes = parseScopesFlag(getRequiredFlag(parsed, "scopes"));
    const updated = await withDaemon(() =>
      requestDaemon("host.devices.updateScopes", { deviceId, scopes }),
    );
    if (!updated) throw new Error(`No active device ${deviceId}`);
    printResult(updated, parsed);
    return true;
  }
  if (action === "traffic") {
    const method = parsed.flags.has("reset")
      ? "host.traffic.reset"
      : "host.traffic.get";
    const report = await withDaemon(() => requestDaemon(method));
    if (parsed.flags.has("json")) {
      printResult(report, parsed);
      return true;
    }
    console.log(`Remote traffic since ${report.since}`);
    printRows(
      report.frames,
      ["transport", "direction", "frames", "bytes"],
      parsed,
    );
    printRows(
      report.messages,
      ["transport", "direction", "category", "messages", "bytes"],
      parsed,
    );
    return true;
  }
  if (action === "audit") {
    const limit = integerFlag(parsed, "limit");
    const entries = await withDaemon(() =>
      requestDaemon("host.audit.list", limit === undefined ? {} : { limit }),
    );
    printRows(
      entries,
      ["at", "action", "actor", "subject", "remoteAddress"],
      parsed,
    );
    return true;
  }
  return false;
}
