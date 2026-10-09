import type { Random } from './random';

// The two halves are drawn apart, so a pair is nobody in particular. Some pairs will also be
// somebody's real name. The address at example.com, the 555-01xx number and the invented
// street are what show that the person is not real.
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

// Invented, so that no address next to a real city and postcode is a place.
const STREETS = [
  'Emberwick',
  'Larkhollow',
  'Mossgate',
  'Pennywhistle',
  'Quillhaven',
  'Sablebrook',
  'Tindlewood',
  'Wrenfold',
];

export const streetAddress = (random: Random) =>
  `${random.int(100, 1900)} ${random.pick(STREETS)} ${random.pick(['Street', 'Avenue', 'Road'])}`;
