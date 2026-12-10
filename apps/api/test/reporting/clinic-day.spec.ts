import {
  clinicDays,
  inPieces,
  rebuiltRange,
  type ClinicFacts,
  type ReportedAppointment,
  type Span,
  type WeeklyHours,
} from '../../src/modules/reporting/clinic-day';

const CHICAGO = 'America/Chicago';
const DR_A = 'provider-a';
const DR_B = 'provider-b';
// 5 October 2026 is a Monday. In Chicago the clocks go forward on Sunday 8 March 2026 and
// back on Sunday 1 November 2026, both at 02:00.
const MONDAY = '2026-10-05';
const SPRING = '2026-03-08';
const AUTUMN = '2026-11-01';

const block = (
  weekday: number,
  startsLocal: string,
  endsLocal: string,
  more: Partial<WeeklyHours> = {},
): WeeklyHours => ({
  providerId: DR_A,
  weekday,
  startsLocal,
  endsLocal,
  capacity: 1,
  validFrom: '2026-01-01',
  validTo: null,
  ...more,
});
const span = (startsAt: string, endsAt: string): Span => ({
  startsAt: new Date(startsAt),
  endsAt: new Date(endsAt),
});
const appointment = (
  startsAt: string,
  minutes: number,
  status: ReportedAppointment['status'] = 'booked',
  moved = false,
): ReportedAppointment => ({
  startsAt: new Date(startsAt),
  endsAt: new Date(new Date(startsAt).getTime() + minutes * 60_000),
  status,
  moved,
});
const facts = (more: Partial<ClinicFacts>): ClinicFacts => ({
  zone: CHICAGO,
  hours: [],
  working: new Map([
    [DR_A, [{ startsOn: '2020-01-01', endsOn: null }]],
    [DR_B, [{ startsOn: '2020-01-01', endsOn: null }]],
  ]),
  away: new Map(),
  appointments: [],
  ...more,
});
const day = (date: string, more: Partial<ClinicFacts>) => {
  const [numbers, ...others] = clinicDays({ from: date, to: date }, facts(more));
  if (!numbers || others.length > 0) throw new Error('Expected one day');
  return numbers;
};
const available = (date: string, more: Partial<ClinicFacts>) => day(date, more).availableMinutes;

describe('the days the job rebuilds', () => {
  it('are the last 35 that are over on the clinic’s own calendar', () => {
    // 23:30 on 7 December in Chicago, and 16:30 on 8 December in Sydney.
    const now = new Date('2026-12-08T05:30:00Z');

    expect(rebuiltRange(now, CHICAGO)).toEqual({ from: '2026-11-02', to: '2026-12-06' });
    expect(rebuiltRange(now, 'Australia/Sydney')).toEqual({ from: '2026-11-03', to: '2026-12-07' });
    expect(clinicDays(rebuiltRange(now, CHICAGO), facts({}))).toHaveLength(35);
  });

  it('reach further back when asked, in pieces of 35 days that leave no day out', () => {
    const now = new Date('2026-12-08T05:30:00Z');
    const range = rebuiltRange(now, CHICAGO, 100);

    expect(range).toEqual({ from: '2026-08-29', to: '2026-12-06' });
    expect(inPieces(range)).toEqual([
      { from: '2026-08-29', to: '2026-10-02' },
      { from: '2026-10-03', to: '2026-11-06' },
      { from: '2026-11-07', to: '2026-12-06' },
    ]);
    expect(inPieces(rebuiltRange(now, CHICAGO))).toEqual([rebuiltRange(now, CHICAGO)]);
  });
});

describe('available minutes', () => {
  it('are the length of each block on its weekday, times its places', () => {
    const hours = [
      block(1, '09:00', '12:00'),
      block(1, '13:00', '17:00', { providerId: DR_B, capacity: 4 }),
      block(2, '09:00', '17:00'),
    ];

    expect(available(MONDAY, { hours })).toBe(180 + 4 * 240);
  });

  it('are zero for a clinic without hours', () => {
    expect(day(MONDAY, {})).toEqual({
      localDate: MONDAY,
      availableMinutes: 0,
      bookedMinutes: 0,
      appointmentCount: 0,
      openCount: 0,
      completedCount: 0,
      cancelledCount: 0,
      noShowCount: 0,
    });
  });

  it('count a block only on the dates it is valid for, both included', () => {
    const hours = [
      block(1, '09:00', '12:00', { validTo: '2026-10-05' }),
      block(1, '09:00', '17:00', { validFrom: '2026-10-12' }),
    ];
    const days = clinicDays({ from: '2026-10-05', to: '2026-10-19' }, facts({ hours }));

    expect(days.filter((one) => one.availableMinutes > 0)).toMatchObject([
      { localDate: '2026-10-05', availableMinutes: 180 },
      { localDate: '2026-10-12', availableMinutes: 480 },
      { localDate: '2026-10-19', availableMinutes: 480 },
    ]);
  });

  it('count a block only on the dates of the provider’s clinical role at the clinic', () => {
    const hours = [block(1, '09:00', '17:00')];
    const until = (endsOn: string) => new Map([[DR_A, [{ startsOn: '2026-01-01', endsOn }]]]);

    expect(available(MONDAY, { hours, working: until('2026-10-05') })).toBe(480);
    expect(available(MONDAY, { hours, working: until('2026-10-04') })).toBe(0);
    expect(available(MONDAY, { hours, working: new Map() })).toBe(0);
  });

  it('leave out the part of a day that a provider is away, and no other provider’s', () => {
    const hours = [
      block(1, '09:00', '17:00', { capacity: 2 }),
      block(1, '09:00', '17:00', { providerId: DR_B }),
    ];
    // 12:00 to 13:30 in Chicago.
    const away = new Map([[DR_A, [span('2026-10-05T17:00:00Z', '2026-10-05T18:30:00Z')]]]);

    expect(available(MONDAY, { hours, away })).toBe(2 * (480 - 90) + 480);
  });

  it('count time once when two exceptions overlap, and drop a part of a minute', () => {
    const hours = [block(1, '09:00', '17:00')];
    const away = new Map([
      [
        DR_A,
        [
          span('2026-10-05T17:00:00Z', '2026-10-05T18:00:00Z'),
          span('2026-10-05T17:30:00Z', '2026-10-05T19:00:30Z'),
        ],
      ],
    ]);

    expect(available(MONDAY, { hours, away })).toBe(480 - 121);
  });

  it('are zero when the exception covers the whole day, also a day of 25 hours', () => {
    const hours = [block(7, '00:00', '24:00')];
    const away = new Map([[DR_A, [span('2026-10-31T12:00:00Z', '2026-11-02T12:00:00Z')]]]);

    expect(available(AUTUMN, { hours, away })).toBe(0);
  });

  it('leave out the hour that the clocks skip', () => {
    expect(available(SPRING, { hours: [block(7, '01:00', '04:00')] })).toBe(120);
    expect(available(SPRING, { hours: [block(7, '01:00', '02:30')] })).toBe(60);
    expect(available(SPRING, { hours: [block(7, '00:00', '24:00')] })).toBe(23 * 60);
    expect(available(SPRING, { hours: [block(7, '09:00', '17:00')] })).toBe(480);
  });

  it('count the hour that the clocks repeat once, as slot search offers it', () => {
    expect(available(AUTUMN, { hours: [block(7, '00:00', '03:00')] })).toBe(180);
    expect(available(AUTUMN, { hours: [block(7, '01:00', '02:00')] })).toBe(60);
    expect(available(AUTUMN, { hours: [block(7, '00:00', '24:00')] })).toBe(24 * 60);
  });

  it('take an exception out of the repeated hour only where it was offered', () => {
    const hours = [block(7, '00:00', '03:00')];
    // The first 01:00 to 02:00, on summer time, and then the second, which is not offered.
    const first = new Map([[DR_A, [span('2026-11-01T06:00:00Z', '2026-11-01T07:00:00Z')]]]);
    const second = new Map([[DR_A, [span('2026-11-01T07:00:00Z', '2026-11-01T08:00:00Z')]]]);

    expect(available(AUTUMN, { hours, away: first })).toBe(120);
    expect(available(AUTUMN, { hours, away: second })).toBe(180);
  });
});

describe('booked minutes and counts', () => {
  it('count every appointment that holds a place, and each status in its own count', () => {
    const appointments = [
      appointment('2026-10-05T14:00:00Z', 20, 'completed'),
      appointment('2026-10-05T14:00:00Z', 20, 'completed'),
      appointment('2026-10-05T15:00:00Z', 30, 'no_show'),
      appointment('2026-10-05T16:00:00Z', 20, 'booked'),
      appointment('2026-10-05T17:00:00Z', 20, 'confirmed'),
      appointment('2026-10-05T18:00:00Z', 20, 'checked_in'),
      appointment('2026-10-05T19:00:00Z', 45, 'cancelled'),
    ];

    expect(day(MONDAY, { appointments })).toMatchObject({
      bookedMinutes: 130,
      appointmentCount: 6,
      // Booked and confirmed. The one that is checked in came, and is in no count of its own.
      openCount: 2,
      completedCount: 2,
      noShowCount: 1,
      cancelledCount: 1,
    });
  });

  it('count the appointments that nobody closed, apart from those with an outcome', () => {
    // A day of 40 appointments: 2 no-shows, 8 patients who came, and 30 that the desk left.
    const minute = (index: number) => `2026-10-05T14:${String(index).padStart(2, '0')}:00Z`;
    const statuses = [
      ...Array.from({ length: 2 }, () => 'no_show' as const),
      ...Array.from({ length: 5 }, () => 'completed' as const),
      ...Array.from({ length: 3 }, () => 'checked_in' as const),
      ...Array.from({ length: 20 }, () => 'booked' as const),
      ...Array.from({ length: 10 }, () => 'confirmed' as const),
    ];
    const appointments = statuses.map((status, index) => appointment(minute(index), 1, status));

    expect(day(MONDAY, { appointments })).toMatchObject({
      appointmentCount: 40,
      openCount: 30,
      noShowCount: 2,
      completedCount: 5,
      cancelledCount: 0,
    });
  });

  it('do not take an appointment that was moved for a cancellation', () => {
    const appointments = [
      appointment('2026-10-05T14:00:00Z', 20, 'cancelled', true),
      appointment('2026-10-06T14:00:00Z', 20, 'booked'),
    ];
    const days = clinicDays({ from: '2026-10-05', to: '2026-10-06' }, facts({ appointments }));

    expect(days).toMatchObject([
      { bookedMinutes: 0, appointmentCount: 0, cancelledCount: 0 },
      { bookedMinutes: 20, appointmentCount: 1, cancelledCount: 0 },
    ]);
  });

  it('give each appointment to the clinic’s own day, on days of 23 and 25 hours too', () => {
    const appointments = [
      // 23:50 on Saturday and 00:10 on Monday in Chicago, around the Sunday of each change.
      appointment('2026-03-08T05:50:00Z', 5),
      appointment('2026-03-08T06:00:00Z', 20, 'completed'),
      appointment('2026-03-09T04:50:00Z', 5, 'no_show'),
      appointment('2026-03-09T05:10:00Z', 5),
      appointment('2026-11-01T04:50:00Z', 5),
      // The second 01:30 of the night the clocks go back.
      appointment('2026-11-01T07:30:00Z', 30, 'completed'),
      appointment('2026-11-02T05:50:00Z', 5, 'no_show'),
      appointment('2026-11-02T06:10:00Z', 5),
    ];

    expect(day(SPRING, { appointments })).toMatchObject({
      bookedMinutes: 25,
      appointmentCount: 2,
      completedCount: 1,
      noShowCount: 1,
    });
    expect(day(AUTUMN, { appointments })).toMatchObject({
      bookedMinutes: 35,
      appointmentCount: 2,
      completedCount: 1,
      noShowCount: 1,
    });
  });

  it('cut an appointment that runs past midnight at the end of the day, and count it once', () => {
    // 23:40 on Monday to 00:20 on Tuesday in Chicago.
    const appointments = [appointment('2026-10-06T04:40:00Z', 40, 'completed')];
    const days = clinicDays({ from: '2026-10-05', to: '2026-10-06' }, facts({ appointments }));

    expect(days).toMatchObject([
      { bookedMinutes: 20, appointmentCount: 1, completedCount: 1 },
      { bookedMinutes: 20, appointmentCount: 0, completedCount: 0 },
    ]);
  });
});
