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

/** The write half. Only ClaimService is given one. */
export interface TransportSender {
  sendQuotedText(ref: MessageRef, text: string): Promise<{ messageId: string }>;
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
  };
  return { reader, sender };
}
