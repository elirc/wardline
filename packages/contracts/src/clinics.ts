import { z } from 'zod';
import { id, localDate, pageQuery } from './common';

/** Roles that a person holds at a clinic, in the order the permissions matrix lists them. */
export const STAFF_ROLES = ['physician', 'nurse', 'front_desk', 'billing', 'clinic_admin'] as const;
export const staffRole = z.enum(STAFF_ROLES);
export type StaffRole = z.infer<typeof staffRole>;

const text = (max: number) => z.string().trim().min(1).max(max);

export const clinic = z.object({
  id,
  name: z.string(),
  /** IANA name, such as "America/Chicago". */
  timeZone: z.string(),
  phone: z.string().nullable(),
  addressLine: z.string().nullable(),
  city: z.string().nullable(),
  region: z.string().nullable(),
  postalCode: z.string().nullable(),
  status: z.enum(['active', 'closed']),
  version: z.number().int(),
});
export type Clinic = z.infer<typeof clinic>;

export const clinicListQuery = pageQuery;
export type ClinicListQuery = z.infer<typeof clinicListQuery>;

const CLINIC_FIELDS = [
  'name',
  'timeZone',
  'phone',
  'addressLine',
  'city',
  'region',
  'postalCode',
] as const;

/** `PATCH /clinics/:id`. `version` is the one the caller last read. Null empties a field. */
export const clinicUpdate = z
  .strictObject({
    version: z.number().int().min(1),
    name: text(120).optional(),
    timeZone: text(64).optional(),
    phone: text(40).nullable().optional(),
    addressLine: text(200).nullable().optional(),
    city: text(100).nullable().optional(),
    region: text(100).nullable().optional(),
    postalCode: text(20).nullable().optional(),
  })
  .refine((body) => CLINIC_FIELDS.some((field) => body[field] !== undefined), {
    message: 'Change at least one field',
  });
export type ClinicUpdate = z.infer<typeof clinicUpdate>;

export const staffAssignment = z.object({
  clinicId: id,
  role: staffRole,
  startsOn: localDate,
  /** The last day the role applies, at the clinic. Null while it is open-ended. */
  endsOn: localDate.nullable(),
});
export type StaffAssignment = z.infer<typeof staffAssignment>;

export const staffMember = z.object({
  id,
  givenName: z.string(),
  familyName: z.string(),
  displayName: z.string(),
  status: z.enum(['active', 'left']),
  /** Left out unless the reader manages staff at one of the person's clinics. */
  email: z.string().optional(),
  /** Roles that have not ended, at clinics the reader may see. */
  assignments: z.array(staffAssignment),
});
export type StaffMember = z.infer<typeof staffMember>;

export const staffListQuery = pageQuery.extend({ clinicId: id.optional() });
export type StaffListQuery = z.infer<typeof staffListQuery>;

const oncePerClinic = (list: { clinicId: string }[]) =>
  new Set(list.map(({ clinicId }) => clinicId)).size === list.length;

/** `POST /staff`. The person gets an account that cannot sign in until a password is set. */
export const staffInvite = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  givenName: text(100),
  familyName: text(100),
  /** How the person is addressed on screens. Given and family name when left out. */
  displayName: text(200).optional(),
  assignments: z
    .array(z.strictObject({ clinicId: id, roles: z.array(staffRole).min(1).max(5) }))
    .min(1)
    .max(50)
    .refine(oncePerClinic, { message: 'Name each clinic once' }),
});
export type StaffInvite = z.infer<typeof staffInvite>;

/**
 * `PUT /staff/:id/assignments`. Each entry replaces the person's roles at that clinic, and an
 * empty list removes them from it. Clinics that are not named keep their roles.
 */
export const staffAssignmentsUpdate = z.strictObject({
  assignments: z
    .array(z.strictObject({ clinicId: id, roles: z.array(staffRole).max(5) }))
    .min(1)
    .max(50)
    .refine(oncePerClinic, { message: 'Name each clinic once' }),
});
export type StaffAssignmentsUpdate = z.infer<typeof staffAssignmentsUpdate>;
