import type {
  Account,
  Appointment,
  AppointmentType,
  Clinic,
  ClinicGroup,
  InsurancePolicy,
  Order,
  Patient,
  Payer,
  PrismaClient,
  Provider,
  StaffMember,
  StaffRole,
  Visit,
  VisitNote,
} from '@wardline/db';

let counter = 0;
const next = () => (counter += 1);

/** Creates rows with sensible defaults. Pass only what the test is about. */
export function factories(prisma: PrismaClient) {
  return {
    async group(data: Partial<Pick<ClinicGroup, 'slug' | 'name'>> = {}) {
      const n = next();
      return prisma.clinicGroup.create({
        data: { slug: `group-${n}`, name: `Group ${n}`, ...data },
      });
    },

    async clinic(
      group: Pick<ClinicGroup, 'id'>,
      data: Partial<Pick<Clinic, 'name' | 'timeZone' | 'status'>> = {},
    ) {
      return prisma.clinic.create({
        data: {
          clinicGroupId: group.id,
          name: `Clinic ${next()}`,
          timeZone: 'America/Chicago',
          ...data,
        },
      });
    },

    /** A staff member with an active account and one or more roles. */
    async staff(
      group: Pick<ClinicGroup, 'id'>,
      roles: { clinic: Pick<Clinic, 'id'>; role: StaffRole }[] = [],
      data: { email?: string; passwordHash?: string; displayName?: string } = {},
    ) {
      const n = next();
      const clinicGroupId = group.id;
      const account = await prisma.account.create({
        data: {
          clinicGroupId,
          kind: 'staff',
          status: 'active',
          email: data.email ?? `staff${n}@example.com`,
          passwordHash: data.passwordHash ?? null,
        },
      });
      const staffMember = await prisma.staffMember.create({
        data: {
          clinicGroupId,
          accountId: account.id,
          givenName: 'Test',
          familyName: `Person ${n}`,
          displayName: data.displayName ?? `Test Person ${n}`,
        },
      });
      await prisma.staffAssignment.createMany({
        data: roles.map(({ clinic, role }) => ({
          clinicGroupId,
          staffMemberId: staffMember.id,
          clinicId: clinic.id,
          role,
          startsOn: new Date('2026-01-01'),
        })),
      });
      return { account, staffMember };
    },

    /** A patient registered at these clinics. */
    async patient(
      group: Pick<ClinicGroup, 'id'>,
      clinics: Pick<Clinic, 'id'>[] = [],
      data: Partial<
        Pick<
          Patient,
          | 'recordNumber'
          | 'givenName'
          | 'familyName'
          | 'preferredName'
          | 'dateOfBirth'
          | 'sex'
          | 'language'
          | 'status'
          | 'restricted'
          | 'accountId'
        >
      > = {},
    ) {
      const n = next();
      const clinicGroupId = group.id;
      const patient = await prisma.patient.create({
        data: {
          clinicGroupId,
          recordNumber: `T${String(n).padStart(8, '0')}`,
          givenName: 'Pat',
          familyName: `Example ${n}`,
          dateOfBirth: new Date('1980-05-17'),
          sex: 'unknown',
          language: 'en',
          ...data,
        },
      });
      await prisma.patientClinic.createMany({
        data: clinics.map((clinic) => ({
          clinicGroupId,
          patientId: patient.id,
          clinicId: clinic.id,
        })),
      });
      return patient;
    },

    async payer(
      group: Pick<ClinicGroup, 'id'>,
      data: Partial<Pick<Payer, 'code' | 'name' | 'deletedAt'>> = {},
    ) {
      const n = next();
      return prisma.payer.create({
        data: { clinicGroupId: group.id, code: `PAYER${n}`, name: `Payer ${n}`, ...data },
      });
    },

    /** A primary policy without an end, unless told otherwise. */
    async policy(
      patient: Pick<Patient, 'id' | 'clinicGroupId'>,
      payer: Pick<Payer, 'id'>,
      data: Partial<
        Pick<
          InsurancePolicy,
          'memberNumber' | 'groupNumber' | 'priority' | 'validFrom' | 'validTo' | 'deletedAt'
        >
      > = {},
    ) {
      return prisma.insurancePolicy.create({
        data: {
          clinicGroupId: patient.clinicGroupId,
          patientId: patient.id,
          payerId: payer.id,
          memberNumber: `M${next()}`,
          priority: 'primary',
          validFrom: new Date('2026-01-01'),
          ...data,
        },
      });
    },

    /** Makes a staff member bookable. */
    async provider(staffMember: Pick<StaffMember, 'id' | 'clinicGroupId'>) {
      return prisma.provider.create({
        data: { clinicGroupId: staffMember.clinicGroupId, staffMemberId: staffMember.id },
      });
    },

    async appointmentType(
      group: Pick<ClinicGroup, 'id'>,
      data: Partial<Pick<AppointmentType, 'name' | 'minutes' | 'patientBookable'>> = {},
    ) {
      return prisma.appointmentType.create({
        data: { clinicGroupId: group.id, name: `Type ${next()}`, minutes: 20, ...data },
      });
    },

    /**
     * One weekly block of hours, written straight to the table: 09:00 to 17:00 for one patient
     * at a time, unless the test says otherwise. Weekday 1 is Monday.
     */
    async availability(
      provider: Pick<Provider, 'id' | 'clinicGroupId'>,
      clinic: Pick<Clinic, 'id'>,
      data: { weekday: number; startsLocal?: string; endsLocal?: string; capacity?: number },
    ) {
      const { weekday, startsLocal = '09:00', endsLocal = '17:00', capacity = 1 } = data;
      return prisma.providerAvailability.create({
        data: {
          clinicGroupId: provider.clinicGroupId,
          providerId: provider.id,
          clinicId: clinic.id,
          weekday,
          // A `time` column travels as that time on 1 January 1970.
          startsLocal: new Date(`1970-01-01T${startsLocal}:00Z`),
          endsLocal: new Date(`1970-01-01T${endsLocal}:00Z`),
          capacity,
          validFrom: new Date('2020-01-01'),
        },
      });
    },

    /**
     * An appointment, written straight to the table. Nothing is checked: not the provider's
     * hours, not the places left. It starts tomorrow unless the test says when.
     */
    async appointment(
      of: {
        patient: Pick<Patient, 'id' | 'clinicGroupId'>;
        clinic: Pick<Clinic, 'id'>;
        provider: Pick<Provider, 'id'>;
        type: Pick<AppointmentType, 'id' | 'minutes'>;
      },
      data: Partial<
        Pick<
          Appointment,
          | 'startsAt'
          | 'endsAt'
          | 'status'
          | 'cancelledReason'
          | 'rescheduledFromId'
          | 'bookedByAccountId'
          | 'idempotencyKey'
        >
      > = {},
    ) {
      const startsAt =
        data.startsAt ?? new Date(Math.ceil(Date.now() / 3_600_000 + 24) * 3_600_000);
      return prisma.appointment.create({
        data: {
          clinicGroupId: of.patient.clinicGroupId,
          patientId: of.patient.id,
          clinicId: of.clinic.id,
          providerId: of.provider.id,
          typeId: of.type.id,
          endsAt: new Date(startsAt.getTime() + of.type.minutes * 60_000),
          // The database wants a reason on every cancelled row, and on no other.
          cancelledReason: data.status === 'cancelled' ? 'Cancelled in a test' : null,
          ...data,
          startsAt,
        },
      });
    },

    /**
     * The visit of an appointment, written straight to the table. It is open unless the test
     * says `completed`. The appointment is left as it is: make it `checked_in` or `completed`
     * to match, when the test looks at both.
     */
    async visit(
      appointment: Pick<
        Appointment,
        'id' | 'clinicGroupId' | 'patientId' | 'clinicId' | 'providerId'
      >,
      data: Partial<Pick<Visit, 'status' | 'openedAt' | 'completedAt' | 'version'>> & {
        serviceCodes?: { code: string; quantity: number }[];
      } = {},
    ) {
      return prisma.visit.create({
        data: {
          clinicGroupId: appointment.clinicGroupId,
          patientId: appointment.patientId,
          appointmentId: appointment.id,
          clinicId: appointment.clinicId,
          providerId: appointment.providerId,
          // The database wants a moment of completion on every completed row, and on no other.
          completedAt: data.status === 'completed' ? new Date() : null,
          ...data,
        },
      });
    },

    /** A note on a visit, written straight to the table. A draft unless the test says `signed`. */
    async visitNote(
      visit: Pick<Visit, 'id' | 'clinicGroupId'>,
      author: Pick<Account, 'id'>,
      data: Partial<Pick<VisitNote, 'kind' | 'body' | 'status' | 'signedAt' | 'amendsNoteId'>> = {},
    ) {
      return prisma.visitNote.create({
        data: {
          clinicGroupId: visit.clinicGroupId,
          visitId: visit.id,
          authorAccountId: author.id,
          kind: 'progress',
          body: 'Seen in a test.',
          signedAt: data.status === 'signed' ? new Date() : null,
          ...data,
        },
      });
    },

    /**
     * An order of a visit with one line, written straight to the table: a draft prescription
     * unless the test says otherwise. The line is written while the order is a draft, because
     * the database lets nobody add one later.
     */
    async order(
      visit: Pick<Visit, 'id' | 'clinicGroupId' | 'patientId' | 'clinicId'>,
      author: Pick<Account, 'id'>,
      { kind = 'prescription', status = 'draft' }: Partial<Pick<Order, 'kind' | 'status'>> = {},
    ) {
      const { clinicGroupId, patientId, clinicId } = visit;
      const order = await prisma.order.create({
        data: {
          clinicGroupId,
          visitId: visit.id,
          patientId,
          clinicId,
          kind,
          orderedByAccountId: author.id,
        },
      });
      const line = { clinicGroupId, orderId: order.id, position: 0 };
      if (kind === 'prescription') {
        await prisma.prescriptionItem.create({
          data: {
            ...line,
            medication: 'Test medication',
            directions: 'As typed in a test',
            quantity: 'One box',
            refills: 'None',
          },
        });
      } else {
        await prisma.labOrderItem.create({ data: { ...line, test: 'Test panel' } });
      }
      if (status === 'draft') return order;
      const by = author.id;
      // The database wants the signature and the cancellation named exactly when they happened.
      const data =
        status === 'cancelled'
          ? { cancelledAt: new Date(), cancelledByAccountId: by, cancelledReason: 'In a test' }
          : { signedAt: new Date(), signedByAccountId: by };
      return prisma.order.update({ where: { id: order.id }, data: { status, ...data } });
    },
  };
}

export type Factories = ReturnType<typeof factories>;
