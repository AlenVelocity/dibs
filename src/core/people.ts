import { z } from 'zod';

/**
 * The people a photo can be forwarded to: the account's WhatsApp contacts and
 * the friends added by hand in Settings. A person is a name to find and the
 * number the photo goes to. The list stays on this computer.
 */
export interface Person {
  name: string;
  /** Digits only, country code first. Also what tells two people apart. */
  phone: string;
}

/** How many people one photo can go to in one go. WhatsApp's own apps stop at five chats per forward. */
export const MAX_PICKED = 5;
/** How many of the people forwarded to lately are kept at the top. */
export const RECENT_KEPT = 8;
/** An address book bigger than this is cut off. Far above any real one. */
const MAX_CONTACTS = 5000;

const PersonSchema = z.object({
  name: z.string().trim().min(1).max(80),
  phone: z.string().regex(/^\d{8,15}$/),
});

/** What is kept per account: the contacts WhatsApp reported and who was forwarded to lately. */
export const PeopleFileSchema = z.object({
  contacts: z.array(z.unknown()).catch([]).transform(valid),
  recent: z.array(z.string()).catch([]).transform((phones) => phones.filter((phone) => /^\d{8,15}$/.test(phone)).slice(0, RECENT_KEPT)),
});

export type PeopleFile = z.infer<typeof PeopleFileSchema>;

export const emptyPeople = (): PeopleFile => ({ contacts: [], recent: [] });

/** Keeps the entries that are a name and a full number, one per number. */
function valid(entries: unknown[]): Person[] {
  const seen = new Map<string, Person>();
  for (const entry of entries) {
    const person = PersonSchema.safeParse(entry);
    if (person.success && seen.size < MAX_CONTACTS) seen.set(person.data.phone, person.data);
  }
  return [...seen.values()];
}

/** Lower case, without accents, so "jose" finds "José". */
const plain = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase();

const byName = (a: Person, b: Person): number => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.phone.localeCompare(b.phone);

/** Adds contacts to the ones already known. A later name for the same number replaces the earlier one. */
export function addContacts(known: Person[], more: Person[]): Person[] {
  const merged = new Map(known.map((person) => [person.phone, person]));
  for (const person of valid(more)) {
    if (merged.size >= MAX_CONTACTS && !merged.has(person.phone)) continue;
    merged.set(person.phone, person);
  }
  return [...merged.values()];
}

/**
 * Everyone who can be chosen, by name. Someone added by hand keeps the name
 * they were given there, even if WhatsApp knows the number under another.
 */
export function everyone(friends: Person[], contacts: Person[]): Person[] {
  const merged = new Map(contacts.map((person) => [person.phone, person]));
  for (const friend of friends) merged.set(friend.phone, { name: friend.name, phone: friend.phone });
  return [...merged.values()].sort(byName);
}

/**
 * The people a search finds, best first: names that start with what was typed,
 * then names with a word that starts with it, then names that contain it.
 * Three or more digits also find a number. Nothing typed finds everyone.
 */
export function findPeople(people: Person[], typed: string): Person[] {
  const query = plain(typed.trim());
  if (!query) return people;
  const digits = query.replace(/\D/g, '');
  const ranked: { person: Person; rank: number }[] = [];
  for (const person of people) {
    const name = plain(person.name);
    const at = name.indexOf(query);
    let rank = -1;
    if (at === 0) rank = 0;
    else if (at > 0) rank = /[\s\-_.(]/.test(name[at - 1]!) ? 1 : 2;
    else if (digits.length >= 3 && digits.length === query.replace(/[\s+\-()]/g, '').length && person.phone.includes(digits)) rank = 3;
    if (rank >= 0) ranked.push({ person, rank });
  }
  return ranked.sort((a, b) => a.rank - b.rank || byName(a.person, b.person)).map((entry) => entry.person);
}

/** Puts the people just forwarded to at the front of the recent list. */
export function noteRecent(recent: string[], phones: string[]): string[] {
  const fresh = [...new Set(phones)];
  return [...fresh, ...recent.filter((phone) => !fresh.includes(phone))].slice(0, RECENT_KEPT);
}

/** The recent people who can still be chosen, most recent first. */
export function recentPeople(people: Person[], recent: string[]): Person[] {
  const known = new Map(people.map((person) => [person.phone, person]));
  return recent.flatMap((phone) => known.get(phone) ?? []);
}

/** A number as it is shown beside a name. */
export const shownPhone = (phone: string): string => `+${phone}`;
