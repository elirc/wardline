import { useQuery } from '@tanstack/react-query';
import type { PatientFieldGroup, PatientRecord } from '@wardline/contracts';
import { ApiError, ErrorNotice, Loading, Notice, ON_REQUEST_ONLY, PageHeader } from '@wardline/ui';
import type { ReactNode } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { useCan } from '../identity/session';
import { fetchPatient, patientKey, type EditableGroup } from './api';
import {
  EDIT_PERMISSION,
  formatDate,
  GROUP_LABELS,
  GROUPS,
  languageName,
  SEX_LABELS,
} from './fields';

const NOTICES = { registered: 'The patient is registered.', saved: 'The changes are saved.' };

/** A value, or the words for a field that is allowed to be seen and has nothing in it. */
const shown = (value: string | null | undefined) =>
  value ? value : <span className="wl-muted">Not recorded</span>;

type Rows = [label: string, value: ReactNode][];

/**
 * What each field group shows. A group without an entry has no screen yet and is left out,
 * unless the API withholds it: that is always said.
 */
const SECTIONS: Partial<Record<PatientFieldGroup, (record: PatientRecord) => Rows | undefined>> = {
  identity: ({ identity }) =>
    identity && [
      ['Given name', shown(identity.givenName)],
      ['Family name', shown(identity.familyName)],
      ['Preferred name', shown(identity.preferredName)],
      ['Date of birth', formatDate(identity.dateOfBirth)],
      ['Record number', identity.recordNumber],
    ],
  demographics: ({ demographics }) =>
    demographics && [
      ['Sex', SEX_LABELS[demographics.sex]],
      ['Preferred language', languageName(demographics.language)],
    ],
};
const EDITABLE = Object.keys(EDIT_PERMISSION) as PatientFieldGroup[];

export function usePatient(id: string) {
  return useQuery({
    queryKey: patientKey(id),
    queryFn: ({ signal }) => fetchPatient(id, signal),
    ...ON_REQUEST_ONLY,
  });
}

/** For a patient that cannot be opened: loading, refused or not there. */
export function PatientUnavailable({ patient }: { patient: ReturnType<typeof usePatient> }) {
  const missing = patient.error instanceof ApiError && patient.error.status === 404;
  return (
    <>
      <PageHeader title="Patient" />
      {patient.isPending && <Loading />}
      {missing && (
        <Notice tone="warning">There is no patient at this address that you can open.</Notice>
      )}
      {patient.isError && !missing && (
        <ErrorNotice error={patient.error} onRetry={() => void patient.refetch()} />
      )}
    </>
  );
}

export const nameOf = ({ identity }: PatientRecord) =>
  identity ? `${identity.givenName} ${identity.familyName}` : 'Patient';

export function PatientPage() {
  const { id = '' } = useParams();
  const can = useCan();
  const patient = usePatient(id);
  const notice = (useLocation().state as { notice?: keyof typeof NOTICES } | null)?.notice;
  if (!patient.data) return <PatientUnavailable patient={patient} />;
  const record = patient.data;

  return (
    <>
      {/* The tab and the browser's history say "Patient", not who. */}
      <PageHeader
        title={nameOf(record)}
        tabTitle="Patient"
        actions={
          <>
            {/* The ID goes along, and nothing else about the patient. */}
            {can('appointment:book') && record.status === 'active' && (
              <Link to={`/schedule/book?patient=${id}`}>Book an appointment</Link>
            )}
            {can('patient.history:read') && (
              <Link to={`/patients/${id}/history`}>History of changes</Link>
            )}
          </>
        }
      />
      {notice && <Notice tone="success">{NOTICES[notice]}</Notice>}
      <p>
        {record.status === 'inactive' && <strong>Inactive. </strong>}
        Registered at {record.clinics.map((clinic) => clinic.name).join(', ')}.
      </p>
      {GROUPS.map((group) => {
        const withheld = record.withheld.includes(group);
        const rows = SECTIONS[group]?.(record);
        if (!withheld && !rows) return null;
        const label = GROUP_LABELS[group];
        const editable =
          rows && EDITABLE.includes(group) && can(EDIT_PERMISSION[group as EditableGroup]);
        return (
          <section key={group} className="wl-section" aria-labelledby={`group-${group}`}>
            <h2 id={`group-${group}`}>{label}</h2>
            {rows ? (
              <dl className="wl-facts">
                {rows.map(([name, value]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <Withheld />
            )}
            {editable && (
              <Link to={`/patients/${id}/edit/${group}`}>Change {label.toLowerCase()}</Link>
            )}
          </section>
        );
      })}
    </>
  );
}

/**
 * Not the same as empty. The API withholds by role and not by content, so this must not hint
 * at whether anything is recorded.
 */
export function Withheld() {
  return (
    <p className="wl-withheld">
      Your role does not include this part of the record. This does not mean that it is empty.
    </p>
  );
}
