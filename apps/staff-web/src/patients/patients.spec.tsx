import type { Me, PatientRecord, PatientRecordChange, PatientSummary } from '@wardline/contracts';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  clinicSystem,
  dana,
  HARBOUR_ID,
  MILL_ID,
  refuse,
  sam,
  type Person,
  type Route,
} from '../testing/clinic-system';
import { open } from '../testing/open';

const ANA: PatientRecord = {
  id: 'p-1',
  status: 'active',
  version: 3,
  clinics: [{ id: HARBOUR_ID, name: 'Harbour Street' }],
  identity: {
    recordNumber: 'WL-000123',
    givenName: 'Ana',
    familyName: 'Synthetic',
    preferredName: null,
    dateOfBirth: '1984-03-09',
  },
  demographics: { sex: 'female', language: 'es' },
  withheld: ['allergies'],
};
const summary = (id: string, name: string): PatientSummary => ({
  id,
  name,
  recordNumber: `WL-${id}`,
  dateOfBirth: '1984-03-09',
  clinicNames: ['Harbour Street'],
});

// Billing may open a record, and sees neither demographics nor allergies.
const billing: Person = {
  ...sam,
  me: { ...sam.me, permissions: ['patient:search', 'patient:read', 'patient.history:read'] },
};

/** One patient as the API keeps her: edits need the current version, and add one to it. */
function register(start: PatientRecord = ANA) {
  let record = start;
  let readable = true;
  const change =
    (group: 'identity' | 'demographics'): Route =>
    (_who, { version, ...fields }) => {
      if (version !== record.version) return refuse(409, 'outdated-version');
      record = { ...record, version: version + 1, [group]: { ...record[group], ...fields } };
      // Like the API, only the group that was changed.
      return { ...record, demographics: undefined, identity: undefined, [group]: record[group] };
    };
  return {
    /** Somebody at another desk saves a change. */
    changeElsewhere(
      identity: Partial<NonNullable<PatientRecord['identity']>>,
      demographics: Partial<NonNullable<PatientRecord['demographics']>> = {},
    ) {
      record = {
        ...record,
        version: record.version + 1,
        identity: { ...record.identity!, ...identity },
        demographics: { ...record.demographics!, ...demographics },
      };
    },
    /** Whether the record can be read. Saving is not affected. */
    setReadable(value: boolean) {
      readable = value;
    },
    routes: {
      'GET /api/v1/patients/p-1': (who: Me) =>
        !readable
          ? refuse(403, 'forbidden')
          : who.permissions.includes('patient.demographics:read')
            ? record
            : { ...record, demographics: undefined, withheld: ['demographics', 'allergies'] },
      'PATCH /api/v1/patients/p-1/identity': change('identity'),
      'PATCH /api/v1/patients/p-1/demographics': change('demographics'),
    } satisfies Record<string, Route>,
  };
}

function start(path: string, routes: Record<string, Route>, who: Person = dana) {
  const system = clinicSystem([dana, billing], routes);
  system.signedIn(who);
  return { system, ...open(path) };
}

beforeEach(() => localStorage.clear());

describe('finding a patient', () => {
  const SEARCH = 'POST /api/v1/patients/search';

  it('searches by what was filled in, and links each result to the record', async () => {
    const { system } = start('/', {
      [SEARCH]: () => ({ items: [summary('p-1', 'Ana Synthetic')], nextCursor: null }),
      ...register().routes,
    });
    await userEvent.click(await screen.findByRole('link', { name: 'Patients' }));
    await userEvent.type(await screen.findByLabelText('Name'), ' synthetic ');
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));

    const row = await screen.findByRole('row', { name: /Ana Synthetic/ });
    expect(row).toHaveTextContent('9 March 1984');
    expect(row).toHaveTextContent('WL-p-1');
    expect(screen.getByRole('status')).toHaveTextContent('1 patient shown.');
    expect(system.sentTo(SEARCH)).toEqual([{ query: 'synthetic' }]);

    await userEvent.click(within(row).getByRole('link', { name: 'Ana Synthetic' }));
    expect(await screen.findByRole('heading', { name: 'Ana Synthetic', level: 1 })).toBeVisible();
  });

  it('asks for something to search by, and sends nothing until then', async () => {
    const { system } = start('/patients', { [SEARCH]: () => ({ items: [], nextCursor: null }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Search' }));
    const name = screen.getByLabelText('Name');
    expect(name).toHaveFocus();
    expect(name).toHaveAccessibleDescription('Enter a name, a date of birth or a record number');
    await userEvent.type(name, 'a{Enter}');
    expect(name).toHaveAccessibleDescription('Enter at least 2 letters of the name');
    expect(system.sentTo(SEARCH)).toEqual([]);
  });

  it('says so when nobody is found', async () => {
    start('/patients', { [SEARCH]: () => ({ items: [], nextCursor: null }) });
    await userEvent.type(await screen.findByLabelText('Record number'), 'WL-9{Enter}');
    expect(await screen.findByRole('heading', { name: 'No patients found' })).toBeVisible();
  });

  it('loads more on request, and keeps the search for the way back', async () => {
    const pages: Route = (_who, { cursor }) =>
      cursor
        ? { items: [summary('p-3', 'Cleo Synthetic')], nextCursor: null }
        : { items: [summary('p-1', 'Ana Synthetic')], nextCursor: 'next-1' };
    const { system, router } = start('/patients', { [SEARCH]: pages, ...register().routes });
    await userEvent.type(await screen.findByLabelText('Date of birth'), '1984-03-09{Enter}');
    expect(await screen.findByRole('status')).toHaveTextContent(
      '1 patient shown, and there are more.',
    );

    await userEvent.click(screen.getByRole('button', { name: 'Show more patients' }));
    expect(await screen.findByRole('link', { name: 'Cleo Synthetic' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('2 patients shown.');
    expect(system.sentTo(SEARCH)[1]).toEqual({ dateOfBirth: '1984-03-09', cursor: 'next-1' });

    await userEvent.click(screen.getByRole('link', { name: 'Ana Synthetic' }));
    await screen.findByRole('heading', { name: 'Ana Synthetic', level: 1 });
    await router.navigate(-1);
    expect(await screen.findByRole('link', { name: 'Cleo Synthetic' })).toBeVisible();
    expect(screen.getByLabelText('Date of birth')).toHaveValue('1984-03-09');
  });

  it('offers registration only to people who may register', async () => {
    start('/patients', {}, billing);
    await screen.findByRole('heading', { name: 'Patients' });
    expect(screen.queryByRole('link', { name: 'Register a patient' })).toBeNull();
  });
});

describe('registering a patient', () => {
  const REGISTER = 'POST /api/v1/patients';
  const BEN = { ...ANA, id: 'p-2', identity: { ...ANA.identity!, givenName: 'Ben' } };

  async function fillIn() {
    await userEvent.type(await screen.findByLabelText('Given name'), 'Ben');
    await userEvent.type(screen.getByLabelText('Family name'), 'Synthetic');
    await userEvent.type(screen.getByLabelText('Date of birth'), '1984-03-09');
    await userEvent.selectOptions(screen.getByLabelText('Sex'), 'Male');
    await userEvent.selectOptions(screen.getByLabelText('Preferred language'), 'English');
  }

  it('registers at the chosen clinic and opens the new record', async () => {
    const { system } = start('/patients', { [REGISTER]: () => BEN });
    await userEvent.click(await screen.findByRole('link', { name: 'Register a patient' }));
    await fillIn();
    await userEvent.selectOptions(screen.getByLabelText('Clinic to register at'), 'Mill Road');
    await userEvent.click(screen.getByRole('button', { name: 'Register' }));

    expect(await screen.findByRole('heading', { name: 'Ben Synthetic', level: 1 })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('The patient is registered.');
    expect(system.sentTo(REGISTER)).toEqual([
      {
        clinicId: MILL_ID,
        givenName: 'Ben',
        familyName: 'Synthetic',
        dateOfBirth: '1984-03-09',
        sex: 'male',
        language: 'en',
      },
    ]);
  });

  it('names every field that is missing and goes to the first', async () => {
    const { system } = start('/patients/new', { [REGISTER]: () => BEN });
    await userEvent.type(await screen.findByLabelText('Family name'), 'Synthetic');
    await userEvent.click(screen.getByRole('button', { name: 'Register' }));
    const given = screen.getByLabelText('Given name');
    expect(given).toHaveFocus();
    expect(given).toHaveAccessibleDescription('Enter a given name of up to 100 characters');
    expect(screen.getByLabelText('Family name')).toBeValid();
    expect(screen.getByLabelText('Date of birth')).toBeInvalid();
    expect(screen.getByLabelText('Sex')).toHaveAccessibleDescription(/Choose one$/);
    expect(system.sentTo(REGISTER)).toEqual([]);
  });

  it('stops at a possible duplicate, shows who it may be, and registers only when told to', async () => {
    const answers: Route = (_who, body) =>
      body.confirmNew ? BEN : refuse(409, 'possible-duplicate', { patientIds: ['p-7'] });
    const found = [summary('p-7', 'Ben Synthetic'), summary('p-8', 'Benedict Synthetic')];
    const { system } = start('/patients/new', {
      [REGISTER]: answers,
      'POST /api/v1/patients/search': () => ({ items: found, nextCursor: null }),
    });
    await fillIn();
    await userEvent.click(screen.getByRole('button', { name: 'Register' }));

    const heading = await screen.findByRole('heading', {
      name: 'This patient may already be registered',
    });
    expect(heading).toHaveFocus();
    expect(screen.getByText(/Nothing has been saved yet/)).toBeVisible();
    const known = await screen.findByRole('list', { name: 'Already registered' });
    expect(within(known).getAllByRole('listitem')).toHaveLength(1);
    expect(within(known).getByRole('link')).toHaveAttribute('href', '/patients/p-7');

    // Going back keeps what was typed.
    await userEvent.click(screen.getByRole('button', { name: 'Go back to the form' }));
    expect(screen.getByLabelText('Given name')).toHaveValue('Ben');
    await userEvent.click(screen.getByRole('button', { name: 'Register' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Register as a new patient' }));
    expect(await screen.findByRole('heading', { name: 'Ben Synthetic', level: 1 })).toBeVisible();
    expect(
      system.sentTo(REGISTER).map((body) => (body as { confirmNew?: boolean }).confirmNew),
    ).toEqual([undefined, undefined, true]);
  });

  it('shows what the API refused next to the field', async () => {
    const fields = [{ path: 'dateOfBirth', message: 'Use a date between 1900 and today' }];
    start('/patients/new', { [REGISTER]: () => refuse(400, 'invalid-request', { fields }) });
    await fillIn();
    await userEvent.click(screen.getByRole('button', { name: 'Register' }));
    const born = screen.getByLabelText('Date of birth');
    await waitFor(() => expect(born).toBeInvalid());
    expect(born).toHaveFocus();
    expect(born).toHaveAccessibleDescription('Enter a date of birth between 1900 and today');
  });
});

describe('the patient page', () => {
  it('shows each part, and says "not recorded" for a field that is empty', async () => {
    start('/patients/p-1', register().routes);
    expect(await screen.findByRole('heading', { name: 'Ana Synthetic', level: 1 })).toBeVisible();
    const identity = screen.getByRole('region', { name: 'Name and date of birth' });
    expect(identity).toHaveTextContent('Preferred nameNot recorded');
    expect(identity).toHaveTextContent('Date of birth9 March 1984');
    expect(screen.getByRole('region', { name: 'Sex and language' })).toHaveTextContent('Spanish');
    expect(screen.getByText('Registered at Harbour Street.')).toBeVisible();
  });

  it('says that a part is not for this person, in other words than for an empty one', async () => {
    start('/patients/p-1', register().routes, billing);
    await screen.findByRole('heading', { name: 'Ana Synthetic', level: 1 });
    for (const part of ['Sex and language', 'Allergies']) {
      const region = screen.getByRole('region', { name: part });
      expect(region).toHaveTextContent('Your role does not include this part of the record.');
      expect(region).toHaveTextContent('This does not mean that it is empty.');
      expect(region).not.toHaveTextContent('Not recorded');
    }
    // Parts that are neither shown nor withheld have no screen yet.
    expect(screen.queryByRole('region', { name: 'Insurance' })).toBeNull();
    expect(screen.queryByRole('link', { name: /^Change/ })).toBeNull();
  });

  it('keeps the name out of the tab title, which the browser remembers', async () => {
    start('/patients/p-1', register().routes);
    await screen.findByRole('heading', { name: 'Ana Synthetic', level: 1 });
    expect(document.title).toBe('Patient · Wardline');
  });

  it('says so when there is no such patient for this person', async () => {
    start('/patients/p-404', {});
    expect(await screen.findByText(/There is no patient at this address/)).toBeVisible();
  });
});

describe('changing a patient', () => {
  const IDENTITY = 'PATCH /api/v1/patients/p-1/identity';

  it('sends only what changed, with the version, and shows the saved record', async () => {
    const { routes } = register();
    const { system } = start('/patients/p-1', routes);
    await userEvent.click(
      await screen.findByRole('link', { name: 'Change name and date of birth' }),
    );
    const family = await screen.findByLabelText('Family name');
    expect(family).toHaveValue('Synthetic');
    await userEvent.clear(family);
    await userEvent.type(family, 'Sample');
    await userEvent.type(screen.getByLabelText('Preferred name'), 'Annie');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('heading', { name: 'Ana Sample', level: 1 })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('The changes are saved.');
    expect(system.sentTo(IDENTITY)).toEqual([
      { version: 3, familyName: 'Sample', preferredName: 'Annie' },
    ]);
  });

  it('takes a preferred name away, and saves sex and language through their own route', async () => {
    const { routes } = register({ ...ANA, identity: { ...ANA.identity!, preferredName: 'Annie' } });
    const { system } = start('/patients/p-1/edit/identity', routes);
    await userEvent.clear(await screen.findByLabelText('Preferred name'));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('heading', { name: 'Ana Synthetic', level: 1 });
    expect(system.sentTo(IDENTITY)).toEqual([{ version: 3, preferredName: null }]);

    await userEvent.click(screen.getByRole('link', { name: 'Change sex and language' }));
    await userEvent.selectOptions(await screen.findByLabelText('Preferred language'), 'French');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('region', { name: 'Sex and language' })).toHaveTextContent(
      'French',
    );
    expect(system.sentTo('PATCH /api/v1/patients/p-1/demographics')).toEqual([
      { version: 4, language: 'fr' },
    ]);
  });

  it('does not send a save when nothing was changed', async () => {
    const { system } = start('/patients/p-1/edit/identity', register().routes);
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect(screen.getByRole('status')).toHaveTextContent('Nothing has been changed');
    expect(system.sentTo(IDENTITY)).toEqual([]);
  });

  it('does not overwrite somebody else’s change without showing it first', async () => {
    const patient = register();
    const { system } = start('/patients/p-1/edit/identity', patient.routes);
    const given = await screen.findByLabelText('Given name');
    await userEvent.clear(given);
    await userEvent.type(given, 'Anna');

    patient.changeElsewhere({ familyName: 'Sample' });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const others = await screen.findByRole('list', { name: 'Changed by somebody else' });
    expect(others).toHaveTextContent('Family name is now “Sample”');
    expect(screen.getByText(/Your changes are not saved yet/)).toBeVisible();
    // What the person typed is still there, and nothing was saved over the other change.
    expect(given).toHaveValue('Anna');
    expect(screen.getByLabelText('Family name')).toHaveValue('Sample');
    expect(system.sentTo(IDENTITY)).toEqual([{ version: 3, givenName: 'Anna' }]);

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { name: 'Anna Sample', level: 1 })).toBeVisible();
    expect(system.sentTo(IDENTITY)[1]).toEqual({ version: 4, givenName: 'Anna' });
  });

  it('keeps the form and says which field is wrong', async () => {
    const { system } = start('/patients/p-1/edit/identity', register().routes);
    await userEvent.clear(await screen.findByLabelText('Given name'));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Given name')).toHaveFocus();
    expect(screen.getByLabelText('Given name')).toBeInvalid();
    expect(system.sentTo(IDENTITY)).toEqual([]);
  });

  it('tells someone who may not change a part, instead of showing a form', async () => {
    start('/patients/p-1/edit/identity', register().routes, billing);
    expect(
      await screen.findByText('Your role cannot change this part of the record.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

describe('the history of a patient', () => {
  const change = (id: string, more: Partial<PatientRecordChange>): PatientRecordChange => ({
    id,
    fieldGroup: 'identity',
    entityType: 'patient',
    entityId: 'p-1',
    changedAt: '2026-10-06T14:30:00.000Z',
    changedBy: dana.me.accountId,
    // The API sends it with every entry now. The screen starts to read it in WL-15.
    author: { kind: 'unknown' },
    before: null,
    after: null,
    ...more,
  });
  const HISTORY = 'GET /api/v1/patients/p-1/history';

  it('lists what changed, when at the clinic, and by whom as far as that is known', async () => {
    const items = [
      change('h-3', { before: { familyName: 'Synthetic' }, after: { familyName: 'Sample' } }),
      change('h-2', {
        fieldGroup: 'demographics',
        changedBy: 'a-far-away',
        before: { sex: 'unknown', language: 'en' },
        after: { sex: 'female', language: 'es' },
      }),
      change('h-1', { changedBy: null, after: { dateOfBirth: '1984-03-09' } }),
      change('h-0', {
        fieldGroup: 'contact',
        entityType: 'patient-contact',
        entityId: 'c-1',
        contactKind: 'emergency',
        after: { phone: '555-0142' },
      }),
    ];
    start('/patients/p-1', {
      ...register().routes,
      [HISTORY]: () => ({ items, nextCursor: null, withheld: ['allergies'] }),
    });
    await userEvent.click(await screen.findByRole('link', { name: 'History of changes' }));

    const [, first, second, third, fourth] = await screen.findAllByRole('row');
    expect(fourth).toHaveTextContent('Contact details: emergency contact');
    // Harbour Street is in Halifax, three hours behind UTC in October.
    expect(first).toHaveTextContent('Oct 6, 2026, 11:30 AM');
    expect(first).toHaveTextContent('You');
    expect(first).toHaveTextContent('Family name: Sample, was Synthetic');
    expect(second).toHaveTextContent('A member of staff');
    expect(second).toHaveTextContent('Sex: Female, was Unknown');
    expect(second).toHaveTextContent('Preferred language: Spanish, was English');
    expect(third).toHaveTextContent('The system');
    expect(third).toHaveTextContent('Date of birth: 9 March 1984');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Changes to these parts are not shown to your role: allergies.',
    );
    expect(document.title).toBe('Patient history · Wardline');
  });

  it('shows when a visit was opened and completed, and what was done', async () => {
    const visit = { fieldGroup: 'visits', entityType: 'visit', entityId: 'v-1' } as const;
    const items = [
      change('h-2', {
        ...visit,
        before: { status: 'open' },
        after: { status: 'completed', serviceCodes: [{ code: 'VAC.FLU', quantity: 2 }] },
      }),
      change('h-1', { ...visit, after: { status: 'open' } }),
    ];
    start('/patients/p-1/history', {
      [HISTORY]: () => ({ items, nextCursor: null, withheld: [] }),
    });

    const [, completed, opened] = await screen.findAllByRole('row');
    expect(completed).toHaveTextContent('Visits');
    expect(completed).toHaveTextContent('Visit: Completed, was Opened');
    expect(completed).toHaveTextContent('Services: 2 × VAC.FLU, was nothing');
    expect(opened).toHaveTextContent('Visit: Opened');
  });

  it('loads older changes on request', async () => {
    const pages: Record<string, Route> = {
      [HISTORY]: () => ({
        items: [change('h-2', { after: { givenName: 'Ana' } })],
        nextCursor: 'older',
        withheld: [],
      }),
      [`${HISTORY}?cursor=older`]: () => ({
        items: [change('h-1', { after: { givenName: 'Anna' } })],
        nextCursor: null,
        withheld: [],
      }),
    };
    start('/patients/p-1/history', pages);
    await userEvent.click(await screen.findByRole('button', { name: 'Show older changes' }));
    expect(await screen.findByText('Given name: Anna')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Show older changes' })).toBeNull();
  });

  it('is not offered to someone who may not read it', async () => {
    const noHistory: Person = { ...sam, me: { ...sam.me, permissions: ['patient:read'] } };
    const system = clinicSystem([noHistory], register().routes);
    system.signedIn(noHistory);
    open('/patients/p-1');
    await screen.findByRole('heading', { name: 'Ana Synthetic', level: 1 });
    expect(screen.queryByRole('link', { name: 'History of changes' })).toBeNull();
  });
});

describe('when a request is slow or fails', () => {
  const SEARCH = 'POST /api/v1/patients/search';
  const REGISTER = 'POST /api/v1/patients';
  const IDENTITY = 'PATCH /api/v1/patients/p-1/identity';
  const HISTORY = 'GET /api/v1/patients/p-1/history';
  const OFFLINE = 'We could not reach the server';

  /** Opens a screen whose answers wait until the function this returns is called. */
  function startSlowly(path: string, routes: Record<string, Route>) {
    const system = clinicSystem([dana, billing], routes);
    system.signedIn(dana);
    const release = system.hold();
    open(path);
    return { system, release };
  }
  async function retype(label: string, text: string) {
    const field = await screen.findByLabelText(label);
    await userEvent.clear(field);
    await userEvent.type(field, text);
    return field;
  }
  const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }));

  it('says that the record is loading, and then shows it', async () => {
    const { release } = startSlowly('/patients/p-1', register().routes);
    expect(await screen.findByText('Loading…')).toBeVisible();
    expect(screen.queryByText('Ana Synthetic')).toBeNull();
    release();
    expect(await screen.findByRole('heading', { name: 'Ana Synthetic', level: 1 })).toBeVisible();
  });

  it('says that the record could not be opened, and tries again when asked', async () => {
    const patient = register();
    patient.setReadable(false);
    start('/patients/p-1', patient.routes);
    const notice = await screen.findByRole('alert');
    patient.setReadable(true);
    await userEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Ana Synthetic', level: 1 })).toBeVisible();
  });

  it('does not read a record again because the window got the focus back', async () => {
    const { system } = start('/patients/p-1', register().routes);
    await screen.findByRole('heading', { name: 'Ana Synthetic', level: 1 });
    const reads = () => system.requests.filter(({ call }) => call.includes('/patients/')).length;
    expect(reads()).toBe(1);
    // A minute later, when the record on the screen counts as old.
    const later = Date.now() + 60_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(later);
    try {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(reads()).toBe(1);
    } finally {
      clock.mockRestore();
      focusManager.setFocused(undefined);
    }
  });

  it('does not read a record again because the network came back', async () => {
    const { system } = start('/patients/p-1', register().routes);
    await screen.findByRole('heading', { name: 'Ana Synthetic', level: 1 });
    const reads = () => system.requests.filter(({ call }) => call.includes('/patients/')).length;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    try {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(reads()).toBe(1);
    } finally {
      clock.mockRestore();
      onlineManager.setOnline(true);
    }
  });

  it('says that it is searching, and offers another try when the search fails', async () => {
    let works = false;
    const system = clinicSystem([dana, billing], {
      [SEARCH]: () =>
        works
          ? { items: [summary('p-1', 'Ana Synthetic')], nextCursor: null }
          : refuse(403, 'forbidden'),
    });
    system.signedIn(dana);
    open('/patients');
    await userEvent.type(await screen.findByLabelText('Name'), 'synthetic');
    const release = system.hold();
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Searching…')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Search' })).toHaveAttribute('aria-disabled', 'true');
    release();

    const notice = await screen.findByRole('alert');
    expect(screen.queryByText('No patients found')).toBeNull();
    // What was typed is still there.
    expect(screen.getByLabelText('Name')).toHaveValue('synthetic');
    works = true;
    await userEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('row', { name: /Ana Synthetic/ })).toBeVisible();
  });

  it('keeps the registration form when the server cannot be reached', async () => {
    const { system } = start('/patients/new', { [REGISTER]: () => ANA, ...register().routes });
    await userEvent.type(await screen.findByLabelText('Given name'), 'Ana');
    await userEvent.type(screen.getByLabelText('Family name'), 'Synthetic');
    await userEvent.type(screen.getByLabelText('Date of birth'), '1984-03-09');
    await userEvent.selectOptions(screen.getByLabelText('Sex'), 'Female');
    await userEvent.selectOptions(screen.getByLabelText('Preferred language'), 'Spanish');
    system.setReachable(false);
    await userEvent.click(screen.getByRole('button', { name: 'Register' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(OFFLINE);
    expect(screen.getByLabelText('Given name')).toHaveValue('Ana');
    expect(screen.getByLabelText('Date of birth')).toHaveValue('1984-03-09');

    system.setReachable(true);
    await userEvent.click(screen.getByRole('button', { name: 'Register' }));
    expect(await screen.findByRole('heading', { name: 'Ana Synthetic', level: 1 })).toBeVisible();
  });

  describe('at the possible-duplicate step', () => {
    async function reach(ids: string[], search: Route) {
      const result = start('/patients/new', {
        [REGISTER]: () => refuse(409, 'possible-duplicate', { patientIds: ids }),
        [SEARCH]: search,
      });
      await userEvent.type(await screen.findByLabelText('Given name'), 'Ben');
      await userEvent.type(screen.getByLabelText('Family name'), 'Synthetic');
      await userEvent.type(screen.getByLabelText('Date of birth'), '1984-03-09');
      await userEvent.selectOptions(screen.getByLabelText('Sex'), 'Male');
      await userEvent.selectOptions(screen.getByLabelText('Preferred language'), 'English');
      await userEvent.click(screen.getByRole('button', { name: 'Register' }));
      await screen.findByRole('heading', { name: 'This patient may already be registered' });
      return result;
    }

    it('says how many matches it cannot show beside those it can', async () => {
      await reach(['p-7', 'p-9', 'p-10'], () => ({
        items: [summary('p-7', 'Ben Synthetic')],
        nextCursor: null,
      }));
      const known = await screen.findByRole('list', { name: 'Already registered' });
      expect(within(known).getAllByRole('listitem')).toHaveLength(1);
      expect(
        screen.getByText(/^A further 2 possible matches cannot be shown here\./),
      ).toBeVisible();
    });

    it('says so when it can show none of them', async () => {
      await reach(['p-9'], () => ({ items: [], nextCursor: null }));
      expect(await screen.findByText(/^1 possible match cannot be shown here\./)).toBeVisible();
      expect(screen.queryByRole('list', { name: 'Already registered' })).toBeNull();
    });

    it('offers another try when the matches cannot be looked up', async () => {
      let works = false;
      await reach(['p-7'], () =>
        works
          ? { items: [summary('p-7', 'Ben Synthetic')], nextCursor: null }
          : refuse(403, 'forbidden'),
      );
      const notice = await screen.findByRole('alert');
      // Nothing claims that every match is on the screen.
      expect(screen.queryByText(/cannot be shown here/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Go back to the form' })).toBeVisible();
      works = true;
      await userEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('list', { name: 'Already registered' })).toBeVisible();
    });
  });

  it('shows that a save is under way, and sends it once', async () => {
    const { system } = start('/patients/p-1/edit/identity', register().routes);
    await retype('Given name', 'Anna');
    const release = system.hold();
    await save();
    const button = screen.getByRole('button', { name: 'Save' });
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
    await userEvent.click(button);
    release();
    expect(await screen.findByRole('heading', { name: 'Anna Synthetic', level: 1 })).toBeVisible();
    expect(system.sentTo(IDENTITY)).toHaveLength(1);
  });

  it('keeps what was typed when a save does not reach the server', async () => {
    const { system } = start('/patients/p-1/edit/identity', register().routes);
    const given = await retype('Given name', 'Anna');
    system.setReachable(false);
    await save();
    expect(await screen.findByRole('alert')).toHaveTextContent(OFFLINE);
    expect(given).toHaveValue('Anna');

    system.setReachable(true);
    await save();
    expect(await screen.findByRole('heading', { name: 'Anna Synthetic', level: 1 })).toBeVisible();
  });

  it('says that nothing is saved when the record cannot be read again after an outdated save', async () => {
    const patient = register();
    const { system } = start('/patients/p-1/edit/identity', patient.routes);
    const given = await retype('Given name', 'Anna');
    patient.changeElsewhere({ familyName: 'Sample' });
    patient.setReadable(false);
    await save();
    expect(await screen.findByText(/Your changes are not saved yet/)).toBeVisible();
    expect(screen.getByText(/The record could not be read again/)).toBeVisible();
    expect(screen.queryByRole('list', { name: 'Changed by somebody else' })).toBeNull();
    expect(given).toHaveValue('Anna');
    expect(screen.getByLabelText('Family name')).toHaveValue('Synthetic');

    // The next save asks again with the version the person saw, and reads again.
    patient.setReadable(true);
    await save();
    expect(await screen.findByRole('list', { name: 'Changed by somebody else' })).toHaveTextContent(
      'Family name is now “Sample”',
    );
    expect(screen.queryByText(/The record could not be read again/)).toBeNull();
    await save();
    expect(await screen.findByRole('heading', { name: 'Anna Sample', level: 1 })).toBeVisible();
    expect(system.sentTo(IDENTITY).map((sent) => (sent as { version: number }).version)).toEqual([
      3, 3, 4,
    ]);
  });

  it('says that another part of the record changed, when no field on the form did', async () => {
    const patient = register();
    start('/patients/p-1/edit/identity', patient.routes);
    await retype('Given name', 'Anna');
    patient.changeElsewhere({}, { sex: 'male' });
    await save();
    expect(await screen.findByText(/They changed another part of the record/)).toBeVisible();
    expect(screen.getByText(/Your changes are not saved yet/)).toBeVisible();
    expect(screen.queryByRole('list', { name: 'Changed by somebody else' })).toBeNull();
    await save();
    expect(await screen.findByRole('heading', { name: 'Anna Synthetic', level: 1 })).toBeVisible();
  });

  it('words the other person’s values as the patient page does', async () => {
    const patient = register();
    start('/patients/p-1/edit/identity', patient.routes);
    await retype('Given name', 'Anna');
    patient.changeElsewhere({ dateOfBirth: '1985-02-02', preferredName: 'Annie' });
    await save();
    const others = await screen.findByRole('list', { name: 'Changed by somebody else' });
    expect(others).toHaveTextContent('Date of birth is now 2 February 1985');
    expect(others).toHaveTextContent('Preferred name is now “Annie”');
  });

  it('words sex and language too', async () => {
    const patient = register();
    start('/patients/p-1/edit/demographics', patient.routes);
    await userEvent.selectOptions(await screen.findByLabelText('Sex'), 'Unknown');
    patient.changeElsewhere({}, { language: 'en' });
    await save();
    expect(await screen.findByRole('list', { name: 'Changed by somebody else' })).toHaveTextContent(
      'Preferred language is now English',
    );
  });

  it('leaves a field that both people changed as this person typed it, and names the other value', async () => {
    const patient = register();
    const { system } = start('/patients/p-1/edit/identity', patient.routes);
    const given = await retype('Given name', 'Anna');
    patient.changeElsewhere({ givenName: 'Anne' });
    await save();
    expect(await screen.findByRole('list', { name: 'Changed by somebody else' })).toHaveTextContent(
      'Given name is now “Anne”',
    );
    expect(given).toHaveValue('Anna');
    await save();
    expect(await screen.findByRole('heading', { name: 'Anna Synthetic', level: 1 })).toBeVisible();
    expect(system.sentTo(IDENTITY)[1]).toEqual({ version: 4, givenName: 'Anna' });
  });

  it('says that the history is loading, and offers another try when it fails', async () => {
    let works = false;
    const { release } = startSlowly('/patients/p-1/history', {
      [HISTORY]: () =>
        works ? { items: [], nextCursor: null, withheld: [] } : refuse(403, 'forbidden'),
    });
    expect(await screen.findByText('Loading…')).toBeVisible();
    release();
    const notice = await screen.findByRole('alert');
    expect(screen.queryByText('No changes to show')).toBeNull();
    works = true;
    await userEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'No changes to show' })).toBeVisible();
  });
});

describe('a preferred language that the form does not list', () => {
  const DEMOGRAPHICS = 'PATCH /api/v1/patients/p-1/demographics';
  const tagged = (language: string) =>
    register({ ...ANA, demographics: { sex: 'female', language } });

  it('is shown as it is stored, and is not sent when only something else changes', async () => {
    const { system } = start('/patients/p-1/edit/demographics', tagged('de-AT').routes);
    const language = await screen.findByLabelText('Preferred language');
    expect(language).toHaveValue('de-AT');
    expect(language).toHaveDisplayValue('de-AT');
    await userEvent.selectOptions(screen.getByLabelText('Sex'), 'Unknown');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    const part = await screen.findByRole('region', { name: 'Sex and language' });
    expect(part).toHaveTextContent('Unknown');
    expect(part).toHaveTextContent('de-AT');
    expect(system.sentTo(DEMOGRAPHICS)).toEqual([{ version: 3, sex: 'unknown' }]);
  });

  it('can be chosen again after another language was picked', async () => {
    const { system } = start('/patients/p-1/edit/demographics', tagged('de-AT').routes);
    const language = await screen.findByLabelText('Preferred language');
    await userEvent.selectOptions(language, 'French');
    await userEvent.selectOptions(language, 'de-AT');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('Nothing has been changed, so there is nothing to save.'),
    ).toBeVisible();
    expect(system.sentTo(DEMOGRAPHICS)).toEqual([]);
  });

  it.each([
    ['es-MX', 'Spanish (Mexico)'],
    ['pl', 'Polish'],
    ['vi', 'Vietnamese'],
  ])('names %s as %s, on the form and on the record', async (tag, name) => {
    start('/patients/p-1', tagged(tag).routes);
    expect(await screen.findByRole('region', { name: 'Sex and language' })).toHaveTextContent(name);
    await userEvent.click(screen.getByRole('link', { name: 'Change sex and language' }));
    expect(await screen.findByLabelText('Preferred language')).toHaveDisplayValue(name);
  });
});
