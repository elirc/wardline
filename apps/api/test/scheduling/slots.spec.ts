import { addDays, localDateAt, toInstant, weekdayOf } from '@wardline/time';
import { startApp, type TenantContext, type TestApp } from '../app';
import { asStaff, block, clinicGroup, type World } from './world';

const CHICAGO = 'America/Chicago';

/** The first Monday that is at least a week away at the clinic, so every slot is still to come. */
function aMonday(): string {
  let date = addDays(localDateAt(new Date(), CHICAGO), 7);
  while (weekdayOf(date) !== 1) date = addDays(date, 1);
  return date;
}

describe('slot search', () => {
  let t: TestApp;
  let w: World;
  let monday: string;
  let typeId: string;
  let caller: TenantContext | null = null;
  const as = (ctx: TenantContext) => {
    caller = ctx;
    return t.http();
  };
  const at = (time: string) => toInstant(monday, time, CHICAGO)!.toISOString();
  const hours = (weekday: number, ...blocks: object[]) => ({
    clinicId: w.north.id,
    weekday,
    blocks: blocks.map((b) => ({ ...b, validFrom: '2020-01-06' })),
  });
  const setHours = async (providerId: string, body: object, ctx = w.as.clinic_admin) => {
    const { version } = await t.prisma.provider.findUniqueOrThrow({ where: { id: providerId } });
    return as(ctx)
      .put(`/api/v1/providers/${providerId}/availability`)
      .send({ ...body, version })
      .expect(200);
  };
  const slots = (query: Record<string, string> = {}) =>
    `/api/v1/slots?${new URLSearchParams({ clinicId: w.north.id, typeId, from: monday, to: monday, ...query })}`;
  const timesOf = (body: { items: { localTime: string }[] }) => body.items.map((s) => s.localTime);

  beforeAll(async () => {
    t = await startApp({ authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    w = await clinicGroup(t.make);
    monday = aMonday();
    typeId = (await t.make.appointmentType(w.group, { minutes: 20, patientBookable: true })).id;
  });

  it('lists a provider’s open slots, with the clinic’s zone and its local times', async () => {
    await setHours(w.provider.id, hours(1, block('09:00', '10:00')));
    await setHours(w.provider.id, hours(2, block('13:00', '14:00')));

    const response = await as(w.as.front_desk).get(slots()).expect(200);
    const slot = (localTime: string, ends: string) => ({
      providerId: w.provider.id,
      startsAt: at(localTime),
      endsAt: at(ends),
      localDate: monday,
      localTime,
      placesLeft: 1,
    });
    expect(response.body).toEqual({
      timeZone: CHICAGO,
      items: [slot('09:00', '09:20'), slot('09:20', '09:40'), slot('09:40', '10:00')],
    });

    const twoDays = await as(w.as.patient)
      .get(slots({ to: addDays(monday, 1) }))
      .expect(200);
    expect(timesOf(twoDays.body)).toEqual(['09:00', '09:20', '09:40', '13:00', '13:20', '13:40']);
  });

  it('searches every provider at the clinic, or the one that is chosen', async () => {
    const nurse = await t.make.staff(w.group, [{ clinic: w.north, role: 'nurse' }]);
    const second = await t.make.provider(nurse.staffMember);
    await setHours(w.provider.id, hours(1, block('09:00', '09:40')));
    await setHours(second.id, hours(1, block('09:20', '10:00', { capacity: 4 })));

    const all = await as(w.as.nurse).get(slots()).expect(200);
    const summary = (
      all.body.items as { providerId: string; localTime: string; placesLeft: number }[]
    ).map(
      (s) => `${s.localTime} ${s.providerId === second.id ? 'second' : 'first'} ${s.placesLeft}`,
    );
    expect(summary).toEqual(['09:00 first 1', '09:20 first 1', '09:20 second 4', '09:40 second 4']);

    const one = await as(w.as.nurse)
      .get(slots({ providerId: second.id }))
      .expect(200);
    expect(timesOf(one.body)).toEqual(['09:20', '09:40']);

    const unknown = '0197a5b0-0000-7000-8000-00000000000a';
    const none = await as(w.as.nurse).get(slots({ providerId: unknown }));
    expect(none.status).toBe(404);
    expect(none.body.code).toBe('provider-not-found');
  });

  it('follows the length of the appointment type', async () => {
    await setHours(w.provider.id, hours(1, block('09:00', '10:00')));
    const long = await t.make.appointmentType(w.group, { minutes: 45 });
    const response = await as(w.as.front_desk)
      .get(slots({ typeId: long.id }))
      .expect(200);
    expect(response.body.items).toMatchObject([{ startsAt: at('09:00'), endsAt: at('09:45') }]);
  });

  it('leaves out the time a provider is away, until the exception is taken back', async () => {
    await setHours(w.provider.id, hours(1, block('09:00', '10:00')));
    const exceptions = `/api/v1/providers/${w.provider.id}/exceptions`;
    const away = {
      clinicId: w.north.id,
      startsAt: at('09:30'),
      endsAt: at('09:40'),
      reason: 'Call',
    };
    const made = await as(w.as.clinic_admin).post(exceptions).send(away).expect(201);

    const during = await as(w.as.front_desk).get(slots()).expect(200);
    expect(timesOf(during.body)).toEqual(['09:00', '09:40']);

    await as(w.as.clinic_admin).delete(`${exceptions}/${made.body.id}`).expect(204);
    const after = await as(w.as.front_desk).get(slots()).expect(200);
    expect(timesOf(after.body)).toEqual(['09:00', '09:20', '09:40']);
  });

  it('leaves out an exception at another clinic, unless it is for all clinics', async () => {
    await t.prisma.staffAssignment.create({
      data: {
        clinicGroupId: w.group.id,
        staffMemberId: w.staff.physician.staffMember.id,
        clinicId: w.south.id,
        role: 'physician',
        startsOn: new Date('2020-01-01'),
      },
    });
    await setHours(w.provider.id, hours(1, block('09:00', '10:00')));
    const exceptions = `/api/v1/providers/${w.provider.id}/exceptions`;
    const morning = { startsAt: at('09:00'), endsAt: at('09:20'), reason: 'Meeting' };
    const physician = asStaff(
      w.staff.physician,
      { clinic: w.north, role: 'physician' },
      { clinic: w.south, role: 'physician' },
    );
    await as(physician)
      .post(exceptions)
      .send({ ...morning, clinicId: w.south.id })
      .expect(201);
    const atSouthOnly = await as(w.as.front_desk).get(slots()).expect(200);
    expect(timesOf(atSouthOnly.body)).toEqual(['09:00', '09:20', '09:40']);

    const everywhere = { ...morning, clinicId: w.south.id, allClinics: true };
    await as(physician).post(exceptions).send(everywhere).expect(201);
    const away = await as(w.as.front_desk).get(slots()).expect(200);
    expect(timesOf(away.body)).toEqual(['09:20', '09:40']);
  });

  it('offers slots up to midnight in a block that ends at 24:00', async () => {
    await setHours(w.provider.id, hours(1, block('23:00', '24:00')));
    const response = await as(w.as.front_desk).get(slots()).expect(200);
    expect(timesOf(response.body)).toEqual(['23:00', '23:20', '23:40']);
    expect(response.body.items.at(-1).endsAt).toBe(
      toInstant(addDays(monday, 1), '00:00', CHICAGO)!.toISOString(),
    );
  });

  it('offers nothing with someone who has left the clinic', async () => {
    await setHours(w.provider.id, hours(1, block('09:00', '10:00')));
    await t.prisma.staffAssignment.updateMany({
      where: { staffMemberId: w.staff.physician.staffMember.id },
      data: { endsOn: new Date('2020-01-31') },
    });
    const response = await as(w.as.front_desk).get(slots()).expect(200);
    expect(response.body.items).toEqual([]);
  });

  describe('when a provider’s role changes', () => {
    const everyDay = async (providerId: string) => {
      for (const weekday of [1, 2, 3, 4, 5]) {
        await setHours(providerId, hours(weekday, block('09:00', '09:20')));
      }
    };
    const role = (data: object) =>
      t.prisma.staffAssignment.updateMany({
        where: { staffMemberId: w.staff.physician.staffMember.id },
        data,
      });
    const datesOf = async () => {
      const response = await as(w.as.front_desk)
        .get(slots({ to: addDays(monday, 4) }))
        .expect(200);
      return (response.body.items as { localDate: string }[]).map((slot) => slot.localDate);
    };

    it('offers nothing with someone who became an admin and is no longer a nurse', async () => {
      const nurse = await t.make.staff(w.group, [{ clinic: w.north, role: 'nurse' }]);
      const promoted = await t.make.provider(nurse.staffMember);
      await setHours(promoted.id, hours(1, block('09:00', '10:00')));
      const search = () =>
        as(w.as.front_desk)
          .get(slots({ providerId: promoted.id }))
          .expect(200);
      expect(timesOf((await search()).body)).toEqual(['09:00', '09:20', '09:40']);

      // A promotion: the nurse role ends, and a row for the new role begins.
      await t.prisma.staffAssignment.updateMany({
        where: { staffMemberId: nurse.staffMember.id },
        data: { endsOn: new Date('2026-01-31') },
      });
      await t.prisma.staffAssignment.create({
        data: {
          clinicGroupId: w.group.id,
          staffMemberId: nurse.staffMember.id,
          clinicId: w.north.id,
          role: 'clinic_admin',
          startsOn: new Date('2026-02-01'),
        },
      });
      expect((await search()).body.items).toEqual([]);
      const list = await as(w.as.front_desk)
        .get(`/api/v1/providers?clinicId=${w.north.id}`)
        .expect(200);
      expect(list.body.items.map((p: { id: string }) => p.id)).toEqual([w.provider.id]);
    });

    it('offers slots up to the last day of a role that ends inside the range', async () => {
      await everyDay(w.provider.id);
      await role({ endsOn: new Date(addDays(monday, 1)) });
      expect(await datesOf()).toEqual([monday, addDays(monday, 1)]);
    });

    it('offers slots from the first day of a role that begins inside the range', async () => {
      await role({ startsOn: new Date(addDays(monday, 3)) });
      // Hours can be entered before the first day.
      await everyDay(w.provider.id);
      expect(await datesOf()).toEqual([addDays(monday, 3), addDays(monday, 4)]);
    });

    it('offers nothing where the provider only helps at the desk', async () => {
      // A nurse at the south clinic, made a provider there, who helps at the desk here.
      const both = await t.make.staff(w.group, [
        { clinic: w.south, role: 'nurse' },
        { clinic: w.north, role: 'front_desk' },
      ]);
      const provider = await t.make.provider(both.staffMember);
      const { version } = await t.prisma.provider.findUniqueOrThrow({ where: { id: provider.id } });
      const refused = await as(w.as.clinic_admin)
        .put(`/api/v1/providers/${provider.id}/availability`)
        .send({ ...hours(1, block('09:00', '10:00')), version });
      expect(refused.status).toBe(422);
      expect(refused.body.code).toBe('provider-not-at-clinic');

      // Hours that are in the table all the same, from a time when the role was different.
      await t.prisma.providerAvailability.create({
        data: {
          clinicGroupId: w.group.id,
          providerId: provider.id,
          clinicId: w.north.id,
          weekday: 1,
          startsLocal: new Date('1970-01-01T09:00:00Z'),
          endsLocal: new Date('1970-01-01T10:00:00Z'),
          capacity: 1,
          validFrom: new Date('2020-01-06'),
        },
      });
      const response = await as(w.as.front_desk).get(slots({ providerId: provider.id }));
      expect(response.status).toBe(200);
      expect(response.body.items).toEqual([]);
    });
  });

  it('keeps each clinic’s hours to that clinic', async () => {
    await t.prisma.staffAssignment.create({
      data: {
        clinicGroupId: w.group.id,
        staffMemberId: w.staff.physician.staffMember.id,
        clinicId: w.south.id,
        role: 'physician',
        startsOn: new Date('2020-01-01'),
      },
    });
    const admin = asStaff(
      w.staff.clinic_admin,
      { clinic: w.north, role: 'clinic_admin' },
      { clinic: w.south, role: 'clinic_admin' },
    );
    await setHours(w.provider.id, hours(1, block('09:00', '09:40')), admin);
    const southHours = { ...hours(1, block('15:00', '15:20')), clinicId: w.south.id };
    await setHours(w.provider.id, southHours, admin);

    const north = await as(admin).get(slots()).expect(200);
    expect(timesOf(north.body)).toEqual(['09:00', '09:20']);
    const south = await as(admin)
      .get(slots({ clinicId: w.south.id }))
      .expect(200);
    expect(south.body.timeZone).toBe('America/Denver');
    expect(timesOf(south.body)).toEqual(['15:00']);
    // Someone who works only at the north clinic cannot search the south one.
    await as(w.as.front_desk)
      .get(slots({ clinicId: w.south.id }))
      .expect(403);
  });

  it('shows patients only the types they can book themselves', async () => {
    await setHours(w.provider.id, hours(1, block('09:00', '10:00')));
    const staffOnly = await t.make.appointmentType(w.group, { minutes: 20 });
    const refused = await as(w.as.patient).get(slots({ typeId: staffOnly.id }));
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('not-bookable-online');
    await as(w.as.front_desk)
      .get(slots({ typeId: staffOnly.id }))
      .expect(200);

    await as(w.as.clinic_admin).delete(`/api/v1/appointment-types/${staffOnly.id}`).expect(204);
    const deleted = await as(w.as.front_desk).get(slots({ typeId: staffOnly.id }));
    expect(deleted.status).toBe(404);
    expect(deleted.body.code).toBe('appointment-type-not-found');
  });

  it('covers at most 14 days, and not a range that ends before it starts', async () => {
    const tooLong = await as(w.as.front_desk).get(slots({ to: addDays(monday, 14) }));
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.fields).toEqual([{ path: 'to', message: expect.any(String) }]);
    await as(w.as.front_desk)
      .get(slots({ to: addDays(monday, 13) }))
      .expect(200);
    await as(w.as.front_desk)
      .get(slots({ to: addDays(monday, -1) }))
      .expect(400);
    await as(w.as.front_desk).get('/api/v1/slots').expect(400);
  });

  it('shows another clinic group nothing, whatever IDs it sends', async () => {
    await setHours(w.provider.id, hours(1, block('09:00', '10:00')));
    const theirs = await clinicGroup(t.make);
    const theirType = await t.make.appointmentType(theirs.group, { patientBookable: true });
    const notFound = async (ctx: TenantContext, query: Record<string, string>, what: string) => {
      const response = await as(ctx).get(slots(query));
      expect(response.status).toBe(404);
      expect(response.body.code).toBe(`${what}-not-found`);
    };
    // A patient may search any clinic in their own group, and this clinic is not in it.
    await notFound(theirs.as.patient, {}, 'clinic');
    const own = { clinicId: theirs.north.id };
    await notFound(theirs.as.patient, own, 'appointment-type');
    await notFound(
      theirs.as.patient,
      { ...own, typeId: theirType.id, providerId: w.provider.id },
      'provider',
    );
    await as(theirs.as.front_desk).get(slots()).expect(403);

    const mine = await as(theirs.as.patient)
      .get(slots({ ...own, typeId: theirType.id }))
      .expect(200);
    expect(mine.body.items).toEqual([]);
  });
});
