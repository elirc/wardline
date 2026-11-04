import type { AppointmentStatus, Db } from '@wardline/db';

export interface LockedProvider {
  id: string;
  staffMemberId: string;
  version: number;
}

/**
 * Takes the provider's row lock until the transaction ends (ADR 5). Whatever changes what a
 * provider can be booked for takes it first: bookings, and changes to hours and exceptions.
 * So two of them never work from the same picture. Answers null for an unknown provider, or
 * one in another clinic group.
 */
export async function lockProvider(
  tx: Db,
  clinicGroupId: string,
  providerId: string,
): Promise<LockedProvider | null> {
  const rows = await tx.$queryRaw<LockedProvider[]>`
    SELECT id, staff_member_id AS "staffMemberId", version
    FROM providers
    WHERE clinic_group_id = ${clinicGroupId}::uuid AND id = ${providerId}::uuid
    FOR NO KEY UPDATE`;
  return rows[0] ?? null;
}

export interface LockedAppointment {
  id: string;
  patientId: string;
  clinicId: string;
  providerId: string;
  typeId: string;
  startsAt: Date;
  endsAt: Date;
  status: AppointmentStatus;
  version: number;
}

/**
 * Takes the appointment's row lock until the transaction ends, so its status and version stay
 * as they are read here. Whoever also needs a provider's lock takes that one first.
 */
export async function lockAppointment(
  tx: Db,
  clinicGroupId: string,
  appointmentId: string,
): Promise<LockedAppointment | null> {
  const rows = await tx.$queryRaw<LockedAppointment[]>`
    SELECT id, version,
           patient_id AS "patientId",
           clinic_id AS "clinicId",
           provider_id AS "providerId",
           type_id AS "typeId",
           starts_at AS "startsAt",
           ends_at AS "endsAt",
           status::text AS status
    FROM appointments
    WHERE clinic_group_id = ${clinicGroupId}::uuid AND id = ${appointmentId}::uuid
    FOR NO KEY UPDATE`;
  return rows[0] ?? null;
}

export interface Span {
  startsAt: Date;
  endsAt: Date;
}

// Both queries below repeat the condition of the index appointments_provider_active_idx, as
// text and not as a parameter, or the planner cannot tell that the index covers them. No
// appointment is longer than a day, which the table checks, so nothing that started more than
// a day before the span can reach into it.

/**
 * How many appointments hold a place with the provider at any moment of the span, at any
 * clinic. Call it with the provider's lock held, or the answer may be out of date at once.
 */
export async function countPlacesTaken(
  tx: Db,
  clinicGroupId: string,
  providerId: string,
  { startsAt, endsAt }: Span,
  /** An appointment that is about to give its place up, and so does not count. */
  exceptAppointmentId: string | null = null,
): Promise<number> {
  const [row] = await tx.$queryRaw<{ taken: number }[]>`
    SELECT count(*)::int AS taken
    FROM appointments
    WHERE clinic_group_id = ${clinicGroupId}::uuid
      AND provider_id = ${providerId}::uuid
      AND status <> 'cancelled'
      AND starts_at < ${endsAt}::timestamptz
      AND starts_at > ${startsAt}::timestamptz - interval '24 hours'
      AND ends_at > ${startsAt}::timestamptz
      AND (${exceptAppointmentId}::uuid IS NULL OR id <> ${exceptAppointmentId}::uuid)`;
  return row?.taken ?? 0;
}

export interface TakenPlace extends Span {
  providerId: string;
}

/** The appointments that hold a place with these providers inside the span, at any clinic. */
export function placesTaken(
  db: Db,
  clinicGroupId: string,
  providerIds: readonly string[],
  { startsAt, endsAt }: Span,
): Promise<TakenPlace[]> {
  return db.$queryRaw<TakenPlace[]>`
    SELECT provider_id AS "providerId", starts_at AS "startsAt", ends_at AS "endsAt"
    FROM appointments
    WHERE clinic_group_id = ${clinicGroupId}::uuid
      AND provider_id = ANY(${providerIds}::uuid[])
      AND status <> 'cancelled'
      AND starts_at < ${endsAt}::timestamptz
      AND starts_at > ${startsAt}::timestamptz - interval '24 hours'
      AND ends_at > ${startsAt}::timestamptz`;
}

/**
 * Makes requests that carry the same Idempotency-Key wait for each other until the
 * transaction ends, so the second one finds what the first one booked.
 */
export async function lockIdempotencyKey(
  tx: Db,
  clinicGroupId: string,
  accountId: string,
  key: string,
) {
  const name = [clinicGroupId, accountId, key].join('|');
  // The cast is there because Prisma cannot read a column of type void.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${name}::text, 0))::text`;
}

export interface OfferedPlace extends Span {
  patientId: string;
  typeId: string;
  clinicId: string;
  providerId: string;
  /** How many appointments the provider's hours allow at that time. */
  capacity: number;
  bookedByAccountId: string | null;
}

/**
 * Writes the appointment of an accepted waitlist offer, unless the provider's places at that
 * time are gone. The count and the insert are one statement, with the same overlap rule as
 * `countPlacesTaken`. Answers the new appointment's ID, or null when nothing was written.
 */
export async function insertIfPlaceLeft(
  tx: Db,
  clinicGroupId: string,
  place: OfferedPlace,
): Promise<string | null> {
  const { patientId, typeId, clinicId, providerId, startsAt, endsAt } = place;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO appointments
      (clinic_group_id, patient_id, clinic_id, provider_id, type_id,
       starts_at, ends_at, booked_by_account_id, updated_at)
    SELECT ${clinicGroupId}::uuid, ${patientId}::uuid, ${clinicId}::uuid, ${providerId}::uuid,
           ${typeId}::uuid, ${startsAt}::timestamptz, ${endsAt}::timestamptz,
           ${place.bookedByAccountId}::uuid, now()
    WHERE (
      SELECT count(*)
      FROM appointments
      WHERE clinic_group_id = ${clinicGroupId}::uuid
        AND provider_id = ${providerId}::uuid
        AND status <> 'cancelled'
        AND starts_at < ${endsAt}::timestamptz
        AND starts_at > ${startsAt}::timestamptz - interval '24 hours'
        AND ends_at > ${startsAt}::timestamptz
    ) < ${place.capacity}::int
    RETURNING id`;
  return rows[0]?.id ?? null;
}
