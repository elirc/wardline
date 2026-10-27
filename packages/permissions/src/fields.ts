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
 * What the history of a patient is made of: the field groups of the record, and what Records
 * keeps beside the record. Each part is shown to those who hold its permission.
 */
export const PATIENT_HISTORY_GROUPS = {
  ...PATIENT_FIELD_GROUPS,
  visits: 'visit:read',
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
