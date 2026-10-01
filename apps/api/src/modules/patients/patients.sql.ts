import { Prisma, type Db } from '@wardline/db';

export interface PatientSearch {
  clinicGroupId: string;
  /** Only patients registered at one of these clinics. `null` searches the whole group. */
  clinicIds: readonly string[] | null;
  /** Lower-cased parts of a name. Every one has to appear. */
  words: readonly string[];
  dateOfBirth?: string;
  recordNumber?: string;
  /** The ID of the last row of the page before. */
  after?: string;
  limit: number;
}

export interface PatientSearchRow {
  id: string;
  recordNumber: string;
  givenName: string;
  familyName: string;
  dateOfBirth: string;
  clinicNames: string[];
}

export interface PersonIdentity {
  givenName: string;
  familyName: string;
  dateOfBirth: string;
}

// Has to stay the same expression as the index patients_name_trgm_idx, or the index is not used.
const SEARCHED_NAME = Prisma.sql`lower(p.given_name || ' ' || coalesce(p.preferred_name, '') || ' ' || p.family_name)`;

const likePattern = (word: string) => `%${word.replace(/[\\%_]/g, '\\$&')}%`;

/**
 * Finds patients by name, date of birth or record number, in name order. The scoped client
 * cannot express the trigram match, so the group filter is written out here.
 */
export function searchPatients(db: Db, search: PatientSearch): Promise<PatientSearchRow[]> {
  const { clinicGroupId, clinicIds, words, dateOfBirth, recordNumber, after, limit } = search;
  const filters = words.map((word) => Prisma.sql`${SEARCHED_NAME} LIKE ${likePattern(word)}`);
  if (dateOfBirth) filters.push(Prisma.sql`p.date_of_birth = ${dateOfBirth}::date`);
  if (recordNumber) filters.push(Prisma.sql`p.record_number = ${recordNumber}`);
  if (clinicIds) {
    filters.push(Prisma.sql`EXISTS (
      SELECT 1 FROM patient_clinics at
      WHERE at.clinic_group_id = p.clinic_group_id AND at.patient_id = p.id
        AND at.clinic_id = ANY(${clinicIds}::uuid[]))`);
  }
  if (after) {
    filters.push(Prisma.sql`(p.family_name, p.given_name, p.id) > (
      SELECT last.family_name, last.given_name, last.id FROM patients last
      WHERE last.clinic_group_id = ${clinicGroupId}::uuid AND last.id = ${after}::uuid)`);
  }
  // Clinic names are Clinics' data. A search row needs them, and a call per row would not do.
  return db.$queryRaw<PatientSearchRow[]>`
    SELECT p.id,
           p.record_number AS "recordNumber",
           p.given_name AS "givenName",
           p.family_name AS "familyName",
           to_char(p.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth",
           ARRAY(
             SELECT c.name FROM patient_clinics at
             JOIN clinics c ON c.clinic_group_id = at.clinic_group_id AND c.id = at.clinic_id
             WHERE at.clinic_group_id = p.clinic_group_id AND at.patient_id = p.id
             ORDER BY c.name
           ) AS "clinicNames"
    FROM patients p
    WHERE p.clinic_group_id = ${clinicGroupId}::uuid
      AND ${Prisma.join(filters, ' AND ')}
    ORDER BY p.family_name, p.given_name, p.id
    LIMIT ${limit}`;
}

/**
 * Makes registrations of the same name and date of birth wait for each other until the
 * transaction ends. Without it, two front desks could both pass the duplicate check.
 */
export async function lockPersonIdentity(tx: Db, clinicGroupId: string, person: PersonIdentity) {
  const { givenName, familyName, dateOfBirth } = person;
  const key = [clinicGroupId, dateOfBirth, givenName, familyName].join('|');
  // The cast is there because Prisma cannot read a column of type void.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(lower(${key}::text), 0))::text`;
}

/** IDs of the patients in the group with this name and date of birth, whatever the case. */
export async function findSamePeople(
  tx: Db,
  clinicGroupId: string,
  person: PersonIdentity,
): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM patients
    WHERE clinic_group_id = ${clinicGroupId}::uuid
      AND date_of_birth = ${person.dateOfBirth}::date
      AND lower(given_name) = lower(${person.givenName})
      AND lower(family_name) = lower(${person.familyName})
      AND merged_into_id IS NULL
    ORDER BY id
    LIMIT 20`;
  return rows.map((row) => row.id);
}
