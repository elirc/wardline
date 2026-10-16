import {
  openSlots,
  type Busy,
  type SlotSearch,
  type WeeklyBlock,
} from '../../src/modules/scheduling/slots';

const CHICAGO = 'America/Chicago';
const SYDNEY = 'Australia/Sydney';
const DR_A = 'provider-a';
const DR_B = 'provider-b';

const block = (
  weekday: number,
  startsLocal: string,
  endsLocal: string,
  more = {},
): WeeklyBlock => ({
  providerId: DR_A,
  weekday,
  startsLocal,
  endsLocal,
  capacity: 1,
  validFrom: '2026-01-01',
  validTo: null,
  ...more,
});
const busy = (startsAt: string, endsAt: string, providerId = DR_A): Busy => ({
  providerId,
  startsAt: new Date(startsAt),
  endsAt: new Date(endsAt),
});
const search = (more: Partial<SlotSearch>): SlotSearch => ({
  zone: CHICAGO,
  from: '2026-10-05',
  to: '2026-10-05',
  minutes: 30,
  now: new Date('2026-01-01T00:00:00Z'),
  blocks: [],
  working: new Map([
    [DR_A, [{ startsOn: '2020-01-01', endsOn: null }]],
    [DR_B, [{ startsOn: '2020-01-01', endsOn: null }]],
  ]),
  exceptions: [],
  booked: [],
  ...more,
});
const starts = (more: Partial<SlotSearch>) => openSlots(search(more)).map((slot) => slot.startsAt);
const times = (more: Partial<SlotSearch>) =>
  openSlots(search(more)).map((slot) => `${slot.localDate} ${slot.localTime}`);

describe('open slots', () => {
  // 5 October 2026 is a Monday.
  const monday = block(1, '09:00', '10:30');

  it('cut a block into slots of the appointment’s length, on the clinic’s clocks', () => {
    expect(openSlots(search({ blocks: [monday] }))).toEqual([
      {
        providerId: DR_A,
        startsAt: '2026-10-05T14:00:00.000Z',
        endsAt: '2026-10-05T14:30:00.000Z',
        localDate: '2026-10-05',
        localTime: '09:00',
        placesLeft: 1,
      },
      {
        providerId: DR_A,
        startsAt: '2026-10-05T14:30:00.000Z',
        endsAt: '2026-10-05T15:00:00.000Z',
        localDate: '2026-10-05',
        localTime: '09:30',
        placesLeft: 1,
      },
      {
        providerId: DR_A,
        startsAt: '2026-10-05T15:00:00.000Z',
        endsAt: '2026-10-05T15:30:00.000Z',
        localDate: '2026-10-05',
        localTime: '10:00',
        placesLeft: 1,
      },
    ]);
    // A slot that would run past the end of the block is not offered.
    expect(times({ blocks: [monday], minutes: 40 })).toEqual([
      '2026-10-05 09:00',
      '2026-10-05 09:40',
    ]);
  });

  it('come only from blocks for that weekday that are valid on the date', () => {
    const blocks = [
      block(1, '09:00', '09:30', { validTo: '2026-10-05' }),
      block(1, '13:00', '13:30', { validFrom: '2026-10-12' }),
      block(3, '15:00', '15:30'),
    ];
    expect(times({ blocks, from: '2026-10-05', to: '2026-10-18' })).toEqual([
      '2026-10-05 09:00',
      '2026-10-07 15:00',
      '2026-10-12 13:00',
      '2026-10-14 15:00',
    ]);
  });

  it('are offered only on days when the provider is a physician or a nurse at the clinic', () => {
    const daily = [1, 2, 3, 4, 5].map((weekday) => block(weekday, '09:00', '09:30'));
    const week = { blocks: daily, from: '2026-10-05', to: '2026-10-09' };
    const dates = (periods: { startsOn: string; endsOn: string | null }[]) =>
      openSlots(search({ ...week, working: new Map([[DR_A, periods]]) })).map((s) => s.localDate);

    // The last day counts, and so does the first.
    expect(dates([{ startsOn: '2020-01-01', endsOn: '2026-10-06' }])).toEqual([
      '2026-10-05',
      '2026-10-06',
    ]);
    expect(dates([{ startsOn: '2026-10-08', endsOn: null }])).toEqual(['2026-10-08', '2026-10-09']);
    // One role ended and another began later, with a gap between them.
    const twice = [
      { startsOn: '2020-01-01', endsOn: '2026-10-05' },
      { startsOn: '2026-10-09', endsOn: null },
    ];
    expect(dates(twice)).toEqual(['2026-10-05', '2026-10-09']);
    expect(dates([])).toEqual([]);
    expect(openSlots(search({ ...week, working: new Map() }))).toEqual([]);
  });

  it('are ordered by start, then by provider', () => {
    const blocks = [block(1, '09:00', '10:00', { providerId: DR_B }), block(1, '09:00', '10:00')];
    const found = openSlots(search({ blocks }));
    expect(found.map((slot) => `${slot.localTime} ${slot.providerId}`)).toEqual([
      `09:00 ${DR_A}`,
      `09:00 ${DR_B}`,
      `09:30 ${DR_A}`,
      `09:30 ${DR_B}`,
    ]);
  });

  it('are in the future', () => {
    const now = new Date('2026-10-05T14:30:00Z');
    expect(times({ blocks: [monday], now })).toEqual(['2026-10-05 10:00']);
  });

  it('are not offered inside an exception, however little of the slot it covers', () => {
    const blocks = [monday, block(1, '09:00', '10:30', { providerId: DR_B })];
    const exceptions = [busy('2026-10-05T14:45:00Z', '2026-10-05T15:00:00Z')];
    const found = openSlots(search({ blocks, exceptions }));
    expect(found.filter((slot) => slot.providerId === DR_A).map((slot) => slot.localTime)).toEqual([
      '09:00',
      '10:00',
    ]);
    expect(found.filter((slot) => slot.providerId === DR_B)).toHaveLength(3);
    // An exception that ends as a slot starts, or starts as it ends, leaves it alone.
    const touching = [
      busy('2026-10-05T13:00:00Z', '2026-10-05T14:00:00Z'),
      busy('2026-10-05T15:30:00Z', '2026-10-05T17:00:00Z'),
    ];
    expect(times({ blocks: [monday], exceptions: touching })).toHaveLength(3);
  });

  it('lose a place for each booking, and are not listed when full', () => {
    const session = block(1, '09:00', '10:30', { capacity: 2 });
    const booked = [
      busy('2026-10-05T14:00:00Z', '2026-10-05T14:30:00Z'),
      busy('2026-10-05T14:00:00Z', '2026-10-05T14:30:00Z'),
      // A longer appointment, perhaps at another clinic, that reaches into the last slot.
      busy('2026-10-05T15:15:00Z', '2026-10-05T16:00:00Z'),
      busy('2026-10-05T14:30:00Z', '2026-10-05T15:00:00Z', DR_B),
    ];
    const found = openSlots(search({ blocks: [session], booked }));
    expect(found.map((slot) => `${slot.localTime} ${slot.placesLeft}`)).toEqual([
      '09:30 2',
      '10:00 1',
    ]);
  });
});

describe('open slots when the clocks change', () => {
  it('skip the missing hour in Chicago', () => {
    // On 8 March 2026, a Sunday, 02:00 becomes 03:00.
    const night = block(7, '01:00', '04:00');
    const day = { from: '2026-03-08', to: '2026-03-08', blocks: [night] };
    expect(times(day)).toEqual([
      '2026-03-08 01:00',
      '2026-03-08 01:30',
      '2026-03-08 03:00',
      '2026-03-08 03:30',
    ]);
    expect(starts(day)).toEqual([
      '2026-03-08T07:00:00.000Z',
      '2026-03-08T07:30:00.000Z',
      '2026-03-08T08:00:00.000Z',
      '2026-03-08T08:30:00.000Z',
    ]);
    // A slot may end as the clocks change. It may not run into the hour that is missing.
    expect(times({ ...day, minutes: 60 })).toEqual(['2026-03-08 01:00', '2026-03-08 03:00']);
    expect(times({ ...day, minutes: 90 })).toEqual([]);
  });

  it('offer the repeated hour once in Chicago', () => {
    // On 1 November 2026, a Sunday, 02:00 becomes 01:00.
    const night = block(7, '00:00', '03:00');
    const day = { from: '2026-11-01', to: '2026-11-01', blocks: [night], minutes: 60 };
    expect(times(day)).toEqual(['2026-11-01 00:00', '2026-11-01 01:00', '2026-11-01 02:00']);
    expect(starts(day)).toEqual([
      '2026-11-01T05:00:00.000Z',
      '2026-11-01T06:00:00.000Z',
      '2026-11-01T08:00:00.000Z',
    ]);
  });

  it('keep nine in the morning at nine in Chicago, before and after', () => {
    const mornings = block(1, '09:00', '09:30');
    expect(starts({ from: '2026-10-26', to: '2026-11-02', blocks: [mornings] })).toEqual([
      '2026-10-26T14:00:00.000Z',
      '2026-11-02T15:00:00.000Z',
    ]);
    expect(starts({ from: '2026-03-02', to: '2026-03-09', blocks: [mornings] })).toEqual([
      '2026-03-02T15:00:00.000Z',
      '2026-03-09T14:00:00.000Z',
    ]);
  });

  it('skip the missing hour in Sydney, where it comes in October', () => {
    // On 4 October 2026, a Sunday, 02:00 becomes 03:00.
    const night = block(7, '01:00', '04:00');
    const day = { zone: SYDNEY, from: '2026-10-04', to: '2026-10-04', blocks: [night] };
    expect(times(day)).toEqual([
      '2026-10-04 01:00',
      '2026-10-04 01:30',
      '2026-10-04 03:00',
      '2026-10-04 03:30',
    ]);
    expect(starts(day)).toEqual([
      '2026-10-03T15:00:00.000Z',
      '2026-10-03T15:30:00.000Z',
      '2026-10-03T16:00:00.000Z',
      '2026-10-03T16:30:00.000Z',
    ]);
  });

  it('offer the repeated hour once in Sydney, where it comes in April', () => {
    // On 5 April 2026, a Sunday, 03:00 becomes 02:00.
    const night = block(7, '01:00', '04:00');
    const day = {
      zone: SYDNEY,
      from: '2026-04-05',
      to: '2026-04-05',
      blocks: [night],
      minutes: 60,
    };
    expect(times(day)).toEqual(['2026-04-05 01:00', '2026-04-05 02:00', '2026-04-05 03:00']);
    expect(starts(day)).toEqual([
      '2026-04-04T14:00:00.000Z',
      '2026-04-04T15:00:00.000Z',
      '2026-04-04T17:00:00.000Z',
    ]);
  });

  it('keep nine in the morning at nine in Sydney, before and after', () => {
    const mornings = block(1, '09:00', '09:30');
    const weeks = { zone: SYDNEY, blocks: [mornings] };
    expect(starts({ ...weeks, from: '2026-09-28', to: '2026-10-05' })).toEqual([
      '2026-09-27T23:00:00.000Z',
      '2026-10-04T22:00:00.000Z',
    ]);
    expect(starts({ ...weeks, from: '2026-03-30', to: '2026-04-06' })).toEqual([
      '2026-03-29T22:00:00.000Z',
      '2026-04-05T23:00:00.000Z',
    ]);
  });
});

describe('open slots where the clocks change at midnight', () => {
  const SANTIAGO = 'America/Santiago';
  // Saturdays, in blocks that run to the end of the day.
  const evening = block(6, '22:00', '24:00');

  it('offer the repeated last hour of the day once', () => {
    // On 4 April 2026, 24:00 becomes 23:00, so the day has 25 hours.
    const day = { zone: SANTIAGO, from: '2026-04-04', to: '2026-04-04', blocks: [evening] };
    expect(times({ ...day, minutes: 60 })).toEqual(['2026-04-04 22:00', '2026-04-04 23:00']);
    expect(openSlots(search({ ...day, minutes: 60 })).map((slot) => slot.endsAt)).toEqual([
      '2026-04-05T02:00:00.000Z',
      '2026-04-05T03:00:00.000Z',
    ]);
    expect(times({ ...day, minutes: 30 })).toEqual([
      '2026-04-04 22:00',
      '2026-04-04 22:30',
      '2026-04-04 23:00',
      '2026-04-04 23:30',
    ]);
  });

  it('let a slot end at midnight on the night the next hour is skipped', () => {
    // On 5 September 2026, 24:00 becomes 01:00 on the 6th.
    const day = { zone: SANTIAGO, from: '2026-09-05', to: '2026-09-05', blocks: [evening] };
    expect(starts({ ...day, minutes: 60 })).toEqual([
      '2026-09-06T02:00:00.000Z',
      '2026-09-06T03:00:00.000Z',
    ]);
    expect(openSlots(search({ ...day, minutes: 60 })).at(-1)?.endsAt).toBe(
      '2026-09-06T04:00:00.000Z',
    );
  });

  it('skip the first hour of the day that has none', () => {
    const morning = block(7, '00:00', '02:00');
    const day = { zone: SANTIAGO, from: '2026-09-06', to: '2026-09-06', blocks: [morning] };
    expect(times({ ...day, minutes: 60 })).toEqual(['2026-09-06 01:00']);
    expect(starts({ ...day, minutes: 60 })).toEqual(['2026-09-06T04:00:00.000Z']);
    expect(times({ ...day, minutes: 120 })).toEqual([]);
  });
});
