import { dayBeforeAt, remindersFor } from '../../src/modules/notifications/reminder-times';

const CHICAGO = 'America/Chicago';
const BERLIN = 'Europe/Berlin';
const iso = (instant: Date) => instant.toISOString();

describe('reminder times', () => {
  it('is nine in the morning at the clinic, the day before', () => {
    // Tuesday 3 November 2026, 10:30 in Chicago and in Berlin.
    expect(iso(dayBeforeAt(new Date('2026-11-03T16:30:00Z'), CHICAGO))).toBe(
      '2026-11-02T15:00:00.000Z',
    );
    expect(iso(dayBeforeAt(new Date('2026-11-03T09:30:00Z'), BERLIN))).toBe(
      '2026-11-02T08:00:00.000Z',
    );
  });

  it('stays at nine when the clocks go forward in between', () => {
    // Monday 9 March 2026, 10:00 in Chicago. Clocks went forward on the Sunday at 02:00.
    expect(iso(dayBeforeAt(new Date('2026-03-09T15:00:00Z'), CHICAGO))).toBe(
      '2026-03-08T14:00:00.000Z',
    );
    // Sunday 8 March, 14:00, after the change. Nine on the Saturday is still on winter time.
    expect(iso(dayBeforeAt(new Date('2026-03-08T19:00:00Z'), CHICAGO))).toBe(
      '2026-03-07T15:00:00.000Z',
    );
  });

  it('stays at nine when the clocks go back in between', () => {
    // Monday 26 October 2026, 11:00 in Berlin. Clocks went back on the Sunday at 03:00.
    expect(iso(dayBeforeAt(new Date('2026-10-26T10:00:00Z'), BERLIN))).toBe(
      '2026-10-25T08:00:00.000Z',
    );
    // Monday 2 November 2026, 10:00 in Chicago, the day after its clocks went back.
    expect(iso(dayBeforeAt(new Date('2026-11-02T16:00:00Z'), CHICAGO))).toBe(
      '2026-11-01T15:00:00.000Z',
    );
  });

  it('plans an email the day before and an SMS two hours ahead', () => {
    expect(remindersFor(new Date('2026-11-03T16:30:00Z'), CHICAGO)).toEqual([
      { channel: 'email', lead: 'day_before', sendAt: new Date('2026-11-02T15:00:00Z') },
      { channel: 'sms', lead: 'two_hours', sendAt: new Date('2026-11-03T14:30:00Z') },
    ]);
  });

  it('takes two hours off the clock that runs, not the one on the wall', () => {
    // 03:30 in Chicago on the night the clocks go forward: two hours earlier it was 00:30.
    const [, sms] = remindersFor(new Date('2026-03-08T08:30:00Z'), CHICAGO);
    expect(iso(sms!.sendAt)).toBe('2026-03-08T06:30:00.000Z');
  });
});
