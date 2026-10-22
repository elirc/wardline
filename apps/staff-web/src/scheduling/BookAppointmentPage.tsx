import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PatientSummary, Slot } from '@wardline/contracts';
import {
  Button,
  ErrorNotice,
  Form,
  Loading,
  Notice,
  PageHeader,
  SelectField,
  TextField,
} from '@wardline/ui';
import { useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useClinic } from '../identity/clinic';
import { useCan } from '../identity/session';
import {
  fetchPatient,
  ON_REQUEST_ONLY,
  patientKey,
  searchPatients,
  type SearchCriteria,
} from '../patients/api';
import { formatDate } from '../patients/fields';
import { bookAppointment, slotGone, useAppointmentTypes, useProviders } from './api';
import { dayToShow, longDate } from './dates';
import { NoClinic } from './DaySchedulePage';
import { ZoneNote } from './parts';
import { SlotPicker } from './SlotPicker';

/** A fresh key for each slot that somebody tries to take. */
function newKey(): string {
  const random = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function BookAppointmentPage() {
  const { clinic } = useClinic();
  const can = useCan();
  if (!clinic) return <NoClinic />;
  if (!can('appointment:book')) {
    return (
      <>
        <PageHeader title="Book an appointment" />
        <Notice tone="warning">Your role cannot book appointments.</Notice>
      </>
    );
  }
  // Another clinic has other providers, hours and patients, so the booking starts again.
  return <Booking key={clinic.id} clinic={clinic} />;
}

interface Clinic {
  id: string;
  name: string;
  timeZone: string;
}

function Booking({ clinic }: { clinic: Clinic }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [params] = useSearchParams();
  const [picked, setPicked] = useState<Chosen>();
  // Somebody who came from a patient's page brings the patient along, by ID.
  const [asked, setAsked] = useState(params.get('patient'));
  const known = useQuery({
    queryKey: patientKey(asked ?? ''),
    queryFn: () => fetchPatient(asked!),
    enabled: asked !== null,
    ...ON_REQUEST_ONLY,
  });
  const brought = known.data?.identity && {
    id: known.data.id,
    name: `${known.data.identity.givenName} ${known.data.identity.familyName}`,
    recordNumber: known.data.identity.recordNumber,
    dateOfBirth: known.data.identity.dateOfBirth,
  };
  const patient = picked ?? (asked ? brought || undefined : undefined);
  const [typeId, setTypeId] = useState('');
  const [slot, setSlot] = useState<Slot>();
  const key = useRef('');
  // Set when the chosen time went to somebody else, until another one is chosen.
  const [gone, setGone] = useState(false);

  const types = useAppointmentTypes();
  const providers = useProviders(clinic.id);
  const type = types.data?.find((candidate) => candidate.id === typeId);
  const nameOf = (id: string) =>
    providers.data?.find((provider) => provider.id === id)?.displayName ?? 'A provider';

  const book = useMutation({
    mutationFn: (chosen: Slot) =>
      bookAppointment(
        {
          patientId: patient!.id,
          clinicId: clinic.id,
          providerId: chosen.providerId,
          typeId,
          startsAt: chosen.startsAt,
        },
        key.current,
      ),
    onSuccess: (_made, chosen) =>
      void navigate(`/schedule?date=${chosen.localDate}`, { state: { notice: 'booked' } }),
    onError: (error) => {
      if (!slotGone(error)) return;
      // The patient and the type stay. Only the time is gone, and the list is read again.
      setSlot(undefined);
      setGone(true);
      void client.invalidateQueries({ queryKey: ['slots'] });
    },
  });

  const choose = (chosen: Slot | undefined) => {
    // A new key for a new time. A second try for the same time repeats the key.
    key.current = newKey();
    setSlot(chosen);
    setGone(false);
    book.reset();
  };
  const failure = book.error && !slotGone(book.error) ? book.error : undefined;
  const missing = [!patient && 'a patient', !type && 'an appointment type', !slot && 'a time'];

  return (
    <>
      <PageHeader
        title="Book an appointment"
        actions={<Link to="/schedule">Back to the schedule</Link>}
      />
      <p>At {clinic.name}. Nothing is booked until you confirm at the end.</p>
      <ZoneNote zone={clinic.timeZone} clinicName={clinic.name} />

      <section className="wl-section" aria-labelledby="book-patient">
        <h2 id="book-patient">1. Patient</h2>
        {asked && known.isPending && <Loading />}
        {asked && known.isError && (
          <ErrorNotice error={known.error} onRetry={() => void known.refetch()} />
        )}
        {!(asked && known.isPending) && (
          <PatientStep
            patient={patient}
            onChoose={(chosen) => {
              setPicked(chosen);
              if (!chosen) setAsked(null);
            }}
          />
        )}
      </section>

      <section className="wl-section" aria-labelledby="book-type">
        <h2 id="book-type">2. Appointment</h2>
        {types.error && <ErrorNotice error={types.error} onRetry={() => void types.refetch()} />}
        <SelectField
          label="Appointment type"
          value={typeId}
          onChange={(event) => {
            setTypeId(event.target.value);
            choose(undefined);
          }}
        >
          <option value="">Choose</option>
          {types.data?.map(({ id, name, minutes }) => (
            <option key={id} value={id}>
              {name}, {minutes} minutes
            </option>
          ))}
        </SelectField>
      </section>

      <section className="wl-section" aria-labelledby="book-slot">
        <h2 id="book-slot">3. Time</h2>
        <SlotPicker
          clinic={clinic}
          typeId={typeId}
          start={{ date: dayToShow(params.get('date'), clinic.timeZone) }}
          chosen={slot}
          onChoose={choose}
          gone={gone}
        />
      </section>

      <section className="wl-section" aria-labelledby="book-confirm">
        <h2 id="book-confirm">4. Confirm</h2>
        {patient && type && slot ? (
          <>
            <p>
              {type.name} for {patient.name} (record {patient.recordNumber}) on{' '}
              {longDate(slot.localDate)} at {slot.localTime} with {nameOf(slot.providerId)}, at{' '}
              {clinic.name}.
            </p>
            {failure && !book.isPending && <ErrorNotice error={failure} />}
            <Button busy={book.isPending} onClick={() => book.mutate(slot)}>
              Book appointment
            </Button>
          </>
        ) : (
          <p className="wl-muted">Still to choose: {missing.filter(Boolean).join(', ')}.</p>
        )}
      </section>
    </>
  );
}

/** The few facts that say which patient it is. */
type Chosen = Pick<PatientSummary, 'id' | 'name' | 'recordNumber' | 'dateOfBirth'>;

interface PatientStepProps {
  patient: Chosen | undefined;
  onChoose: (patient: Chosen | undefined) => void;
}

function PatientStep({ patient, onChoose }: PatientStepProps) {
  const [typed, setTyped] = useState<SearchCriteria>({});
  const [criteria, setCriteria] = useState<SearchCriteria>();
  const [problem, setProblem] = useState<{ message: string }>();
  const found = useQuery({
    queryKey: ['patients', 'search-to-book', criteria],
    queryFn: () => searchPatients(criteria!),
    enabled: criteria !== undefined,
    ...ON_REQUEST_ONLY,
  });
  if (patient) {
    return (
      <>
        <p>
          <strong>{patient.name}</strong>, born {formatDate(patient.dateOfBirth)}, record{' '}
          {patient.recordNumber}
        </p>
        <Button variant="secondary" onClick={() => onChoose(undefined)}>
          Choose another patient
        </Button>
      </>
    );
  }
  const search = () => {
    const query = typed.query?.trim();
    const filled = {
      ...(query && { query }),
      ...(typed.dateOfBirth && { dateOfBirth: typed.dateOfBirth }),
    };
    if (!filled.dateOfBirth && (query ?? '').length < 2) {
      return setProblem({ message: 'Enter at least 2 letters of the name, or a date of birth' });
    }
    setProblem(undefined);
    setCriteria(filled);
    if (JSON.stringify(filled) === JSON.stringify(criteria)) void found.refetch();
  };
  return (
    <>
      <Form className="wl-form wl-form-row" role="search" onSubmit={search} error={problem}>
        <TextField
          label="Patient name"
          autoComplete="off"
          error={problem?.message}
          value={typed.query ?? ''}
          onChange={(event) => setTyped({ ...typed, query: event.target.value })}
        />
        <TextField
          label="Date of birth"
          type="date"
          autoComplete="off"
          value={typed.dateOfBirth ?? ''}
          onChange={(event) => setTyped({ ...typed, dateOfBirth: event.target.value })}
        />
        <div className="wl-actions">
          <Button type="submit" busy={found.isFetching}>
            Find patient
          </Button>
        </div>
      </Form>
      {found.isError && <ErrorNotice error={found.error} onRetry={() => void found.refetch()} />}
      {found.data?.items.length === 0 && (
        <p role="status">
          No patients found. Check the spelling, or{' '}
          <Link to="/patients/new">register a patient</Link>.
        </p>
      )}
      {found.data && found.data.items.length > 0 && (
        <ul className="wl-slots" aria-label="Patients found">
          {found.data.items.map((item) => (
            <li key={item.id}>
              <button type="button" className="wl-slot" onClick={() => onChoose(item)}>
                {item.name}, born {formatDate(item.dateOfBirth)}, record {item.recordNumber}
              </button>
            </li>
          ))}
          {found.data.nextCursor && (
            <li>There are more. Add the date of birth to narrow it down.</li>
          )}
        </ul>
      )}
    </>
  );
}
