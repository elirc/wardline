import { z } from 'zod';
import { id, instant, localDate, page, pageQuery, problem } from './common';

/** The parts of a record that are shown or withheld as a whole. See docs/permissions-matrix.md. */
export const patientFieldGroup = z.enum([
  'identity',
  'contact',
  'demographics',
  'insurance',
  'allergies',
]);
export type PatientFieldGroup = z.infer<typeof patientFieldGroup>;

export const patientStatus = z.enum(['active', 'inactive']);
export type PatientStatus = z.infer<typeof patientStatus>;

/** As recorded at registration. `unknown` means nobody asked or the patient did not say. */
export const patientSex = z.enum(['female', 'male', 'other', 'unknown']);
export type PatientSex = z.infer<typeof patientSex>;

const personName = z.string().trim().min(1).max(100);
const language = z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/, 'Use a language tag such as en');

const DAY_MS = 86_400_000;
// A clinic can be a day ahead of the server's clock.
const latestBirthDate = () => new Date(Date.now() + DAY_MS).toISOString().slice(0, 10);
const dateOfBirth = localDate.refine((date) => date >= '1900-01-01' && date <= latestBirthDate(), {
  message: 'Use a date between 1900 and today',
});

// POST /patients/search

export const patientSearchRequest = z
  .object({
    /** Part of a name. Every word has to appear somewhere in it. */
    query: z.string().trim().min(2).max(100).optional(),
    dateOfBirth: localDate.optional(),
    recordNumber: z.string().trim().min(1).max(20).optional(),
    ...pageQuery.shape,
  })
  .refine((body) => Boolean(body.query ?? body.dateOfBirth ?? body.recordNumber), {
    message: 'Give a name, a date of birth or a record number',
    path: ['query'],
  });
export type PatientSearchRequest = z.infer<typeof patientSearchRequest>;

/** All that a search shows, whatever the role. */
export const patientSummary = z.object({
  id,
  recordNumber: z.string(),
  name: z.string(),
  dateOfBirth: localDate,
  clinicNames: z.array(z.string()),
});
export type PatientSummary = z.infer<typeof patientSummary>;

export const patientSearchResponse = page(patientSummary);

// POST /patients

export const registerPatientRequest = z.object({
  clinicId: id,
  givenName: personName,
  familyName: personName,
  preferredName: personName.optional(),
  dateOfBirth,
  sex: patientSex,
  language,
  /** Send again with this set after a 409 `possible-duplicate`, to register the person anyway. */
  confirmNew: z.boolean().optional(),
});
export type RegisterPatientRequest = z.infer<typeof registerPatientRequest>;

/** 409: people with the same name and date of birth already exist in the clinic group. */
export const possibleDuplicateProblem = problem.extend({
  code: z.literal('possible-duplicate'),
  patientIds: z.array(id),
});
export type PossibleDuplicateProblem = z.infer<typeof possibleDuplicateProblem>;

// GET /patients/:id

export const patientIdentity = z.object({
  recordNumber: z.string(),
  givenName: z.string(),
  familyName: z.string(),
  preferredName: z.string().nullable(),
  dateOfBirth: localDate,
});
export type PatientIdentity = z.infer<typeof patientIdentity>;

export const patientDemographics = z.object({ sex: patientSex, language: z.string() });
export type PatientDemographics = z.infer<typeof patientDemographics>;

/**
 * One patient, as far as the reader may see them. `withheld` names the field groups that the
 * reader's roles may not see. It follows the roles and never the data, so it does not say
 * whether anything is recorded there: show "you cannot see allergies", never "this patient
 * has allergies you cannot see". `contact`, `insurance` and `allergies` get their shapes
 * when their own routes arrive.
 */
export const patientRecord = z.object({
  id,
  status: patientStatus,
  /** Send it back with an edit. An outdated one gets a 409 `outdated-version`. */
  version: z.number().int(),
  clinics: z.array(z.object({ id, name: z.string() })),
  identity: patientIdentity.optional(),
  demographics: patientDemographics.optional(),
  withheld: z.array(patientFieldGroup),
});
export type PatientRecord = z.infer<typeof patientRecord>;

// PATCH /patients/:id/identity and PATCH /patients/:id/demographics. One field group per
// request, because each has its own permission.

const atLeastOneField = (body: Record<string, unknown>) =>
  Object.entries(body).some(([key, value]) => key !== 'version' && value !== undefined);
const nothingToChange = { message: 'Send at least one field to change', path: ['version'] };

export const updatePatientIdentityRequest = z
  .object({
    version: z.number().int(),
    givenName: personName.optional(),
    familyName: personName.optional(),
    /** `null` removes it. */
    preferredName: personName.nullable().optional(),
    dateOfBirth: dateOfBirth.optional(),
  })
  .refine(atLeastOneField, nothingToChange);
export type UpdatePatientIdentityRequest = z.infer<typeof updatePatientIdentityRequest>;

export const updatePatientDemographicsRequest = z
  .object({
    version: z.number().int(),
    sex: patientSex.optional(),
    language: language.optional(),
  })
  .refine(atLeastOneField, nothingToChange);
export type UpdatePatientDemographicsRequest = z.infer<typeof updatePatientDemographicsRequest>;

// GET /patients/:id/history

/** One change. `before` and `after` hold only the fields that changed. */
export const patientRecordChange = z.object({
  id,
  fieldGroup: patientFieldGroup,
  changedAt: instant,
  /**
   * The account that made the change. Empty when the system did. Screens look the name up in
   * the staff list, which needs `staff:read`, and show nothing when that refuses: it can be
   * somebody at another clinic of the patient. The name is deliberately not part of this.
   */
  changedBy: id.nullable(),
  before: z.record(z.string(), z.unknown()).nullable(),
  after: z.record(z.string(), z.unknown()).nullable(),
});
export type PatientRecordChange = z.infer<typeof patientRecordChange>;

/** Newest first. Changes to the groups in `withheld` are left out. */
export const patientHistoryResponse = page(patientRecordChange).extend({
  withheld: z.array(patientFieldGroup),
});
export type PatientHistoryResponse = z.infer<typeof patientHistoryResponse>;
export const patientHistoryQuery = pageQuery;
