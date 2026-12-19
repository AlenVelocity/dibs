import type { GroupInfo, MessageRef, TransportEvent } from './types.ts';

/**
 * The read half of a chat connection. The engine only ever holds this half,
 * so nothing that watches, classifies or prompts is able to send.
 */
export interface TransportReader {
  readonly kind: 'mock' | 'whatsapp';
  start(): Promise<void>;
  stop(): Promise<void>;
  subscribe(listener: (event: TransportEvent) => void): () => void;
  listGroups(): Promise<GroupInfo[]>;
  /** True when the original message is stored well enough to quote it. */
  canQuote(ref: MessageRef): boolean;
}

/** Thrown when a send was stopped before anything left: it is certain nothing was sent, so trying again is safe. */
export class NotSentError extends Error {}

/** The write half. Only ClaimService and ForwardService are given one. */
export interface TransportSender {
  sendQuotedText(ref: MessageRef, text: string): Promise<{ messageId: string }>;
  /** Forwards the original message, photo and caption, to one person. `phone` is digits only, country code first. */
  forwardMessage(ref: MessageRef, phone: string): Promise<{ messageId: string }>;
  /**
   * True when the group is closed to this account: only admins can post and it is not one.
   * Asked just before a reply, so one that could not be posted is never tried. A connection
   * that cannot tell leaves this out, and the group counts as open.
   */
  closedToMe?(groupId: string): Promise<boolean>;
}

export type Transport = TransportReader & TransportSender;

/** Splits a transport so the two halves can be handed to different owners. */
export function splitTransport(transport: Transport): {
  reader: TransportReader;
  sender: TransportSender;
} {
  const reader: TransportReader = {
    kind: transport.kind,
    start: () => transport.start(),
    stop: () => transport.stop(),
    subscribe: (listener) => transport.subscribe(listener),
    listGroups: () => transport.listGroups(),
    canQuote: (ref) => transport.canQuote(ref),
  };
  const sender: TransportSender = {
    sendQuotedText: (ref, text) => transport.sendQuotedText(ref, text),
    forwardMessage: (ref, phone) => transport.forwardMessage(ref, phone),
    closedToMe: async (groupId) => (await transport.closedToMe?.(groupId)) ?? false,
  };
  return { reader, sender };
}
