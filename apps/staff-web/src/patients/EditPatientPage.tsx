import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  updatePatientDemographicsRequest,
  updatePatientIdentityRequest,
  type PatientRecord,
} from '@wardline/contracts';
import { ApiError, Button, ErrorNotice, Form, Notice, PageHeader } from '@wardline/ui';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useCan } from '../identity/session';
import { fetchPatient, patientKey, updatePatient, type EditableGroup } from './api';
import {
  DemographicsFields,
  EDIT_PERMISSION,
  GROUP_LABELS,
  formatDate,
  IdentityFields,
  languageName,
  problemsFrom,
  problemsIn,
  SEX_LABELS,
  type Problems,
  type Values,
} from './fields';
import { nameOf, PatientUnavailable, usePatient } from './PatientPage';

const SCHEMAS = {
  identity: updatePatientIdentityRequest,
  demographics: updatePatientDemographicsRequest,
};
const FIELD_LABELS: Record<string, string> = {
  givenName: 'Given name',
  familyName: 'Family name',
  preferredName: 'Preferred name',
  dateOfBirth: 'Date of birth',
  sex: 'Sex',
  language: 'Preferred language',
};

/** A value as the patient page words it, and not as the API holds it. */
function inWords(name: string, value: string | undefined): string {
  if (!value) return 'empty';
  if (name === 'dateOfBirth') return formatDate(value);
  if (name === 'sex') return (SEX_LABELS as Record<string, string>)[value] ?? value;
  if (name === 'language') return languageName(value);
  return `“${value}”`;
}

/** The fields of one group as the form holds them. Nothing recorded is an empty text. */
function valuesOf(record: PatientRecord, group: EditableGroup): Values {
  if (group === 'demographics') return { ...record.demographics };
  const { recordNumber: _fixed, ...identity } = record.identity!;
  return { ...identity, preferredName: identity.preferredName ?? '' };
}

export function EditPatientPage() {
  const { id = '', group = '' } = useParams();
  const can = useCan();
  const patient = usePatient(id);
  if (!patient.data) return <PatientUnavailable patient={patient} />;
  const editable = group in EDIT_PERMISSION && group in patient.data;
  if (!editable || !can(EDIT_PERMISSION[group as EditableGroup])) {
    return (
      <>
        <PageHeader title="Patient" />
        <Notice tone="warning">Your role cannot change this part of the record.</Notice>
        <p>
          <Link to={`/patients/${id}`}>Back to the patient</Link>
        </p>
      </>
    );
  }
  return <EditForm record={patient.data} group={group as EditableGroup} />;
}

function EditForm({ record, group }: { record: PatientRecord; group: EditableGroup }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  // The record as the person last saw it. Their changes are measured against this, and its
  // version goes with the save, however often the page loads the record again behind them.
  const [seen, setSeen] = useState(record);
  const [values, setValues] = useState(() => valuesOf(record, group));
  const [problems, setProblems] = useState<Problems>();
  // After a save that was refused as outdated: the fields of this form that somebody else
  // changed, with what they hold now. Or 'unread', when the record could not be read again.
  const [overtaken, setOvertaken] = useState<Values | 'unread'>();
  const [unchanged, setUnchanged] = useState(false);
  const back = `/patients/${record.id}`;

  const save = useMutation({
    mutationFn: (change: Values) =>
      updatePatient(record.id, group, { ...change, version: seen.version } as never),
    onSuccess: async () => {
      // Not the answer itself, which holds only the group that was changed.
      await client.invalidateQueries({ queryKey: patientKey(record.id) });
      void client.invalidateQueries({ queryKey: ['patients', 'search'] });
      void navigate(back, { state: { notice: 'saved' } });
    },
    onError: async (error) => {
      if (!(error instanceof ApiError) || error.code !== 'outdated-version') return;
      const latest = await client
        .fetchQuery({
          queryKey: patientKey(record.id),
          queryFn: () => fetchPatient(record.id),
          staleTime: 0,
        })
        .catch(() => undefined);
      // The form stays as it is. The next save asks again, and reads again.
      if (!latest) return setOvertaken('unread');
      const [before, now] = [valuesOf(seen, group), valuesOf(latest, group)];
      setOvertaken(
        Object.fromEntries(Object.entries(now).filter(([name, value]) => before[name] !== value)),
      );
      // Fields the person left alone take the new value. Only what both changed is theirs to settle.
      setValues((typed) =>
        Object.fromEntries(
          Object.entries(typed).map(([name, value]) => [
            name,
            value === before[name] ? (now[name] ?? '') : value,
          ]),
        ),
      );
      setSeen(latest);
    },
  });

  const submit = () => {
    const before = valuesOf(seen, group);
    const change = Object.fromEntries(
      Object.entries(values)
        .map(([name, value]) => [name, value.trim()] as const)
        .filter(([name, value]) => value !== before[name])
        // Only a preferred name can be taken away. The others are refused when empty.
        .map(([name, value]) => [name, name === 'preferredName' && !value ? null : value]),
    );
    const nothing = Object.keys(change).length === 0;
    setUnchanged(nothing);
    if (nothing) return setProblems(undefined);
    const checked = SCHEMAS[group].safeParse({ ...change, version: seen.version });
    setProblems(
      checked.success ? undefined : problemsIn(checked.error.issues.map((issue) => issue.path[0]!)),
    );
    if (checked.success) save.mutate(change as Values);
  };
  const failure = problems ? undefined : (save.error ?? undefined);
  const outdated = failure instanceof ApiError && failure.code === 'outdated-version';
  const refused = problemsFrom(failure);
  const fields = {
    values,
    problems: problems ?? refused,
    onChange: (name: string, value: string) => setValues({ ...values, [name]: value }),
  };

  return (
    <>
      <PageHeader
        title={`Change ${GROUP_LABELS[group].toLowerCase()}`}
        tabTitle="Change a patient"
      />
      <p>For {nameOf(seen)}.</p>
      <Form className="wl-form" onSubmit={submit} error={problems ?? failure}>
        {outdated && overtaken && !save.isPending && (
          <Notice tone="warning">
            <p>
              Somebody else changed this record while you had it open. Your changes are not saved
              yet.
            </p>
            {overtaken === 'unread' ? (
              <p>
                The record could not be read again, so this form may not show their changes. What
                you entered is still here. Try saving once more.
              </p>
            ) : Object.keys(overtaken).length === 0 ? (
              <p>
                They changed another part of the record, and nothing on this form. Check what you
                entered, then save again or cancel.
              </p>
            ) : (
              <>
                <ul aria-label="Changed by somebody else">
                  {Object.entries(overtaken).map(([name, value]) => (
                    <li key={name}>
                      {FIELD_LABELS[name]} is now {inWords(name, value)}
                    </li>
                  ))}
                </ul>
                <p>
                  The form now holds their changes and yours. Check it, then save again or cancel.
                </p>
              </>
            )}
          </Notice>
        )}
        {failure && !outdated && !refused && !save.isPending && <ErrorNotice error={failure} />}
        {unchanged && <Notice>Nothing has been changed, so there is nothing to save.</Notice>}
        {group === 'identity' ? <IdentityFields {...fields} /> : <DemographicsFields {...fields} />}
        <div className="wl-actions">
          <Button type="submit" busy={save.isPending}>
            Save
          </Button>
          <Link to={back}>Cancel</Link>
        </div>
      </Form>
    </>
  );
}
