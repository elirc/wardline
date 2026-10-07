import type { Random } from './random';

// The two halves are drawn apart, and most family names are made up, so that a pair is nobody
// in particular.
const GIVEN = [
  'Adaeze',
  'Alma',
  'Anders',
  'Anika',
  'Arjun',
  'Beatriz',
  'Callum',
  'Camila',
  'Chidi',
  'Clara',
  'Darius',
  'Elif',
  'Emeka',
  'Esme',
  'Farah',
  'Felix',
  'Freya',
  'Gabriel',
  'Hana',
  'Henrik',
  'Imani',
  'Ines',
  'Isak',
  'Jonas',
  'Junia',
  'Kai',
  'Kofi',
  'Laila',
  'Leona',
  'Linnea',
  'Mateo',
  'Mei',
  'Milan',
  'Nadia',
  'Naoki',
  'Nico',
  'Noor',
  'Odette',
  'Omar',
  'Paloma',
  'Priya',
  'Rafi',
  'Rhea',
  'Rohan',
  'Sanna',
  'Selim',
  'Signe',
  'Tariq',
  'Theo',
  'Uma',
  'Valentina',
  'Viktor',
  'Wren',
  'Yara',
  'Yusuf',
  'Zofia',
] as const;

const FAMILY = [
  'Alderwick',
  'Ashdown',
  'Barrowby',
  'Birchfold',
  'Brackenridge',
  'Calloway',
  'Coldbrook',
  'Dunmere',
  'Eastlake',
  'Elmhurst',
  'Fairbourne',
  'Fenwright',
  'Garrowby',
  'Glenhaven',
  'Hale',
  'Harrowgate',
  'Hollin',
  'Ironwood',
  'Kestrelby',
  'Larkspur',
  'Lindqvale',
  'Marlowe',
  'Merriden',
  'Northcote',
  'Oakhollow',
  'Okonmere',
  'Pellarin',
  'Quillfeather',
  'Ravenhall',
  'Redfern',
  'Rosewarne',
  'Saltmarsh',
  'Sandoval-Reyes',
  'Silverlock',
  'Stonebridge',
  'Tamsworth',
  'Thornbury',
  'Underhill',
  'Valdespar',
  'Wetherby',
  'Whitlow',
  'Yarrowdale',
] as const;

export interface PersonName {
  givenName: string;
  familyName: string;
}

export const personName = (random: Random): PersonName => ({
  givenName: random.pick(GIVEN),
  familyName: random.pick(FAMILY),
});

/** A number from the range that is set aside for examples: 555-0100 to 555-0199. */
export function phoneNumber(random: Random, areaCode: string): string {
  return `+1${areaCode}55501${String(random.int(0, 99)).padStart(2, '0')}`;
}

const STREETS = ['Alder', 'Birch', 'Canal', 'Juniper', 'Lantern', 'Mill', 'Orchard', 'Quarry'];

export const streetAddress = (random: Random) =>
  `${random.int(100, 1900)} ${random.pick(STREETS)} ${random.pick(['Street', 'Avenue', 'Road'])}`;
