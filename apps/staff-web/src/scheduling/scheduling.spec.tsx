/**
 * The schedule, seen from a computer that is not in the clinic's zone.
 *
 * @time-zone Asia/Tokyo
 */
import type { Me, Provider, ScheduledAppointment } from '@wardline/contracts';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { localDateAt, localTimeAt } from '@wardline/time';
import { clinicSystem, dana, sam, type Person } from '../testing/clinic-system';
import { open } from '../testing/open';
import { browserZone } from './dates';

jest.mock('./dates', () => ({ ...jest.requireActual('./dates'), browserZone: jest.fn() }));

// The front desk at Harbour Street, which is in Halifax.
const desk: Person = {
  ...dana,
  me: { ...dana.me, permissions: [...dana.me.permissions, 'appointment:read'] },
};
const [HARBOUR, MILL] = desk.me.clinics as [Me['clinics'][number], Me['clinics'][number]];
const HALE: Provider = { id: 'pr-1', staffMemberId: 's-1', displayName: 'Dr Hale' };
const OKOYE: Provider = { id: 'pr-2', staffMemberId: 's-2', displayName: 'Nurse Okoye' };

let count = 0;
/** An appointment as the API lists it: the local date and time are those in Halifax. */
function visit(startsAt: string, more: Partial<ScheduledAppointment> = {}): ScheduledAppointment {
  count += 1;
  const minutes = more.type?.minutes ?? 30;
  return {
    id: `ap-${count}`,
    clinicId: HARBOUR.id,
    timeZone: HARBOUR.timeZone,
    providerId: HALE.id,
    type: { id: 't-1', name: 'Check-up', minutes },
    patient: { id: `p-${count}`, name: `Patient ${count} Synthetic`, recordNumber: `WL-${count}` },
    startsAt,
    endsAt: new Date(Date.parse(startsAt) + minutes * 60_000).toISOString(),
    localDate: localDateAt(new Date(startsAt), HARBOUR.timeZone),
    localTime: localTimeAt(new Date(startsAt), HARBOUR.timeZone),
    status: 'booked',
    version: 1,
    ...more,
  };
}

const PROVIDERS = `GET /api/v1/providers?clinicId=${HARBOUR.id}`;
const days = (from: string, to = from, providerId?: string) =>
  `GET /api/v1/appointments?clinicId=${HARBOUR.id}&from=${from}&to=${to}${providerId ? `&providerId=${providerId}` : ''}`;
const listed =
  (...items: ScheduledAppointment[]) =>
  () => ({ timeZone: HARBOUR.timeZone, items });

function start(path: string, routes: Record<string, (who: Me) => unknown>, who = desk) {
  const system = clinicSystem([desk, sam], {
    [PROVIDERS]: () => ({ items: [HALE, OKOYE] }),
    ...routes,
  });
  system.signedIn(who);
  const asked = () =>
    system.requests.map(({ call }) => call).filter((call) => call.includes('/appointments?'));
  return { system, asked, ...open(path) };
}

it('runs on a computer in Tokyo, thirteen hours ahead of the clinic in winter', () => {
  // The comment at the top of this file asks for it. Every test below depends on it.
  expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(-540);
  expect(new Date('2026-10-19T12:00:00.000Z').getHours()).toBe(21);
});
beforeEach(() => {
  localStorage.clear();
  jest.mocked(browserZone).mockReturnValue('Asia/Tokyo');
});
afterEach(() => jest.useRealTimers());

/** Sets the clock and leaves the timers alone, which the screens and the tests wait on. */
function now(instant: string) {
  jest.useFakeTimers({
    now: new Date(instant),
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
}

describe('the day view', () => {
  it('has a column for each provider, with times on the clinic’s clocks', async () => {
    start('/schedule?date=2026-10-19', {
      [days('2026-10-19')]: listed(
        visit('2026-10-19T12:00:00.000Z'),
        visit('2026-10-19T12:30:00.000Z', { status: 'cancelled' }),
        visit('2026-10-19T17:15:00.000Z', { providerId: OKOYE.id, status: 'checked_in' }),
      ),
    });
    expect(
      await screen.findByRole('heading', { name: 'Schedule for Monday 19 October 2026' }),
    ).toBeVisible();
    const hale = within(await screen.findByRole('region', { name: 'Dr Hale' }));
    const [first, second] = hale.getAllByRole('listitem');
    // Noon in UTC is nine in Halifax and nine in the evening in Tokyo.
    expect(first).toHaveTextContent('09:00 to 09:30');
    expect(first).toHaveTextContent('Booked');
    expect(within(first!).getByRole('link', { name: /^Patient \d+ Synthetic$/ })).toHaveAttribute(
      'href',
      `/patients/${'p-'}${count - 2}`,
    );
    expect(second).toHaveTextContent('09:30 to 10:00');
    expect(second).toHaveTextContent('Cancelled');

    const okoye = within(screen.getByRole('region', { name: 'Nurse Okoye' }));
    expect(okoye.getByRole('listitem')).toHaveTextContent('14:15 to 14:45');
    expect(okoye.getByRole('listitem')).toHaveTextContent('Check-up');
    expect(okoye.getByRole('listitem')).toHaveTextContent('Checked in');
    expect(screen.getByText(/^Harbour Street, Monday 19 October 2026:/)).toHaveTextContent(
      '2 appointments, and 1 cancelled.',
    );
  });

  it('says whose time it shows when the computer is in another zone, and only then', async () => {
    const routes = { [days('2026-10-19')]: listed() };
    start('/schedule?date=2026-10-19', routes);
    expect(
      await screen.findByText(/Times are those at Harbour Street \(America\/Halifax\)/),
    ).toBeVisible();
    cleanup();

    jest.mocked(browserZone).mockReturnValue('America/Halifax');
    start('/schedule?date=2026-10-19', routes);
    await screen.findByRole('region', { name: 'Dr Hale' });
    expect(screen.queryByText(/Times are those at/)).toBeNull();
  });

  it('opens on today at the clinic, which is still yesterday there', async () => {
    // Half past ten in the morning of the 20th in Tokyo, and the evening of the 19th in Halifax.
    now('2026-10-20T01:30:00.000Z');
    const { asked } = start('/schedule', { [days('2026-10-19')]: listed() });
    expect(
      await screen.findByRole('heading', { name: 'Schedule for Monday 19 October 2026' }),
    ).toBeVisible();
    await screen.findByRole('region', { name: 'Dr Hale' });
    expect(asked()).toEqual([days('2026-10-19')]);
  });

  it('steps a day at a time over the night the clocks go back', async () => {
    // In Halifax the first of November 2026 has 25 hours.
    start('/schedule?date=2026-10-31', {
      [days('2026-10-31')]: listed(visit('2026-10-31T12:00:00.000Z')),
      [days('2026-11-01')]: listed(visit('2026-11-01T13:00:00.000Z')),
      [days('2026-11-02')]: listed(),
    });
    expect(await screen.findByText('09:00 to 09:30')).toBeVisible();
    await userEvent.click(screen.getByRole('link', { name: 'Next day' }));
    expect(
      await screen.findByRole('heading', { name: 'Schedule for Sunday 1 November 2026' }),
    ).toBeVisible();
    // An hour later in UTC, and still nine o'clock at the clinic.
    expect(await screen.findByText('09:00 to 09:30')).toBeVisible();
    expect(await screen.findByText(/Sunday 1 November 2026: 1 appointment\./)).toBeVisible();

    await userEvent.click(screen.getByRole('link', { name: 'Next day' }));
    expect(
      await screen.findByRole('heading', { name: 'Schedule for Monday 2 November 2026' }),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('link', { name: 'Previous day' }));
    await screen.findByRole('heading', { name: 'Schedule for Sunday 1 November 2026' });
    await userEvent.click(screen.getByRole('link', { name: 'Previous day' }));
    expect(
      await screen.findByRole('heading', { name: 'Schedule for Saturday 31 October 2026' }),
    ).toBeVisible();
  });

  it('shows the right hour on the day the clocks go forward', async () => {
    // The eighth of March 2026 has 23 hours in Halifax.
    start('/schedule?date=2026-03-08', {
      [days('2026-03-08')]: listed(
        visit('2026-03-08T05:30:00.000Z'),
        visit('2026-03-08T06:00:00.000Z'),
        visit('2026-03-08T12:00:00.000Z'),
      ),
    });
    const items = within(await screen.findByRole('region', { name: 'Dr Hale' })).getAllByRole(
      'listitem',
    );
    // Half past one, then the hour that does not exist, then three.
    expect(items[0]).toHaveTextContent('01:30 to 03:00');
    expect(items[1]).toHaveTextContent('03:00 to 03:30');
    expect(items[2]).toHaveTextContent('09:00 to 09:30');
  });

  it('goes to a date that is typed in, and back to the current day', async () => {
    now('2026-10-20T15:00:00.000Z');
    const { asked } = start('/schedule?date=2026-10-19', {
      [days('2026-10-19')]: listed(),
      [days('2026-12-24')]: listed(),
      [days('2026-10-20')]: listed(),
    });
    const field = await screen.findByLabelText('Go to date');
    expect(field).toHaveValue('2026-10-19');
    await userEvent.clear(field);
    await userEvent.type(field, '2026-12-24');
    // Typed, and not gone to yet: the person says when they are done.
    expect(field).toHaveValue('2026-12-24');
    expect(
      screen.getByRole('heading', { name: 'Schedule for Monday 19 October 2026' }),
    ).toBeVisible();
    await userEvent.keyboard('{Enter}');
    expect(
      await screen.findByRole('heading', { name: 'Schedule for Thursday 24 December 2026' }),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('link', { name: 'Current day' }));
    expect(
      await screen.findByRole('heading', { name: 'Schedule for Tuesday 20 October 2026' }),
    ).toBeVisible();
    // One load for each day that somebody asked for, and none for dates on the way.
    await screen.findByRole('region', { name: 'Dr Hale' });
    expect(asked()).toEqual([days('2026-10-19'), days('2026-12-24'), days('2026-10-20')]);
  });

  it('goes to a typed date with the button too, and nowhere for half a date', async () => {
    const { asked } = start('/schedule?date=2026-10-19', {
      [days('2026-10-19')]: listed(),
      [days('2026-10-23')]: listed(),
    });
    const field = await screen.findByLabelText('Go to date');
    await userEvent.clear(field);
    await userEvent.click(screen.getByRole('button', { name: 'Go' }));
    await userEvent.type(field, '2026-10-23');
    await userEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(
      await screen.findByRole('heading', { name: 'Schedule for Friday 23 October 2026' }),
    ).toBeVisible();
    // The field follows the day that is shown.
    expect(screen.getByLabelText('Go to date')).toHaveValue('2026-10-23');
    await screen.findByRole('region', { name: 'Dr Hale' });
    expect(asked()).toEqual([days('2026-10-19'), days('2026-10-23')]);
  });

  it('reads the day again only when somebody asks', async () => {
    const { asked } = start('/schedule?date=2026-10-19', { [days('2026-10-19')]: listed() });
    await screen.findByRole('region', { name: 'Dr Hale' });
    expect(asked()).toHaveLength(1);
    // A minute later, when the day on the screen counts as old.
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    try {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(asked()).toHaveLength(1);
    } finally {
      clock.mockRestore();
      focusManager.setFocused(undefined);
      onlineManager.setOnline(true);
    }
    await userEvent.click(screen.getByRole('button', { name: 'Load again' }));
    await waitFor(() => expect(asked()).toHaveLength(2));
  });

  it('pins what the hour that happens twice looks like', async () => {
    // On 1 November 2026 the clocks in Halifax go from two back to one. No clinic is open
    // then. If one ever is, this is what its schedule says, and the day view needs more.
    start('/schedule?date=2026-11-01', {
      [days('2026-11-01')]: listed(
        visit('2026-11-01T04:30:00.000Z', { type: { id: 't-2', name: 'Long visit', minutes: 45 } }),
        visit('2026-11-01T05:30:00.000Z'),
      ),
    });
    const items = within(await screen.findByRole('region', { name: 'Dr Hale' })).getAllByRole(
      'listitem',
    );
    // Half past one before the change, until a quarter past one after it.
    expect(items[0]).toHaveTextContent('01:30 to 01:15');
    // Half past one again, an hour later.
    expect(items[1]).toHaveTextContent('01:30 to 02:00');
  });

  it('keeps appointments of somebody who is no longer listed', async () => {
    start('/schedule?date=2026-10-19', {
      [days('2026-10-19')]: listed(visit('2026-10-19T12:00:00.000Z', { providerId: 'pr-gone' })),
    });
    const others = await screen.findByRole('region', { name: 'Provider no longer listed' });
    expect(within(others).getByRole('listitem')).toHaveTextContent('09:00 to 09:30');
    expect(
      within(screen.getByRole('region', { name: 'Dr Hale' })).getByText('No appointments'),
    ).toBeVisible();
  });

  it('gives each unlisted provider a column, so that two days are not read as one', async () => {
    start('/schedule?date=2026-10-19', {
      [days('2026-10-19')]: listed(
        visit('2026-10-19T12:00:00.000Z', { providerId: 'pr-gone' }),
        visit('2026-10-19T12:00:00.000Z', { providerId: 'pr-left' }),
        visit('2026-10-19T13:00:00.000Z', { providerId: 'pr-gone' }),
      ),
    });
    const first = await screen.findByRole('region', { name: 'Provider no longer listed (1 of 2)' });
    expect(within(first).getAllByRole('listitem')).toHaveLength(2);
    const second = screen.getByRole('region', { name: 'Provider no longer listed (2 of 2)' });
    expect(within(second).getAllByRole('listitem')).toHaveLength(1);
  });

  it('follows the chosen clinic', async () => {
    const mill = `GET /api/v1/appointments?clinicId=${MILL.id}&from=2026-10-19&to=2026-10-19`;
    start('/schedule?date=2026-10-19', {
      [days('2026-10-19')]: listed(),
      [`GET /api/v1/providers?clinicId=${MILL.id}`]: () => ({ items: [OKOYE] }),
      [mill]: () => ({ timeZone: MILL.timeZone, items: [] }),
    });
    await screen.findByRole('region', { name: 'Dr Hale' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Clinic' }), 'Mill Road');
    expect(
      await screen.findByText(/Times are those at Mill Road \(America\/Toronto\)/),
    ).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Dr Hale' })).toBeNull());
    expect(screen.getByRole('region', { name: 'Nurse Okoye' })).toBeVisible();
  });

  it('explains a failure and loads again on request', async () => {
    // The second try waits through two more attempts.
    const { system } = start('/schedule?date=2026-10-19', {});
    expect(await screen.findByRole('alert')).toBeVisible();
    system.setReachable(false);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByText(/We could not reach the server/, {}, { timeout: 8000 }),
    ).toBeVisible();
  }, 15_000);

  it('is linked only for people who may see appointments', async () => {
    start('/', {}, sam);
    await screen.findByRole('heading', { name: 'Today' });
    expect(screen.queryByRole('link', { name: 'Schedule' })).toBeNull();
  });
});

describe('the week view', () => {
  const WEEK = days('2026-10-26', '2026-11-01', HALE.id);

  it('shows one provider from Monday to Sunday, across a change of clocks', async () => {
    const { asked } = start('/schedule?date=2026-10-28', {
      [days('2026-10-28')]: listed(),
      [WEEK]: listed(
        visit('2026-10-26T12:00:00.000Z'),
        visit('2026-11-01T13:00:00.000Z'),
        // Half past eleven at night on Saturday in Halifax, and Sunday everywhere east of it.
        visit('2026-11-01T02:30:00.000Z'),
      ),
    });
    await userEvent.click(await screen.findByRole('link', { name: 'Week of Dr Hale' }));
    expect(
      await screen.findByRole('heading', { name: 'Week of Monday 26 October 2026' }),
    ).toBeVisible();
    await screen.findByRole('region', { name: 'Monday 26 October' });
    const names = screen
      .getAllByRole('region')
      .map((day) => day.getAttribute('aria-label'))
      .filter((name) => /October|November/.test(name ?? ''));
    expect(names).toEqual([
      'Monday 26 October',
      'Tuesday 27 October',
      'Wednesday 28 October',
      'Thursday 29 October',
      'Friday 30 October',
      'Saturday 31 October',
      'Sunday 1 November',
    ]);
    const day = (name: string) => within(screen.getByRole('region', { name }));
    expect(day('Monday 26 October').getByRole('listitem')).toHaveTextContent('09:00 to 09:30');
    expect(day('Saturday 31 October').getByRole('listitem')).toHaveTextContent('23:30 to 00:00');
    expect(day('Sunday 1 November').getByRole('listitem')).toHaveTextContent('09:00 to 09:30');
    expect(day('Tuesday 27 October').getByText('No appointments')).toBeVisible();
    expect(asked()).toContain(WEEK);
    // Never everybody's week, not even while the providers were still loading.
    expect(
      asked().filter((call) => call.includes('to=2026-11-01') && !call.includes('providerId')),
    ).toEqual([]);
  });

  it('changes provider and week, and opens a day', async () => {
    start(`/schedule/week?date=2026-10-28&provider=${HALE.id}`, {
      [WEEK]: listed(),
      [days('2026-10-26', '2026-11-01', OKOYE.id)]: listed(
        visit('2026-10-27T12:00:00.000Z', { providerId: OKOYE.id }),
      ),
      [days('2026-11-02', '2026-11-08', OKOYE.id)]: listed(),
      [days('2026-11-03')]: listed(),
    });
    await userEvent.selectOptions(await screen.findByLabelText('Provider'), 'Nurse Okoye');
    expect(await screen.findByText('09:00 to 09:30')).toBeVisible();
    expect(
      await screen.findByText(
        /Nurse Okoye at Harbour Street, Monday 26 October to Sunday 1 November 2026: 1 appointment\./,
      ),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('link', { name: 'Next week' }));
    expect(
      await screen.findByRole('heading', { name: 'Week of Monday 2 November 2026' }),
    ).toBeVisible();
    expect(screen.getByLabelText('Provider')).toHaveDisplayValue('Nurse Okoye');
    await userEvent.click(await screen.findByRole('link', { name: 'Tuesday 3 November' }));
    expect(
      await screen.findByRole('heading', { name: 'Schedule for Tuesday 3 November 2026' }),
    ).toBeVisible();
  });

  it('puts the provider it shows into the address, when the one asked for is not here', async () => {
    const { asked, router } = start('/schedule/week?date=2026-10-28&provider=pr-elsewhere', {
      [WEEK]: listed(),
    });
    expect(await screen.findByLabelText('Provider')).toHaveDisplayValue('Dr Hale');
    await waitFor(() =>
      expect(router.state.location.search).toBe(`?date=2026-10-28&provider=${HALE.id}`),
    );
    expect(asked()).toEqual([WEEK]);
  });

  it('says so when nobody can be booked', async () => {
    start('/schedule/week?date=2026-10-28', { [PROVIDERS]: () => ({ items: [] }) });
    expect(
      await screen.findByRole('heading', { name: 'Nobody can be booked at this clinic yet' }),
    ).toBeVisible();
  });
});
