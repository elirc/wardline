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

// Allergies. They are what staff typed: nothing reads the text, compares it with an order or
// suggests anything.

/** As the person who recorded it judged it. `unknown` means nobody said. */
export const allergySeverity = z.enum(['mild', 'moderate', 'severe', 'unknown']);
export type AllergySeverity = z.infer<typeof allergySeverity>;

/** `void` no longer applies. `entered_in_error` should never have been recorded. */
export const allergyStatus = z.enum(['active', 'void', 'entered_in_error']);
export type AllergyStatus = z.infer<typeof allergyStatus>;

export const allergy = z.object({
  id,
  patientId: id,
  substance: z.string(),
  reaction: z.string().nullable(),
  severity: allergySeverity,
  status: allergyStatus,
  recordedAt: instant,
  /** The accounts are looked up like `changedBy` in the history: through the staff list. */
  recordedBy: id.nullable(),
  voidedAt: instant.nullable(),
  voidedBy: id.nullable(),
  voidReason: z.string().nullable(),
});
export type Allergy = z.infer<typeof allergy>;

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
 * has allergies you cannot see".
 */
export const patientRecord = z.object({
  id,
  status: patientStatus,
  /** Send it back with an edit. An outdated one gets a 409 `outdated-version`. */
  version: z.number().int(),
  clinics: z.array(z.object({ id, name: z.string() })),
  identity: patientIdentity.optional(),
  demographics: patientDemographics.optional(),
  contact: patientContacts.optional(),
  insurance: patientInsurance.optional(),
  /** The active ones, oldest first. `GET /patients/:id/allergies` lists the voided ones too. */
  allergies: z.array(allergy).optional(),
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

// GET /patients/:id/allergies and POST /patients/:id/allergies

const typed = (longest: number) => z.string().trim().min(1).max(longest);

export const recordAllergyRequest = z.object({
  substance: typed(200),
  reaction: typed(500).optional(),
  severity: allergySeverity,
});
export type RecordAllergyRequest = z.infer<typeof recordAllergyRequest>;

/** Newest first, whatever their status. */
export const allergyListResponse = page(allergy);
export const allergyListQuery = pageQuery;

// POST /allergies/:id/void. An allergy is never edited or deleted. A wrong one is voided and
// recorded again. 409 `allergy-not-active` when it is voided already.

export const voidAllergyRequest = z.object({
  status: allergyStatus.exclude(['active']),
  reason: typed(500),
});
export type VoidAllergyRequest = z.infer<typeof voidAllergyRequest>;

// GET /patients/:id/summary

/** The field groups a summary can hold. */
export const patientSummaryFieldGroup = patientFieldGroup.exclude(['demographics']);
export type PatientSummaryFieldGroup = z.infer<typeof patientSummaryFieldGroup>;

/**
 * One page about a patient, to print and send with a referral: who they are, how to reach
 * them, who insures them and their active allergies, as far as the reader may see them.
 * `withheld` works as it does in `patientRecord`. A screen prints it as it is and adds
 * nothing of its own.
 */
export const patientReferralSummary = z.object({
  patientId: id,
  /** Print it on the page. A summary says what was recorded at this moment. */
  generatedAt: instant,
  clinics: z.array(z.object({ id, name: z.string() })),
  identity: patientIdentity.optional(),
  contact: patientContacts.optional(),
  insurance: patientInsurance.optional(),
  allergies: z.array(allergy).optional(),
  withheld: z.array(patientSummaryFieldGroup),
});
export type PatientReferralSummary = z.infer<typeof patientReferralSummary>;

// GET /patients/:id/history

/**
 * What the history is shown or withheld by: the field groups of the record, and the files in
 * the chart, which have a permission of their own.
 */
export const patientHistoryGroup = z.enum([...patientFieldGroup.options, 'attachments']);
export type PatientHistoryGroup = z.infer<typeof patientHistoryGroup>;

/** The kinds of row that make up a record, and that its history tells apart. */
export const patientRecordEntity = z.enum([
  'patient',
  'patient-contact',
  'insurance-policy',
  'allergy',
  'attachment',
]);
export type PatientRecordEntity = z.infer<typeof patientRecordEntity>;

/** One change to one row. `before` and `after` hold only the fields that changed. */
export const patientRecordChange = z.object({
  id,
  fieldGroup: patientHistoryGroup,
  /** The row that changed. For a policy, `entityId` is the `id` that the record shows. */
  entityType: patientRecordEntity,
  entityId: id,
  /** Which contact changed. Only there for a contact, because the record shows no contact IDs. */
  contactKind: patientContactKind.optional(),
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
  withheld: z.array(patientHistoryGroup),
});
export type PatientHistoryResponse = z.infer<typeof patientHistoryResponse>;
export const patientHistoryQuery = pageQuery;
