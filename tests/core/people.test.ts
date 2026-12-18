import { describe, expect, it } from 'vitest';
import { DEMO_CONTACTS } from '../../src/core/demo.ts';
import { addContacts, everyone, findPeople, MAX_PICKED, noteRecent, PeopleFileSchema, RECENT_KEPT, recentPeople, type Person } from '../../src/core/people.ts';

const SAM: Person = { name: 'Sam Okafor', phone: '919800000001' };
const RIA: Person = { name: 'Ria', phone: '447700900123' };
const JOSE: Person = { name: 'José Castillo', phone: '34600111222' };
const SAMIRA: Person = { name: 'Samira Haddad', phone: '96170123456' };
const ROSAMUND: Person = { name: 'Rosamund Pike', phone: '447700900999' };
const BOOK = [ROSAMUND, SAMIRA, JOSE, RIA, SAM];

const names = (people: Person[]) => people.map((person) => person.name);

describe('finding someone to forward to', () => {
  it('lists everyone when nothing is typed', () => {
    expect(findPeople(BOOK, '   ')).toEqual(BOOK);
  });

  it('puts names that start with what was typed first, then other words, then anywhere in the name', () => {
    expect(names(findPeople(BOOK, 'sam'))).toEqual(['Sam Okafor', 'Samira Haddad', 'Rosamund Pike']);
    expect(names(findPeople(BOOK, 'cast'))).toEqual(['José Castillo']);
    expect(names(findPeople(BOOK, 'oka'))).toEqual(['Sam Okafor']);
  });

  it('does not mind capitals or accents', () => {
    expect(names(findPeople(BOOK, 'JOSE'))).toEqual(['José Castillo']);
    expect(names(findPeople(BOOK, 'josé c'))).toEqual(['José Castillo']);
  });

  it('finds a number from three digits on, however it is spaced', () => {
    expect(names(findPeople(BOOK, '98000'))).toEqual(['Sam Okafor']);
    expect(names(findPeople(BOOK, '+44 7700'))).toEqual(['Ria', 'Rosamund Pike']);
    expect(findPeople(BOOK, '98')).toEqual([]);
  });

  it('finds nobody when nobody fits', () => {
    expect(findPeople(BOOK, 'zelda')).toEqual([]);
  });

  it('narrows an address book of 300 down in a few letters', () => {
    expect(DEMO_CONTACTS).toHaveLength(300);
    expect(new Set(DEMO_CONTACTS.map((person) => person.phone)).size).toBe(300);
    expect(PeopleFileSchema.parse({ contacts: DEMO_CONTACTS, recent: [] }).contacts).toHaveLength(300);

    const priya = findPeople(DEMO_CONTACTS, 'priya');
    expect(priya).toHaveLength(15);
    expect(priya.every((person) => person.name.startsWith('Priya '))).toBe(true);
    expect(names(findPeople(DEMO_CONTACTS, 'priya ok'))).toEqual(['Priya Okafor']);
    // A family name is found too, after the people whose own name starts that way.
    expect(findPeople(DEMO_CONTACTS, 'okafor')).toHaveLength(20);
  });
});

describe('the people who can be chosen', () => {
  it('are the contacts and the people added by hand, by name, one per number', () => {
    const friends = [{ name: 'Sammy (work)', phone: SAM.phone }, { name: 'Aunt Bea', phone: '15550100001' }];
    expect(everyone(friends, [SAM, RIA])).toEqual([
      { name: 'Aunt Bea', phone: '15550100001' },
      RIA,
      // The name given by hand wins over the one WhatsApp has for that number.
      { name: 'Sammy (work)', phone: SAM.phone },
    ]);
  });

  it('take a new name for a number already known, and drop anything that is not a name and a full number', () => {
    const merged = addContacts([SAM], [{ name: 'Sam O.', phone: SAM.phone }, RIA, { name: '', phone: '15550100002' }, { name: 'Short', phone: '123' }]);
    expect(merged).toEqual([{ name: 'Sam O.', phone: SAM.phone }, RIA]);
  });

  it('survive a damaged file as an empty list', () => {
    expect(PeopleFileSchema.parse({})).toEqual({ contacts: [], recent: [] });
    expect(PeopleFileSchema.parse({ contacts: 'nope', recent: [1, 2] })).toEqual({ contacts: [], recent: [] });
    expect(PeopleFileSchema.parse({ contacts: [SAM, { name: 'x' }, SAM], recent: [SAM.phone, 'abc'] })).toEqual({ contacts: [SAM], recent: [SAM.phone] });
  });
});

describe('the people forwarded to lately', () => {
  it('go to the front, latest first, without repeats', () => {
    expect(noteRecent([RIA.phone, SAM.phone], [SAM.phone])).toEqual([SAM.phone, RIA.phone]);
    expect(noteRecent([RIA.phone], [SAM.phone, JOSE.phone])).toEqual([SAM.phone, JOSE.phone, RIA.phone]);
  });

  it('are kept to a handful', () => {
    const many = Array.from({ length: 20 }, (_, n) => String(15550100000 + n));
    expect(noteRecent(many, [SAM.phone])).toHaveLength(RECENT_KEPT);
    expect(RECENT_KEPT).toBeGreaterThanOrEqual(MAX_PICKED);
  });

  it('are only shown while they can still be chosen', () => {
    expect(recentPeople([SAM, RIA], [RIA.phone, '15550100009', SAM.phone])).toEqual([RIA, SAM]);
  });
});
