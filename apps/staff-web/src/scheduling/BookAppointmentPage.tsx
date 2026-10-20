import { useMutation, useQuery } from '@tanstack/react-query';
import type { PatientSummary, Slot } from '@wardline/contracts';
import { addDays } from '@wardline/time';
import {
  Button,
  EmptyState,
  ErrorNotice,
  Form,
  Loading,
  Notice,
  PageHeader,
  SelectField,
  TextField,
} from '@wardline/ui';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useClinic } from '../identity/clinic';
import { useCan } from '../identity/session';
import { searchPatients, type SearchCriteria } from '../patients/api';
import { formatDate } from '../patients/fields';
import { bookAppointment, slotGone, useAppointmentTypes, useProviders, useSlots } from './api';
import { dayToShow, longDate } from './dates';
import { NoClinic } from './DaySchedulePage';
import { ZoneNote } from './parts';

/** How many days of slots are shown at a time. */
const DAYS = 7;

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
  const [params] = useSearchParams();
  const today = dayToShow(null, clinic.timeZone);
  const [patient, setPatient] = useState<PatientSummary>();
  const [typeId, setTypeId] = useState('');
  const [providerId, setProviderId] = useState('');
  const [from, setFrom] = useState(() => {
    const asked = dayToShow(params.get('date'), clinic.timeZone);
    return asked < today ? today : asked;
  });
  const [slot, setSlot] = useState<Slot>();
  const key = useRef('');
  // Set when the chosen slot went to somebody else, until another one is chosen.
  const [gone, setGone] = useState(false);
  const goneNotice = useRef<HTMLDivElement>(null);

  const types = useAppointmentTypes();
  const providers = useProviders(clinic.id);
  const slots = useSlots({
    clinicId: clinic.id,
    typeId,
    providerId: providerId || undefined,
    from,
    to: addDays(from, DAYS - 1),
  });
  const zone = slots.data?.timeZone ?? clinic.timeZone;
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
      // The patient and the type stay. Only the slot is gone, and the list is read again.
      setSlot(undefined);
      setGone(true);
      void slots.refetch();
    },
  });
  useEffect(() => {
    if (gone) goneNotice.current?.focus();
  }, [gone]);

  /** Anything that changes which slots are on offer drops the one that was chosen. */
  const narrow = (change: () => void) => {
    change();
    setSlot(undefined);
    setGone(false);
    book.reset();
  };
  const choose = (chosen: Slot) => {
    // A new key for a new slot. A second try for the same slot repeats the key.
    key.current = newKey();
    setSlot(chosen);
    setGone(false);
    book.reset();
  };
  const days = [...new Set(slots.data?.items.map((item) => item.localDate))];
  const failure = book.error && !slotGone(book.error) ? book.error : undefined;

  return (
    <>
      <PageHeader
        title="Book an appointment"
        actions={<Link to={`/schedule?date=${from}`}>Back to the schedule</Link>}
      />
      <p>At {clinic.name}. Nothing is booked until you confirm at the end.</p>
      <ZoneNote zone={zone} clinicName={clinic.name} />

      <section className="wl-section" aria-labelledby="book-patient">
        <h2 id="book-patient">1. Patient</h2>
        <PatientStep patient={patient} onChoose={setPatient} />
      </section>

      <section className="wl-section" aria-labelledby="book-type">
        <h2 id="book-type">2. Appointment</h2>
        {(types.error ?? providers.error) && (
          <ErrorNotice
            error={types.error ?? providers.error}
            onRetry={() => void Promise.all([types.refetch(), providers.refetch()])}
          />
        )}
        <div className="wl-form wl-form-row">
          <SelectField
            label="Appointment type"
            value={typeId}
            onChange={(event) => narrow(() => setTypeId(event.target.value))}
          >
            <option value="">Choose</option>
            {types.data?.map(({ id, name, minutes }) => (
              <option key={id} value={id}>
                {name}, {minutes} minutes
              </option>
            ))}
          </SelectField>
          <SelectField
            label="Provider"
            value={providerId}
            onChange={(event) => narrow(() => setProviderId(event.target.value))}
          >
            <option value="">Any provider</option>
            {providers.data?.map(({ id, displayName }) => (
              <option key={id} value={id}>
                {displayName}
              </option>
            ))}
          </SelectField>
          <TextField
            label="From date"
            type="date"
            min={today}
            value={from}
            onChange={(event) => {
              const typed = event.target.value;
              // Slots in the past are never offered.
              if (typed) narrow(() => setFrom(typed < today ? today : typed));
            }}
          />
        </div>
      </section>

      <section className="wl-section" aria-labelledby="book-slot">
        <h2 id="book-slot">3. Time</h2>
        <div tabIndex={-1} ref={goneNotice}>
          {gone && (
            <Notice tone="warning">
              <p>
                That time has just gone to somebody else, so nothing is booked. These are the times
                that are free now. The patient and the appointment type are kept.
              </p>
            </Notice>
          )}
        </div>
        {!type && <p className="wl-muted">Choose an appointment type to see the free times.</p>}
        {type && slots.isFetching && <Loading label="Looking for free times" />}
        {type && slots.isError && !slots.isFetching && (
          <ErrorNotice error={slots.error} onRetry={() => void slots.refetch()} />
        )}
        {type && slots.data && !slots.isFetching && (
          <>
            <p role="status">
              {longDate(from, false)} to {longDate(addDays(from, DAYS - 1))}:{' '}
              {slots.data.items.length === 1
                ? '1 free time'
                : `${slots.data.items.length} free times`}
              .
            </p>
            {days.length === 0 && <EmptyState title="No free times in these seven days" />}
            {days.map((day) => (
              <div key={day} role="group" aria-label={longDate(day)}>
                <h3>{longDate(day)}</h3>
                <ul className="wl-slots">
                  {slots.data.items
                    .filter((item) => item.localDate === day)
                    .map((item) => (
                      <li key={`${item.providerId} ${item.startsAt}`}>
                        <button
                          type="button"
                          className="wl-slot"
                          aria-pressed={
                            slot?.startsAt === item.startsAt && slot.providerId === item.providerId
                          }
                          onClick={() => choose(item)}
                        >
                          {item.localTime}, {nameOf(item.providerId)}
                          {item.placesLeft > 1 && `, ${item.placesLeft} places left`}
                        </button>
                      </li>
                    ))}
                </ul>
              </div>
            ))}
            <div className="wl-actions">
              {from > today && (
                <Button
                  variant="secondary"
                  onClick={() =>
                    narrow(() =>
                      setFrom(addDays(from, -DAYS) < today ? today : addDays(from, -DAYS)),
                    )
                  }
                >
                  Earlier dates
                </Button>
              )}
              <Button
                variant="secondary"
                onClick={() => narrow(() => setFrom(addDays(from, DAYS)))}
              >
                Later dates
              </Button>
            </div>
          </>
        )}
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
          <p className="wl-muted">
            Still to choose:{' '}
            {[!patient && 'a patient', !type && 'an appointment type', !slot && 'a time']
              .filter(Boolean)
              .join(', ')}
            .
          </p>
        )}
      </section>
    </>
  );
}

interface PatientStepProps {
  patient: PatientSummary | undefined;
  onChoose: (patient: PatientSummary | undefined) => void;
}

function PatientStep({ patient, onChoose }: PatientStepProps) {
  const [typed, setTyped] = useState<SearchCriteria>({});
  const [criteria, setCriteria] = useState<SearchCriteria>();
  const [problem, setProblem] = useState<{ message: string }>();
  const found = useQuery({
    queryKey: ['patients', 'search-to-book', criteria],
    queryFn: () => searchPatients(criteria!),
    enabled: criteria !== undefined,
    // Each search is an entry on the audit trail, so only when somebody asks (D125).
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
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
