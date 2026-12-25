import type { Permission } from './policy';

/** The parts of a patient record that are allowed or withheld as a whole. */
export const PATIENT_FIELD_GROUPS = {
  identity: 'patient:read',
  contact: 'patient.contact:read',
  demographics: 'patient.demographics:read',
  insurance: 'patient.insurance:read',
  allergies: 'patient.allergies:read',
} as const satisfies Record<string, Permission>;

export type PatientFieldGroup = keyof typeof PATIENT_FIELD_GROUPS;

/**
 * What a patient's history is shown or withheld by: the field groups, and the files in the
 * chart, which are no field of the record and have a permission of their own.
 */
export const PATIENT_HISTORY_GROUPS = {
  ...PATIENT_FIELD_GROUPS,
  attachments: 'attachment:read',
} as const satisfies Record<string, Permission>;

export type PatientHistoryGroup = keyof typeof PATIENT_HISTORY_GROUPS;

/**
 * Keeps the groups the reader may see and names the rest. The type asks for every group, so a
 * mapper that forgets one does not compile.
 */
export function pickFieldGroups<T extends Record<PatientFieldGroup, unknown>>(
  groups: T,
  allowed: (permission: Permission) => boolean,
): { shown: Partial<T>; withheld: PatientFieldGroup[] } {
  const shown: Partial<T> = {};
  const withheld: PatientFieldGroup[] = [];
  for (const name of Object.keys(PATIENT_FIELD_GROUPS) as PatientFieldGroup[]) {
    if (allowed(PATIENT_FIELD_GROUPS[name])) shown[name] = groups[name];
    else withheld.push(name);
  }
  return { shown, withheld };
}
