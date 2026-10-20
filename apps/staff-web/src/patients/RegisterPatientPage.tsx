import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { registerPatientRequest, type RegisterPatientRequest } from '@wardline/contracts';
import {
  Button,
  ErrorNotice,
  Form,
  Loading,
  Notice,
  ON_REQUEST_ONLY,
  PageHeader,
  SelectField,
} from '@wardline/ui';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useClinic } from '../identity/clinic';
import { patientKey, possibleDuplicates, registerPatient, searchPatients } from './api';
import {
  DemographicsFields,
  formatDate,
  IdentityFields,
  problemsFrom,
  problemsIn,
  type Problems,
  type Values,
} from './fields';

export function RegisterPatientPage() {
  const { clinics, clinic } = useClinic();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [values, setValues] = useState<Values>({ clinicId: clinic?.id ?? '' });
  const [problems, setProblems] = useState<Problems>();
  // Kept apart from the error, which is gone as soon as the person answers.
  const [duplicates, setDuplicates] = useState<string[]>();
  const register = useMutation({
    mutationFn: registerPatient,
    onError: (error) => setDuplicates(possibleDuplicates(error) ?? duplicates),
    onSuccess: (record) => {
      client.setQueryData(patientKey(record.id), record);
      void navigate(`/patients/${record.id}`, { state: { notice: 'registered' } });
    },
  });

  const filled = (): Record<string, string> =>
    Object.fromEntries(
      Object.entries(values)
        .map(([name, value]) => [name, value.trim()])
        .filter(([, value]) => value),
    );
  const send = (confirmNew?: true) => {
    const checked = registerPatientRequest.safeParse({
      ...filled(),
      ...(confirmNew && { confirmNew }),
    });
    setProblems(
      checked.success ? undefined : problemsIn(checked.error.issues.map((issue) => issue.path[0]!)),
    );
    if (checked.success) register.mutate(checked.data);
  };
  const failure = problems ? undefined : (register.error ?? undefined);
  const refused = problemsFrom(failure);

  if (duplicates) {
    return (
      <PossibleDuplicates
        patient={register.variables!}
        ids={duplicates}
        busy={register.isPending}
        error={possibleDuplicates(failure) ? undefined : failure}
        onConfirm={() => send(true)}
        onBack={() => {
          setDuplicates(undefined);
          register.reset();
        }}
      />
    );
  }
  return (
    <>
      <PageHeader title="Register a patient" />
      <Form className="wl-form" onSubmit={() => send()} error={problems ?? failure}>
        {failure && !refused && !register.isPending && <ErrorNotice error={failure} />}
        <SelectField
          label="Clinic to register at"
          value={values.clinicId}
          error={(problems ?? refused)?.clinicId}
          onChange={(event) => setValues({ ...values, clinicId: event.target.value })}
        >
          {clinics.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </SelectField>
        <IdentityFields
          values={values}
          problems={problems ?? refused}
          onChange={(name, value) => setValues({ ...values, [name]: value })}
        />
        <DemographicsFields
          values={values}
          problems={problems ?? refused}
          onChange={(name, value) => setValues({ ...values, [name]: value })}
        />
        <div className="wl-actions">
          <Button type="submit" busy={register.isPending}>
            Register
          </Button>
          <Link to="/patients">Cancel</Link>
        </div>
      </Form>
    </>
  );
}

interface PossibleDuplicatesProps {
  patient: RegisterPatientRequest;
  ids: string[];
  busy: boolean;
  /** Why registering anyway did not work. */
  error?: unknown;
  onConfirm: () => void;
  onBack: () => void;
}

/** The step between "this may be somebody we know" and registering them anyway. */
function PossibleDuplicates(props: PossibleDuplicatesProps) {
  const { patient, ids, busy, error, onConfirm, onBack } = props;
  const name = `${patient.givenName} ${patient.familyName}`;
  // The refusal carries IDs only. Search shows the same few facts to everyone who may register.
  const matches = useQuery({
    queryKey: ['patients', 'duplicates', ids],
    queryFn: () => searchPatients({ query: name, dateOfBirth: patient.dateOfBirth }),
    select: (page) => page.items.filter((item) => ids.includes(item.id)),
    ...ON_REQUEST_ONLY,
  });
  // Search answers 25 at most, and can refuse a name that registration accepts.
  const hidden = matches.data ? ids.length - matches.data.length : 0;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <>
      <title>Possible duplicate · Wardline</title>
      <h1 tabIndex={-1} ref={heading}>
        This patient may already be registered
      </h1>
      <Notice tone="warning">
        <p>
          Somebody called {name}, born {formatDate(patient.dateOfBirth)}, is already registered.
          Nothing has been saved yet.
        </p>
      </Notice>
      {matches.isPending && <Loading label="Looking them up" />}
      {matches.isError && (
        <ErrorNotice error={matches.error} onRetry={() => void matches.refetch()} />
      )}
      {matches.data && matches.data.length > 0 && (
        <ul aria-label="Already registered">
          {matches.data.map((match) => (
            <li key={match.id}>
              <Link to={`/patients/${match.id}`}>
                {match.name}, record {match.recordNumber}
              </Link>
              {match.clinicNames.length > 0 && `, at ${match.clinicNames.join(', ')}`}
            </li>
          ))}
        </ul>
      )}
      {hidden > 0 && (
        <p>
          {hidden === ids.length ? '' : 'A further '}
          {hidden === 1 ? '1 possible match' : `${hidden} possible matches`} cannot be shown here.
          Search for the patient before you register a new one.
        </p>
      )}
      {error !== undefined && !busy && <ErrorNotice error={error} />}
      <p>Open a record to use it. Register a new patient only if this is a different person.</p>
      <div className="wl-actions">
        <Button variant="secondary" onClick={onBack}>
          Go back to the form
        </Button>
        <Button busy={busy} onClick={onConfirm}>
          Register as a new patient
        </Button>
      </div>
    </>
  );
}
