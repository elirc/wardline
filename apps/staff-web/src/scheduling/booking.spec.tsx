/**
 * Booking, seen from a computer that is not in the clinic's zone.
 *
 * @time-zone Asia/Tokyo
 */
import type { AppointmentType, Me, PatientSummary, Provider, Slot } from '@wardline/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { localDateAt, localTimeAt } from '@wardline/time';
import { clinicSystem, dana, refuse, type Person, type Route } from '../testing/clinic-system';
import { open } from '../testing/open';

const desk: Person = {
  ...dana,
  me: {
    ...dana.me,
    permissions: [...dana.me.permissions, 'appointment:read', 'appointment:book'],
  },
};
const viewer: Person = {
  ...dana,
  me: { ...dana.me, permissions: [...dana.me.permissions, 'appointment:read'] },
};
const HARBOUR = desk.me.clinics[0] as Me['clinics'][number];
const HALE: Provider = { id: 'pr-1', staffMemberId: 's-1', displayName: 'Dr Hale' };
const OKOYE: Provider = { id: 'pr-2', staffMemberId: 's-2', displayName: 'Nurse Okoye' };
const CHECKUP: AppointmentType = {
  id: 't-1',
  name: 'Check-up',
  minutes: 30,
  patientBookable: true,
  version: 1,
};
const ANA: PatientSummary = {
  id: 'p-1',
  name: 'Ana Synthetic',
  recordNumber: 'WL-000123',
  dateOfBirth: '1984-03-09',
  clinicNames: ['Harbour Street'],
};

/** A free slot as the API lists it: the local date and time are those in Halifax. */
const free = (startsAt: string, providerId = HALE.id, placesLeft = 1): Slot => ({
  providerId,
  startsAt,
  endsAt: new Date(Date.parse(startsAt) + 30 * 60_000).toISOString(),
  localDate: localDateAt(new Date(startsAt), HARBOUR.timeZone),
  localTime: localTimeAt(new Date(startsAt), HARBOUR.timeZone),
  placesLeft,
});

const SEARCH = 'POST /api/v1/patients/search';
const BOOK = 'POST /api/v1/appointments';
const slotsFrom = (from: string, to: string, providerId?: string) =>
  `GET /api/v1/slots?clinicId=${HARBOUR.id}&typeId=t-1${providerId ? `&providerId=${providerId}` : ''}&from=${from}&to=${to}`;
const WEEK = slotsFrom('2026-10-19', '2026-10-25');
const DAY = `GET /api/v1/appointments?clinicId=${HARBOUR.id}&from=2026-10-19&to=2026-10-19`;
const offered = (...items: Slot[]) => ({ timeZone: HARBOUR.timeZone, items });
const NINE = free('2026-10-19T12:00:00.000Z');
const HALF_PAST = free('2026-10-19T12:30:00.000Z');
const TEN = free('2026-10-19T13:00:00.000Z', OKOYE.id, 3);

function start(routes: Record<string, Route>, who = desk, path = '/schedule/book?date=2026-10-19') {
  const system = clinicSystem([who], {
    [`GET /api/v1/providers?clinicId=${HARBOUR.id}`]: () => ({ items: [HALE, OKOYE] }),
    'GET /api/v1/appointment-types': () => ({ items: [CHECKUP] }),
    [SEARCH]: () => ({ items: [ANA], nextCursor: null }),
    [DAY]: () => ({ timeZone: HARBOUR.timeZone, items: [] }),
    ...routes,
  });
  system.signedIn(who);
  const { router } = open(path);
  const booked = () => system.requests.filter(({ call }) => call === BOOK);
  return { system, booked, router };
}

async function choosePatient() {
  await userEvent.type(await screen.findByLabelText('Patient name'), 'synthetic');
  await userEvent.click(screen.getByRole('button', { name: 'Find patient' }));
  await userEvent.click(
    await screen.findByRole('button', { name: /^Ana Synthetic, born 9 March 1984/ }),
  );
}
async function chooseType() {
  // The types are loaded after the page is there.
  await screen.findByRole('option', { name: 'Check-up, 30 minutes' });
  await userEvent.selectOptions(screen.getByLabelText('Appointment type'), 'Check-up, 30 minutes');
}
const confirm = () => userEvent.click(screen.getByRole('button', { name: 'Book appointment' }));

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

describe('booking an appointment', () => {
  it('goes from the patient to the type, the time and the confirmation', async () => {
    const { booked } = start({
      [WEEK]: () => offered(NINE, HALF_PAST, TEN),
      [BOOK]: (_who, body) => ({ id: 'ap-1', ...body }),
    });
    expect(
      await screen.findByText(/^Still to choose: a patient, an appointment type, a time\./),
    ).toBeVisible();
    await choosePatient();
    expect(screen.getByText('Ana Synthetic')).toBeVisible();
    await chooseType();

    const monday = await screen.findByRole('group', { name: 'Monday 19 October 2026' });
    // Clinic time. On this computer's clock the first one is at nine in the evening.
    const times = within(monday)
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(times).toEqual([
      '09:00, Dr Hale',
      '09:30, Dr Hale',
      '10:00, Nurse Okoye, 3 places left',
    ]);
    expect(
      screen.getByText(/Times are those at Harbour Street \(America\/Halifax\)/),
    ).toBeVisible();
    expect(
      screen.getByText(/Monday 19 October to Sunday 25 October 2026: 3 free times\./),
    ).toBeVisible();

    const slot = within(monday).getByRole('button', { name: '09:30, Dr Hale' });
    await userEvent.click(slot);
    expect(slot).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByText(
        'Check-up for Ana Synthetic (record WL-000123) on Monday 19 October 2026 at 09:30 with Dr Hale, at Harbour Street.',
      ),
    ).toBeVisible();
    expect(booked()).toEqual([]);

    await confirm();
    expect(await screen.findByText('The appointment is booked.')).toBeVisible();
    expect(
      screen.getByRole('heading', { name: 'Schedule for Monday 19 October 2026' }),
    ).toBeVisible();
    expect(booked().map(({ body }) => body)).toEqual([
      {
        patientId: 'p-1',
        clinicId: HARBOUR.id,
        providerId: HALE.id,
        typeId: 't-1',
        startsAt: '2026-10-19T12:30:00.000Z',
      },
    ]);
    expect(booked()[0]?.key).toMatch(/^[0-9a-f]{32}$/);
  });

  it('says that the time has gone, shows the free times again, and keeps the patient and the type', async () => {
    let taken = false;
    const { system, booked } = start({
      [WEEK]: () => (taken ? offered(HALF_PAST, TEN) : offered(NINE, HALF_PAST, TEN)),
      [BOOK]: (_who, body) => {
        if (body.startsAt !== NINE.startsAt) return { id: 'ap-2', ...body };
        taken = true;
        return refuse(409, 'slot-taken');
      },
    });
    await choosePatient();
    await chooseType();
    await userEvent.click(await screen.findByRole('button', { name: '09:00, Dr Hale' }));
    await confirm();

    const notice = await screen.findByText(
      /That time has just gone to somebody else, so nothing has changed/,
    );
    expect(notice).toBeVisible();
    await waitFor(() => expect(notice.closest('[tabindex="-1"]')).toHaveFocus());
    // Read again, and the one that went is no longer offered.
    await screen.findByRole('button', { name: '09:30, Dr Hale' });
    expect(screen.queryByRole('button', { name: '09:00, Dr Hale' })).toBeNull();
    expect(system.requests.filter(({ call }) => call === WEEK)).toHaveLength(2);
    // Nothing else was lost.
    expect(screen.getByText('Ana Synthetic')).toBeVisible();
    expect(screen.getByLabelText('Appointment type')).toHaveDisplayValue('Check-up, 30 minutes');
    expect(screen.getByText(/^Still to choose: a time\./)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Book appointment' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: '09:30, Dr Hale' }));
    expect(screen.queryByText(/That time has just gone/)).toBeNull();
    await confirm();
    expect(await screen.findByText('The appointment is booked.')).toBeVisible();
    const [first, second] = booked();
    expect((second?.body as { startsAt: string }).startsAt).toBe(HALF_PAST.startsAt);
    // Another slot is another booking, with a key of its own.
    expect(second?.key).not.toBe(first?.key);
  });

  it('treats a time that is no longer offered in the same way', async () => {
    start({
      [WEEK]: () => offered(NINE),
      [BOOK]: () => refuse(422, 'outside-availability'),
    });
    await choosePatient();
    await chooseType();
    await userEvent.click(await screen.findByRole('button', { name: '09:00, Dr Hale' }));
    await confirm();
    expect(await screen.findByText(/That time has just gone to somebody else/)).toBeVisible();
    expect(screen.getByText('Ana Synthetic')).toBeVisible();
  });

  it('repeats the same key when the same booking is sent again after a failure', async () => {
    const { system, booked } = start({
      [WEEK]: () => offered(NINE),
      [BOOK]: (_who, body) => ({ id: 'ap-3', ...body }),
    });
    await choosePatient();
    await chooseType();
    await userEvent.click(await screen.findByRole('button', { name: '09:00, Dr Hale' }));
    system.setReachable(false);
    await confirm();
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not reach the server');
    // The choice is still there.
    expect(screen.getByRole('button', { name: '09:00, Dr Hale' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    system.setReachable(true);
    await confirm();
    expect(await screen.findByText('The appointment is booked.')).toBeVisible();
    expect(booked()).toHaveLength(2);
    expect(booked()[1]?.key).toBe(booked()[0]?.key);
  });

  it('explains a refusal for another reason and keeps every choice', async () => {
    start({
      [WEEK]: () => offered(NINE),
      [BOOK]: () =>
        refuse(422, 'patient-not-at-clinic', {
          title: 'The patient is not registered at this clinic.',
        }),
    });
    await choosePatient();
    await chooseType();
    await userEvent.click(await screen.findByRole('button', { name: '09:00, Dr Hale' }));
    await confirm();
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByText(/That time has just gone/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Book appointment' })).toBeVisible();
  });

  it('works with the keyboard alone', async () => {
    const { booked } = start({
      [WEEK]: () => offered(NINE),
      [BOOK]: (_who, body) => ({ id: 'ap-4', ...body }),
    });
    const name = await screen.findByLabelText('Patient name');
    name.focus();
    await userEvent.keyboard('synthetic{Enter}');
    const found = await screen.findByRole('button', { name: /^Ana Synthetic/ });
    found.focus();
    await userEvent.keyboard('{Enter}');
    const type = await screen.findByLabelText('Appointment type');
    type.focus();
    await userEvent.selectOptions(type, 't-1');
    const slot = await screen.findByRole('button', { name: '09:00, Dr Hale' });
    slot.focus();
    await userEvent.keyboard(' ');
    expect(slot).toHaveAttribute('aria-pressed', 'true');
    // The confirmation comes after the times in the order of the page.
    await userEvent.tab();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Book appointment' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText('The appointment is booked.')).toBeVisible();
    expect(booked()).toHaveLength(1);
  });

  it('asks for one provider, and for later dates, and drops a time chosen before', async () => {
    start({
      [WEEK]: () => offered(NINE, TEN),
      [slotsFrom('2026-10-19', '2026-10-25', OKOYE.id)]: () => offered(TEN),
      [slotsFrom('2026-10-26', '2026-11-01', OKOYE.id)]: () =>
        // Half past eleven at night on Saturday in Halifax, and Sunday in Tokyo.
        offered(
          free('2026-11-01T02:30:00.000Z', OKOYE.id),
          free('2026-11-01T13:00:00.000Z', OKOYE.id),
        ),
    });
    await choosePatient();
    await chooseType();
    await userEvent.click(await screen.findByRole('button', { name: '09:00, Dr Hale' }));
    expect(screen.getByRole('button', { name: 'Book appointment' })).toBeVisible();

    await userEvent.selectOptions(screen.getByLabelText('Provider'), 'Nurse Okoye');
    expect(await screen.findByText(/: 1 free time\./)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Book appointment' })).toBeNull();
    expect(screen.queryByRole('button', { name: '09:00, Dr Hale' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Later dates' }));
    // The week in which the clocks go back at the clinic.
    const saturday = await screen.findByRole('group', { name: 'Saturday 31 October 2026' });
    expect(within(saturday).getByRole('button')).toHaveTextContent('23:30, Nurse Okoye');
    const sunday = screen.getByRole('group', { name: 'Sunday 1 November 2026' });
    expect(within(sunday).getByRole('button')).toHaveTextContent('09:00, Nurse Okoye');
    expect(
      screen.getByText(/Monday 26 October to Sunday 1 November 2026: 2 free times\./),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Earlier dates' })).toBeVisible();
  });

  it('says so when no time is free, and when the times cannot be read', async () => {
    let works = false;
    start({ [WEEK]: () => (works ? offered() : refuse(403, 'forbidden')) });
    await chooseType();
    const notice = await screen.findByRole('alert');
    works = true;
    await userEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { name: 'No free times in these seven days' }),
    ).toBeVisible();
  });

  it('never starts before today at the clinic', async () => {
    // Asked for a day last week. Today is the 19th at the clinic, and already the 19th in Tokyo.
    start({ [WEEK]: () => offered(NINE) }, desk, '/schedule/book?date=2026-10-12');
    await chooseType();
    expect(await screen.findByRole('button', { name: '09:00, Dr Hale' })).toBeVisible();
    expect(screen.getByLabelText('From date')).toHaveValue('2026-10-19');
    expect(screen.queryByRole('button', { name: 'Earlier dates' })).toBeNull();
  });

  it('asks for something to search by, and says when nobody is found', async () => {
    const { system } = start({ [SEARCH]: () => ({ items: [], nextCursor: null }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Find patient' }));
    expect(screen.getByLabelText(/Patient name/)).toHaveFocus();
    expect(system.sentTo(SEARCH)).toEqual([]);
    await userEvent.type(screen.getByLabelText(/Patient name/), 'nobody');
    await userEvent.click(screen.getByRole('button', { name: 'Find patient' }));
    expect(await screen.findByText(/^No patients found\./)).toBeVisible();
    expect(system.sentTo(SEARCH)).toEqual([{ query: 'nobody' }]);
  });

  it('is offered from the schedule only to people who may book', async () => {
    start({}, viewer, '/schedule?date=2026-10-19');
    await screen.findByRole('region', { name: 'Dr Hale' });
    expect(screen.queryByRole('link', { name: 'Book an appointment' })).toBeNull();
  });

  it('tells someone who may not book, when they come by the address', async () => {
    start({}, viewer);
    expect(await screen.findByText('Your role cannot book appointments.')).toBeVisible();
    expect(screen.queryByLabelText('Patient name')).toBeNull();
  });

  it('starts with the patient when it is opened from their page, with only the ID in the address', async () => {
    const record = {
      id: 'p-1',
      status: 'active',
      version: 3,
      clinics: [{ id: HARBOUR.id, name: 'Harbour Street' }],
      identity: {
        recordNumber: 'WL-000123',
        givenName: 'Ana',
        familyName: 'Synthetic',
        preferredName: null,
        dateOfBirth: '1984-03-09',
      },
      demographics: { sex: 'female', language: 'es' },
      withheld: ['contact', 'insurance', 'allergies'],
    };
    const { router, booked } = start(
      {
        'GET /api/v1/patients/p-1': () => record,
        [WEEK]: () => offered(NINE),
        [BOOK]: (_who, body) => ({ id: 'ap-5', ...body }),
      },
      desk,
      '/patients/p-1',
    );
    await userEvent.click(await screen.findByRole('link', { name: 'Book an appointment' }));
    expect(
      await screen.findByText(/^Still to choose: an appointment type, a time\./),
    ).toBeVisible();
    expect(screen.getByText('Ana Synthetic')).toBeVisible();
    expect(router.state.location.pathname + router.state.location.search).toBe(
      '/schedule/book?patient=p-1',
    );
    await chooseType();
    await userEvent.click(await screen.findByRole('button', { name: '09:00, Dr Hale' }));
    await confirm();
    expect(await screen.findByText('The appointment is booked.')).toBeVisible();
    expect((booked()[0]?.body as { patientId: string }).patientId).toBe('p-1');
  });

  it('lets somebody choose another patient than the one they came with', async () => {
    start(
      { 'GET /api/v1/patients/p-1': () => refuse(404, 'patient-not-found') },
      desk,
      '/schedule/book?patient=p-1',
    );
    expect(await screen.findByRole('alert')).toBeVisible();
    await choosePatient();
    expect(screen.getByText('Ana Synthetic')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Choose another patient' }));
    expect(screen.getByLabelText('Patient name')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is linked from the schedule for people who may book', async () => {
    start({}, desk, '/schedule?date=2026-10-19');
    await userEvent.click(await screen.findByRole('link', { name: 'Book an appointment' }));
    expect(await screen.findByRole('heading', { name: 'Book an appointment' })).toBeVisible();
  });
});
