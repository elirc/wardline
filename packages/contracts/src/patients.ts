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

const phoneNumber = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9 ().-]{5,18}[0-9]$/, 'Use a phone number');
const shortText = z.string().trim().min(1).max(100);
const emailAddress = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const patientContactKind = z.enum(['phone', 'email', 'address', 'emergency']);
export type PatientContactKind = z.infer<typeof patientContactKind>;

/** What each kind of contact holds. A patient has at most one of each. */
export const patientContactFields = {
  phone: z.object({ phone: phoneNumber }),
  email: z.object({ email: emailAddress }),
  address: z.object({
    line1: shortText,
    line2: shortText.nullable().default(null),
    city: shortText,
    region: shortText,
    postalCode: z.string().trim().min(2).max(12),
  }),
  /** Somebody to call for the patient. */
  emergency: z.object({
    name: shortText,
    relationship: shortText.nullable().default(null),
    phone: phoneNumber,
  }),
} as const satisfies Record<PatientContactKind, z.ZodObject>;

export type PatientContactFields = {
  [K in PatientContactKind]: z.infer<(typeof patientContactFields)[K]>;
};

/** Every kind is there. `null` means that none is recorded. */
export const patientContacts = z.object({
  phone: patientContactFields.phone.nullable(),
  email: patientContactFields.email.nullable(),
  address: patientContactFields.address.nullable(),
  emergency: patientContactFields.emergency.nullable(),
});
export type PatientContacts = z.infer<typeof patientContacts>;

export const insurancePriority = z.enum(['primary', 'secondary']);
export type InsurancePriority = z.infer<typeof insurancePriority>;

export const insurancePolicy = z.object({
  id,
  /** `code` is short and stable, and is what a claim names the payer by. */
  payer: z.object({ id, code: z.string(), name: z.string() }),
  memberNumber: z.string(),
  groupNumber: z.string().nullable(),
  /** Which policy is billed first. Two of one priority never cover the same day. */
  priority: insurancePriority,
  validFrom: localDate,
  /** The last day of cover. `null` while it is open-ended. */
  validTo: localDate.nullable(),
});
export type InsurancePolicy = z.infer<typeof insurancePolicy>;

/** Policies that were not removed, also those that ended. Primary first, then newest first. */
export const patientInsurance = z.object({ policies: z.array(insurancePolicy) });
export type PatientInsurance = z.infer<typeof patientInsurance>;

/**
 * One patient, as far as the reader may see them. `withheld` names the field groups that the
 * reader's roles may not see. It follows the roles and never the data, so it does not say
 * whether anything is recorded there: show "you cannot see allergies", never "this patient
 * has allergies you cannot see". `allergies` gets its shape when its own routes arrive, and
 * is absent until then.
 */
export const patientRecord = z.object({
  id,
  status: patientStatus,
  /** Send it back with an edit. An outdated one gets a 409 `outdated-version`. */
  version: z.number().int(),
  /**
   * The clinical parts of a restricted record are open to its care team only. Staff who may
   * read the record see the flag, as they see its changes in the history. It is left out for
   * the patient's own account: the flag can be there to protect them or somebody else, and
   * the portal should not raise the question.
   */
  restricted: z.boolean().optional(),
  clinics: z.array(z.object({ id, name: z.string() })),
  identity: patientIdentity.optional(),
  demographics: patientDemographics.optional(),
  contact: patientContacts.optional(),
  insurance: patientInsurance.optional(),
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

// PUT /patients/:id/contacts/:kind, with the fields of that kind, replaces the contact.
// DELETE /patients/:id/contacts/:kind?version= removes it.

const version = z.number().int();

export const putPatientContactRequests = {
  phone: patientContactFields.phone.extend({ version }),
  email: patientContactFields.email.extend({ version }),
  address: patientContactFields.address.extend({ version }),
  emergency: patientContactFields.emergency.extend({ version }),
} as const;
export type PutPatientContactRequest<K extends PatientContactKind = PatientContactKind> =
  PatientContactFields[K] & { version: number };

/** The record's version, for requests that have no body. */
export const versionQuery = z.object({ version: z.coerce.number().int() });
export type VersionQuery = z.infer<typeof versionQuery>;

// POST /patients/:id/insurance, PATCH and DELETE /patients/:id/insurance/:policyId

const memberNumber = z.string().trim().min(1).max(40);
const endsAfterItStarts = { message: 'Use a last day on or after the first', path: ['validTo'] };

export const addInsurancePolicyRequest = z
  .object({
    version,
    payerId: id,
    memberNumber,
    groupNumber: memberNumber.nullable().default(null),
    priority: insurancePriority,
    validFrom: localDate,
    validTo: localDate.nullable().default(null),
  })
  .refine((body) => !body.validTo || body.validTo >= body.validFrom, endsAfterItStarts);
export type AddInsurancePolicyRequest = z.infer<typeof addInsurancePolicyRequest>;

/** The payer cannot change. Cover by another payer is another policy. */
export const updateInsurancePolicyRequest = z
  .object({
    version,
    memberNumber: memberNumber.optional(),
    groupNumber: memberNumber.nullable().optional(),
    priority: insurancePriority.optional(),
    validFrom: localDate.optional(),
    /** Set it to end the cover. `null` makes it open-ended again. */
    validTo: localDate.nullable().optional(),
  })
  .refine(atLeastOneField, nothingToChange);
export type UpdateInsurancePolicyRequest = z.infer<typeof updateInsurancePolicyRequest>;

// GET /payers

export const payer = z.object({ id, code: z.string(), name: z.string() });
export type Payer = z.infer<typeof payer>;
export const payersResponse = page(payer);
export const payersQuery = pageQuery;

// GET /patients/:id/history

/** The kinds of row that make up a record, and that its history tells apart. */
export const patientRecordEntity = z.enum(['patient', 'patient-contact', 'insurance-policy']);
export type PatientRecordEntity = z.infer<typeof patientRecordEntity>;

/**
 * Who made a change. `kind` always says which of these it was, and only a member of staff
 * has a name, so a screen cannot show the patient or the system as a person on the staff.
 *
 * - `staff`: `name` is how the person is addressed on screens. It stays after they have left.
 * - `patient`: the patient, signed in to the portal with their own account.
 * - `system`: a job. No account made the change.
 * - `unknown`: an account that is neither, which nothing creates today. Show that somebody
 *   made the change, without a name.
 */
export const patientRecordAuthor = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('staff'), name: z.string() }),
  z.object({ kind: z.literal('patient') }),
  z.object({ kind: z.literal('system') }),
  z.object({ kind: z.literal('unknown') }),
]);
export type PatientRecordAuthor = z.infer<typeof patientRecordAuthor>;

/** One change to one row. `before` and `after` hold only the fields that changed. */
export const patientRecordChange = z.object({
  id,
  fieldGroup: patientFieldGroup,
  /** The row that changed. For a policy, `entityId` is the `id` that the record shows. */
  entityType: patientRecordEntity,
  entityId: id,
  /** Which contact changed. Only there for a contact, because the record shows no contact IDs. */
  contactKind: patientContactKind.optional(),
  changedAt: instant,
  /** The account that made the change. Empty when the system did. Show `author`, not this. */
  changedBy: id.nullable(),
  /**
   * Who that was, for the screen. Whoever may read a change may read who made it, also when
   * the staff list would not show them that person: somebody at another clinic of the
   * patient, or somebody who has left.
   */
  author: patientRecordAuthor,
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

// GET and PUT /patients/:id/restriction, PUT and DELETE /patients/:id/care-team/:staffMemberId

/**
 * Whether the record is restricted, and the care team: the staff members who keep access to
 * its clinical parts while it is. See docs/permissions-matrix.md. Every one of the four
 * routes answers with this.
 */
export const patientRestriction = z.object({
  restricted: z.boolean(),
  careTeam: z.array(id),
  /** The patient's version, as in `patientRecord`. */
  version: z.number().int(),
});
export type PatientRestriction = z.infer<typeof patientRestriction>;

/**
 * Sets the flag and leaves the care team alone. The team changes one person at a time, with
 * `PUT` and `DELETE` on `/care-team/:staffMemberId`, so nobody is removed by being left out
 * of a list, and two admins who work at once both keep their changes.
 */
export const setPatientRestrictionRequest = z.object({
  version: z.number().int(),
  restricted: z.boolean(),
});
export type SetPatientRestrictionRequest = z.infer<typeof setPatientRestrictionRequest>;
