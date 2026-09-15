import {
  addDays,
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

  it('gives a clinic day its real length', () => {
    const hours = (date: string) => {
      const { start, end } = dayBounds(date, CHICAGO);
      return (end.getTime() - start.getTime()) / 3_600_000;
    };
    expect(hours('2026-10-05')).toBe(24);
    expect(hours('2026-03-08')).toBe(23);
    expect(hours('2026-11-01')).toBe(25);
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

  it('offers a skipped hour never and a repeated hour once', () => {
    const night = { zone: CHICAGO, startsLocal: '01:00', endsLocal: '04:00', durationMinutes: 60 };
    expect(slotsInBlock({ ...night, date: '2026-03-08' })).toHaveLength(2);
    expect(slotsInBlock({ ...night, date: '2026-11-01' })).toHaveLength(3);
  });
});
