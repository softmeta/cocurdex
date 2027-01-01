import type {
  DelegationCatalog,
  DocumentAttachment,
  ImageAttachment,
  MessageAttachment,
  RemoteHostStatus,
  RemoteWorkSendPayload,
  RemoteWorkStarted,
  RemoteWorkStartPayload,
  RemoteWorkStatus,
  RemoteWorkTarget,
} from "@cocurdex/shared";

export interface RemoteWorkGateway {
  hosts(): { hostId: string; name: string; status: RemoteHostStatus }[];
  catalog(hostId: string): Promise<DelegationCatalog>;
  start(
    hostId: string,
    payload: RemoteWorkStartPayload,
  ): Promise<RemoteWorkStarted>;
  /** Copies a file stored on this computer to the paired one. */
  upload(
    hostId: string,
    attachment: ImageAttachment | DocumentAttachment,
  ): Promise<MessageAttachment>;
  status(hostId: string, sessionIds: string[]): Promise<RemoteWorkStatus[]>;
  send(
    hostId: string,
    payload: RemoteWorkSendPayload,
  ): Promise<RemoteWorkStatus>;
  stop(hostId: string, target: RemoteWorkTarget): Promise<RemoteWorkStatus>;
  handBack(hostId: string, target: RemoteWorkTarget): Promise<RemoteWorkStatus>;
  archive(hostId: string, target: RemoteWorkTarget): Promise<RemoteWorkStatus>;
  isUnreachable(error: unknown): boolean;
}
