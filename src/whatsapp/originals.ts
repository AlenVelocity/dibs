import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MessageRef } from '../core/types.ts';
import type { BaileysTransport } from './baileys-transport.ts';
import { packMessage, unpackMessage } from './connect.ts';

/** A photo in the feed: its id there, and the message it points at. */
export interface KeptPhoto {
  id: string;
  ref: MessageRef;
}

/**
 * The messages the feed's photos arrived as, kept in the account's folder.
 * WhatsApp can only be replied to, or a photo forwarded, with the original
 * message in hand, and the connection holds those in memory. Keeping them
 * beside the feed is what lets a photo from an earlier launch still be
 * answered. Nothing here sends anything.
 */
export class KeptOriginals {
  private readonly dir: string;
  private readonly transport: BaileysTransport;
  /** Photos whose message is on disk, or could not be written and is not tried again. */
  private readonly done = new Set<string>();

  constructor(dir: string, transport: BaileysTransport) {
    this.dir = dir;
    this.transport = transport;
    mkdirSync(dir, { recursive: true });
  }

  private file(id: string): string {
    return `${createHash('sha256').update(id).digest('hex').slice(0, 32)}.bin`;
  }

  /** Hands the connection back the messages of the photos kept from last time. */
  restore(photos: readonly KeptPhoto[]): void {
    for (const { id, ref } of photos) {
      const path = join(this.dir, this.file(id));
      if (!existsSync(path)) continue;
      const message = unpackMessage(readFileSync(path));
      if (message && this.transport.adoptOriginal(ref, message)) this.done.add(id);
    }
  }

  /** Writes the message of each photo that is not on disk yet. */
  save(photos: readonly KeptPhoto[]): void {
    for (const { id, ref } of photos) {
      if (this.done.has(id)) continue;
      const message = this.transport.original(ref);
      if (!message) continue;
      try {
        writeFileSync(join(this.dir, this.file(id)), packMessage(message), { mode: 0o600 });
      } catch {
        // That one photo cannot be replied to after a restart. The rest still can.
      }
      this.done.add(id);
    }
  }

  /** Deletes the messages of photos that are no longer in the feed. */
  keepOnly(photos: readonly KeptPhoto[]): void {
    const wanted = new Set(photos.map((photo) => this.file(photo.id)));
    for (const name of readdirSync(this.dir)) if (!wanted.has(name)) rmSync(join(this.dir, name), { force: true });
    const ids = new Set(photos.map((photo) => photo.id));
    for (const id of this.done) if (!ids.has(id)) this.done.delete(id);
  }
}
