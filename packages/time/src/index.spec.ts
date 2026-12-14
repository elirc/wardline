import {
  addDays,
  clinicTimeAt,
  dayBounds,
  isTimeZone,
  localDateAt,
  localTimeAt,
  slotsInBlock,
  toInstant,
  weekdayOf,
} from './index';

const CHICAGO = 'America/Chicago';
const LISBON = 'Europe/Lisbon';
const iso = (instant: Date | null) => instant?.toISOString() ?? null;

describe('clinic time', () => {
  it('knows real zones from made-up ones', () => {
    expect(isTimeZone(CHICAGO)).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
    expect(() => toInstant('2026-10-05', '09:00', 'Mars/Olympus')).toThrow(RangeError);
  });

  it('keeps nine in the morning at nine across a clock change', () => {
    expect(iso(toInstant('2026-10-30', '09:00', CHICAGO))).toBe('2026-10-30T14:00:00.000Z');
    expect(iso(toInstant('2026-11-02', '09:00', CHICAGO))).toBe('2026-11-02T15:00:00.000Z');
  });

  it('has no moment for a time the clocks skip', () => {
    expect(toInstant('2026-03-08', '02:30', CHICAGO)).toBeNull();
    expect(toInstant('2026-03-29', '01:30', LISBON)).toBeNull();
    expect(iso(toInstant('2026-03-08', '03:00', CHICAGO))).toBe('2026-03-08T08:00:00.000Z');
  });

  it('uses the first of two moments when an hour repeats', () => {
    expect(iso(toInstant('2026-11-01', '01:30', CHICAGO))).toBe('2026-11-01T06:30:00.000Z');
    expect(iso(toInstant('2026-10-25', '01:30', LISBON))).toBe('2026-10-25T00:30:00.000Z');
  });

  it('reads the date and time from the clinic, not from UTC', () => {
    const evening = new Date('2026-10-06T01:15:00Z');
    expect(localDateAt(evening, CHICAGO)).toBe('2026-10-05');
    expect(localTimeAt(evening, CHICAGO)).toBe('20:15');
  });

  it('writes a moment as the clinic sees it, with the offset of that day', () => {
    expect(clinicTimeAt(new Date('2026-10-06T01:15:00Z'), CHICAGO)).toBe(
      '2026-10-05T20:15:00-05:00',
    );
    expect(clinicTimeAt(new Date('2026-12-14T15:00:00Z'), CHICAGO)).toBe(
      '2026-12-14T09:00:00-06:00',
    );
    expect(clinicTimeAt(new Date('2026-07-01T08:30:00Z'), LISBON)).toBe(
      '2026-07-01T09:30:00+01:00',
    );
    expect(clinicTimeAt(new Date('2026-12-14T15:00:00Z'), 'UTC')).toBe('2026-12-14T15:00:00+00:00');
  });

  it('gives a clinic day its real length', () => {
    const hours = (date: string) => {
      const { start, end } = dayBounds(date, CHICAGO);
      return (end.getTime() - start.getTime()) / 3_600_000;
    };
    expect(hours('2026-10-05')).toBe(24);
    expect(hours('2026-03-08')).toBe(23);
    expect(hours('2026-11-01')).toBe(25);
  });

  describe.each(['2026-07-01T12:00:00Z', '2026-12-15T12:00:00Z'])('with the clock at %s', (now) => {
    beforeEach(() => jest.useFakeTimers({ now: new Date(now) }));
    afterEach(() => jest.useRealTimers());

    it('starts the day at the first of two midnights', () => {
      const { start, end } = dayBounds('2026-10-25', 'Atlantic/Azores');
      expect(iso(start)).toBe('2026-10-25T00:00:00.000Z');
      expect(iso(end)).toBe('2026-10-26T01:00:00.000Z');
    });

    it('starts the day after the gap when midnight is skipped', () => {
      const { start } = dayBounds('2026-04-24', 'Africa/Cairo');
      expect(localTimeAt(start, 'Africa/Cairo')).toBe('01:00');
      expect(localTimeAt(new Date(start.getTime() - 1), 'Africa/Cairo')).toBe('23:59');
    });

    it.each([
      'Atlantic/Azores',
      'America/Havana',
      'Africa/Cairo',
      'Australia/Lord_Howe',
      'Pacific/Chatham',
      CHICAGO,
    ])('leaves no gap between days in %s', (zone) => {
      const gaps: string[] = [];
      for (let date = '2026-01-01'; date < '2027-01-01'; date = addDays(date, 1)) {
        const today = dayBounds(date, zone);
        const isToday = localDateAt(today.start, zone) === date;
        const isNext = localDateAt(today.end, zone) === addDays(date, 1);
        const joined = iso(today.end) === iso(dayBounds(addDays(date, 1), zone).start);
        if (!isToday || !isNext || !joined) gaps.push(date);
      }
      expect(gaps).toEqual([]);
    });
  });

  it('counts days on the calendar', () => {
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(weekdayOf('2026-10-05')).toBe(1);
    expect(() => addDays('2026-02-30', 1)).toThrow(RangeError);
  });

  it('cuts a block into slots that fit', () => {
    const slots = slotsInBlock({
      date: '2026-10-05',
      zone: CHICAGO,
      startsLocal: '09:00',
      endsLocal: '10:10',
      durationMinutes: 30,
      stepMinutes: 20,
    });
    expect(slots.map((slot) => localTimeAt(slot.startsAt, CHICAGO))).toEqual([
      '09:00',
      '09:20',
      '09:40',
    ]);
    expect(iso(slots[2]?.endsAt ?? null)).toBe('2026-10-05T15:10:00.000Z');
  });

  it('lets a block end at midnight, written 24:00', () => {
    const evening = {
      zone: CHICAGO,
      startsLocal: '22:30',
      endsLocal: '24:00',
      durationMinutes: 30,
    };
    const slots = slotsInBlock({ ...evening, date: '2026-10-05' });
    expect(slots.map((slot) => localTimeAt(slot.startsAt, CHICAGO))).toEqual([
      '22:30',
      '23:00',
      '23:30',
    ]);
    expect(iso(slots.at(-1)?.endsAt ?? null)).toBe('2026-10-06T05:00:00.000Z');
    expect(() => slotsInBlock({ ...evening, date: '2026-10-05', startsLocal: '24:00' })).toThrow(
      RangeError,
    );
  });

  it('offers a skipped hour never and a repeated hour once', () => {
    const night = { zone: CHICAGO, startsLocal: '01:00', endsLocal: '04:00', durationMinutes: 60 };
    expect(slotsInBlock({ ...night, date: '2026-03-08' })).toHaveLength(2);
    expect(slotsInBlock({ ...night, date: '2026-11-01' })).toHaveLength(3);
  });

  it('leaves out a slot that would run into a skipped hour', () => {
    const night = { date: '2026-03-08', zone: CHICAGO, startsLocal: '01:30' };
    const starts = (block: { endsLocal: string; durationMinutes: number }) =>
      slotsInBlock({ ...night, ...block }).map((slot) => localTimeAt(slot.startsAt, CHICAGO));
    expect(starts({ endsLocal: '05:00', durationMinutes: 45 })).toEqual(['03:00', '03:45']);
    expect(starts({ endsLocal: '03:30', durationMinutes: 120 })).toEqual([]);
    // Ends at the very moment the clocks change, so nothing is lost.
    expect(starts({ endsLocal: '02:30', durationMinutes: 30 })).toEqual(['01:30']);
  });
});
