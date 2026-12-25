import type {
  Page,
  PatientHistoryResponse,
  PatientRecord,
  PatientSummary,
  PossibleDuplicateProblem,
  RegisterPatientRequest,
  UpdatePatientDemographicsRequest,
  UpdatePatientIdentityRequest,
} from '@wardline/contracts';
import { api, ApiError } from '@wardline/ui';

/** What the search form holds. Kept out of the address, which ends up in the browser's history. */
export interface SearchCriteria {
  query?: string;
  dateOfBirth?: string;
  recordNumber?: string;
}

// A POST, so that names and birth dates stay out of access logs.
export const searchPatients = (criteria: SearchCriteria, cursor?: string) =>
  api<Page<PatientSummary>>('/patients/search', {
    method: 'POST',
    body: { ...criteria, ...(cursor && { cursor }) },
  });

export const registerPatient = (patient: RegisterPatientRequest) =>
  api<PatientRecord>('/patients', { method: 'POST', body: patient });

export const fetchPatient = (id: string, signal?: AbortSignal) =>
  api<PatientRecord>(`/patients/${id}`, { signal });

export const fetchHistory = (id: string, cursor?: string) =>
  api<PatientHistoryResponse>(
    `/patients/${id}/history${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
  );

/** The groups that have an edit form. Each is saved through its own route and permission. */
export type EditableGroup = 'identity' | 'demographics';

export const updatePatient = (
  id: string,
  group: EditableGroup,
  change: UpdatePatientIdentityRequest | UpdatePatientDemographicsRequest,
) => api<PatientRecord>(`/patients/${id}/${group}`, { method: 'PATCH', body: change });

/** The patients the API thinks this may be, when it refused to register a second one. */
export function possibleDuplicates(error: unknown): string[] | undefined {
  if (!(error instanceof ApiError) || error.code !== 'possible-duplicate') return undefined;
  return (error.problem as PossibleDuplicateProblem | undefined)?.patientIds ?? [];
}

export const patientKey = (id: string) => ['patient', id] as const;
export const historyKey = (id: string) => ['patient', id, 'history'] as const;
