/**
 * One appointment, and what can be done with it, from a computer outside the clinic's zone.
 *
 * @time-zone Asia/Tokyo
 */
import type { Appointment, Me, Provider, Slot } from '@wardline/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { localDateAt, localTimeAt } from '@wardline/time';
import { clinicSystem, dana, refuse, type Person, type Route } from '../testing/clinic-system';
import { open } from '../testing/open';

const withRights = (...more: Me['permissions']): Person => ({
  ...dana,
  me: { ...dana.me, permissions: [...dana.me.permissions, 'appointment:read', ...more] },
});
const desk = withRights('appointment:book', 'appointment:reschedule', 'appointment:cancel');
const nurse = withRights(
  'appointment:book',
  'appointment:reschedule',
  'appointment:cancel',
  'appointment:check-in',
);
const viewer = withRights();
const HARBOUR = desk.me.clinics[0] as Me['clinics'][number];
const HALE: Provider = { id: 'pr-1', staffMemberId: 's-1', displayName: 'Dr Hale' };
const OKOYE: Provider = { id: 'pr-2', staffMemberId: 's-2', displayName: 'Nurse Okoye' };

const at = (startsAt: string) => ({
  startsAt,
  endsAt: new Date(Date.parse(startsAt) + 30 * 60_000).toISOString(),
  localDate: localDateAt(new Date(startsAt), HARBOUR.timeZone),
  localTime: localTimeAt(new Date(startsAt), HARBOUR.timeZone),
});
/** Tuesday 20 October 2026 at two in the afternoon in Halifax, tomorrow as the tests see it. */
const VISIT: Appointment = {
  id: 'ap-1',
  clinicId: HARBOUR.id,
  timeZone: HARBOUR.timeZone,
  providerId: HALE.id,
  type: { id: 't-1', name: 'Check-up', minutes: 30 },
  patient: { id: 'p-1', name: 'Ana Synthetic', recordNumber: 'WL-000123' },
  ...at('2026-10-20T17:00:00.000Z'),
  status: 'booked',
  version: 1,
  rescheduledFromId: null,
  cancelledReason: null,
};
const free = (startsAt: string, providerId = HALE.id): Slot => ({
  providerId,
  ...at(startsAt),
  placesLeft: 1,
});
const WEDNESDAY = free('2026-10-21T12:00:00.000Z');
const THURSDAY = free('2026-10-22T13:30:00.000Z');

const READ = 'GET /api/v1/appointments/ap-1';
const step = (name: string, id = 'ap-1') => `POST /api/v1/appointments/${id}/${name}`;
const SLOTS = `GET /api/v1/slots?clinicId=${HARBOUR.id}&typeId=t-1&providerId=${HALE.id}&from=2026-10-20&to=2026-10-26`;

/** One appointment as the API keeps it: a change needs the current version, and adds one. */
function kept(start: Appointment = VISIT) {
  let row = start;
  const becomes =
    (status: Appointment['status']): Route =>
    (_who, body: { version?: number; reason?: string } = {}) => {
      if (body.version !== undefined && body.version !== row.version) {
        return refuse(409, 'version-conflict');
      }
      row = { ...row, status, version: row.version + 1, cancelledReason: body.reason ?? null };
      return row;
    };
  return {
    /** Somebody at another desk gets there first. */
    changeElsewhere(change: Partial<Appointment>) {
      row = { ...row, ...change, version: row.version + 1 };
    },
    routes: {
      [READ]: () => row,
      [step('confirm')]: becomes('confirmed'),
      [step('cancel')]: becomes('cancelled'),
      [step('no-show')]: becomes('no_show'),
    } satisfies Record<string, Route>,
  };
}

function start(routes: Record<string, Route>, who = desk, path = '/schedule/appointments/ap-1') {
  const system = clinicSystem([who], {
    [`GET /api/v1/providers?clinicId=${HARBOUR.id}`]: () => ({ items: [HALE, OKOYE] }),
    ...routes,
  });
  system.signedIn(who);
  return { system, ...open(path) };
}
const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const fact = (name: string) => screen.getByText(name, { selector: 'dt' }).nextElementSibling;

// A quarter past nine on Monday 19 October at the clinic, and the evening of that day in Tokyo.
beforeEach(() => {
  localStorage.clear();
  jest.useFakeTimers({
    now: new Date('2026-10-19T11:15:00.000Z'),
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
});
afterEach(() => jest.useRealTimers());

it('runs on a computer in Tokyo', () => {
  expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(-540);
});

describe('an appointment', () => {
  it('is opened from the schedule, and shows the clinic’s date and time', async () => {
    const day = `GET /api/v1/appointments?clinicId=${HARBOUR.id}&from=2026-10-20&to=2026-10-20`;
    start(
      { ...kept().routes, [day]: () => ({ timeZone: HARBOUR.timeZone, items: [VISIT] }) },
      desk,
      '/schedule?date=2026-10-20',
    );
    await userEvent.click(
      await screen.findByRole('link', { name: 'Open the appointment of Ana Synthetic at 14:00' }),
    );
    expect(await screen.findByRole('heading', { name: 'Appointment', level: 1 })).toBeVisible();
    // Two in the afternoon on Tuesday at the clinic. In Tokyo it is two at night on Wednesday.
    expect(fact('When')).toHaveTextContent('Tuesday 20 October 2026, 14:00 to 14:30');
    expect(fact('With')).toHaveTextContent('Dr Hale, at Harbour Street');
    expect(fact('Status')).toHaveTextContent('Booked');
    expect(fact('Patient')).toHaveTextContent('Ana Synthetic, record WL-000123');
    expect(screen.getByText(/Times are those at Harbour Street/)).toBeVisible();
    // The name stays out of the tab title.
    expect(document.title).toBe('Appointment · Wardline');
  });

  it('is confirmed with one button', async () => {
    const { system } = start(kept().routes);
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('The appointment is confirmed.')).toBeVisible();
    expect(fact('Status')).toHaveTextContent('Confirmed');
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
    expect(system.sentTo(step('confirm'))).toHaveLength(1);
  });

  it('is cancelled with a reason, and can then no longer be changed', async () => {
    const { system } = start(kept().routes);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel the appointment' }));
    await press('Cancel it now');
    const reason = screen.getByLabelText(/Reason for cancelling/);
    expect(reason).toHaveFocus();
    expect(reason).toHaveAccessibleDescription(/Say why, in a few words/);
    expect(system.sentTo(step('cancel'))).toEqual([]);

    await userEvent.type(reason, ' Patient rang to cancel ');
    await press('Cancel it now');
    expect(await screen.findByText('The appointment is cancelled.')).toBeVisible();
    expect(fact('Status')).toHaveTextContent('Cancelled. Reason: Patient rang to cancel');
    expect(
      screen.getByText('Nothing can be changed: this appointment is cancelled.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Move' })).toBeNull();
    expect(system.sentTo(step('cancel'))).toEqual([
      { version: 1, reason: 'Patient rang to cancel' },
    ]);
  });

  it('keeps the appointment when somebody thinks better of cancelling', async () => {
    const { system } = start(kept().routes);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel the appointment' }));
    await press('Keep the appointment');
    expect(screen.queryByLabelText(/Reason for cancelling/)).toBeNull();
    expect(system.sentTo(step('cancel'))).toEqual([]);
  });

  it('says so when somebody else changed it first, and shows it as it is now', async () => {
    const visit = kept();
    const { system } = start(visit.routes);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel the appointment' }));
    await userEvent.type(screen.getByLabelText(/Reason for cancelling/), 'Provider away');
    visit.changeElsewhere({ status: 'confirmed' });
    await press('Cancel it now');

    const notice = await screen.findByText(
      /Somebody else changed this appointment first, so nothing was done/,
    );
    await waitFor(() => expect(notice.closest('[tabindex="-1"]')).toHaveFocus());
    expect(fact('Status')).toHaveTextContent('Confirmed');
    // What was typed is still there, and a second try uses the version that is now shown.
    expect(screen.getByLabelText(/Reason for cancelling/)).toHaveValue('Provider away');
    await press('Cancel it now');
    expect(await screen.findByText('The appointment is cancelled.')).toBeVisible();
    expect(system.sentTo(step('cancel'))).toEqual([
      { version: 1, reason: 'Provider away' },
      { version: 2, reason: 'Provider away' },
    ]);
  });

  it('is moved to a free time, and the new appointment points back at this one', async () => {
    const visit = kept();
    const moved: Appointment = {
      ...VISIT,
      id: 'ap-2',
      ...at(THURSDAY.startsAt),
      rescheduledFromId: 'ap-1',
    };
    const { system } = start({
      ...visit.routes,
      [SLOTS]: () => ({ timeZone: HARBOUR.timeZone, items: [WEDNESDAY, THURSDAY] }),
      [step('reschedule')]: (_who, body) => {
        visit.changeElsewhere({ status: 'cancelled' });
        return { ...moved, providerId: body.providerId };
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Move' }));
    // It looks from the day of the appointment, with the same provider.
    expect(await screen.findByLabelText('Provider')).toHaveDisplayValue('Dr Hale');
    expect(screen.getByLabelText('From date')).toHaveValue('2026-10-20');
    const thursday = await screen.findByRole('group', { name: 'Thursday 22 October 2026' });
    await userEvent.click(within(thursday).getByRole('button', { name: '10:30, Dr Hale' }));
    expect(screen.getByText(/^Move to Thursday 22 October 2026 at 10:30\./)).toBeVisible();
    expect(system.sentTo(step('reschedule'))).toEqual([]);

    await press('Move the appointment');
    expect(
      await screen.findByText('The appointment is moved. The earlier one is cancelled.'),
    ).toBeVisible();
    expect(fact('When')).toHaveTextContent('Thursday 22 October 2026, 10:30 to 11:00');
    expect(system.sentTo(step('reschedule'))).toEqual([
      { version: 1, providerId: HALE.id, startsAt: THURSDAY.startsAt },
    ]);
    await userEvent.click(screen.getByRole('link', { name: 'an earlier one' }));
    await waitFor(() => expect(fact('Status')).toHaveTextContent('Cancelled'));
    expect(fact('When')).toHaveTextContent('Tuesday 20 October 2026, 14:00 to 14:30');
  });

  it('says that the time has gone, shows the free times again, and leaves the appointment alone', async () => {
    let taken = false;
    const { system } = start({
      ...kept().routes,
      [SLOTS]: () => ({
        timeZone: HARBOUR.timeZone,
        items: taken ? [THURSDAY] : [WEDNESDAY, THURSDAY],
      }),
      [step('reschedule')]: () => {
        taken = true;
        return refuse(409, 'slot-taken');
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Move' }));
    await userEvent.click(await screen.findByRole('button', { name: '09:00, Dr Hale' }));
    await press('Move the appointment');
    expect(
      await screen.findByText(/That time has just gone to somebody else, so nothing has changed/),
    ).toBeVisible();
    await screen.findByRole('button', { name: '10:30, Dr Hale' });
    expect(screen.queryByRole('button', { name: '09:00, Dr Hale' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Move the appointment' })).toBeNull();
    expect(fact('When')).toHaveTextContent('Tuesday 20 October 2026, 14:00 to 14:30');
    expect(fact('Status')).toHaveTextContent('Booked');
    expect(system.requests.filter(({ call }) => call === SLOTS)).toHaveLength(2);
  });

  it('offers only what is left once it has started', async () => {
    // Started at nine at the clinic, a quarter of an hour ago.
    jest.setSystemTime(new Date('2026-10-19T12:15:00.000Z'));
    const { system } = start(kept({ ...VISIT, ...at('2026-10-19T12:00:00.000Z') }).routes, nurse);
    expect(
      await screen.findByText(
        /This appointment has already started, so it can no longer be moved or cancelled/,
      ),
    ).toBeVisible();
    for (const name of ['Confirm', 'Move', 'Cancel the appointment']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    await press('Record as not attended');
    expect(await screen.findByText('Recorded: the patient did not attend.')).toBeVisible();
    expect(fact('Status')).toHaveTextContent('Did not attend');
    expect(system.sentTo(step('no-show'))).toHaveLength(1);
  });

  it('does not offer the no-show to someone who does not check patients in', async () => {
    jest.setSystemTime(new Date('2026-10-19T12:15:00.000Z'));
    start(kept({ ...VISIT, ...at('2026-10-19T12:00:00.000Z') }).routes, desk);
    expect(await screen.findByText(/This appointment has already started/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Record as not attended' })).toBeNull();
  });

  it('says so when it started while the page was open', async () => {
    const visit = kept();
    start({ ...visit.routes, [step('cancel')]: () => refuse(409, 'invalid-transition') });
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel the appointment' }));
    await userEvent.type(screen.getByLabelText(/Reason for cancelling/), 'Too late');
    await press('Cancel it now');
    expect(
      await screen.findByText(
        /This appointment can no longer be changed in that way: it has started, or its status has changed/,
      ),
    ).toBeVisible();
    expect(fact('Status')).toHaveTextContent('Booked');
  });

  it('explains a failure and keeps what was typed', async () => {
    const { system } = start(kept().routes);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel the appointment' }));
    await userEvent.type(screen.getByLabelText(/Reason for cancelling/), 'Provider away');
    system.setReachable(false);
    await press('Cancel it now');
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not reach the server');
    expect(screen.getByLabelText(/Reason for cancelling/)).toHaveValue('Provider away');
    expect(fact('Status')).toHaveTextContent('Booked');
  });

  it('shows no buttons to someone who may only look', async () => {
    start(kept().routes, viewer);
    await screen.findByText('Tuesday 20 October 2026, 14:00 to 14:30');
    expect(screen.queryAllByRole('button', { name: /Confirm|Move|Cancel/ })).toEqual([]);
  });

  it('says so when there is no such appointment for this person', async () => {
    start({});
    expect(
      await screen.findByText('There is no appointment at this address that you can open.'),
    ).toBeVisible();
  });
});
