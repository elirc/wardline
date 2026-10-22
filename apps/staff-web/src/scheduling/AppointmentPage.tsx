import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  schedulingProblem,
  type Appointment,
  type CancelAppointment,
  type RescheduleAppointment,
  type Slot,
} from '@wardline/contracts';
import { localTimeAt } from '@wardline/time';
import {
  api,
  ApiError,
  Button,
  ErrorNotice,
  Form,
  Loading,
  Notice,
  PageHeader,
  TextField,
} from '@wardline/ui';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useClinic } from '../identity/clinic';
import { useCan } from '../identity/session';
import { slotGone, useProviders } from './api';
import { longDate } from './dates';
import { STATUS_LABELS, ZoneNote } from './parts';
import { SlotPicker } from './SlotPicker';

const appointmentKey = (id: string) => ['appointment', id] as const;
const post = (id: string, step: string, body?: object) =>
  api<Appointment>(`/appointments/${id}/${step}`, { method: 'POST', body });

const DONE = {
  moved: 'The appointment is moved. The earlier one is cancelled.',
  confirmed: 'The appointment is confirmed.',
  cancelled: 'The appointment is cancelled.',
  'no-show': 'Recorded: the patient did not attend.',
};
/** Refusals that mean the page is out of date. It is read again, and the person told. */
const OUTDATED: Record<string, string> = {
  [schedulingProblem.versionConflict]:
    'Somebody else changed this appointment first, so nothing was done. This page now shows it as it is. Check it, and try again if it still applies.',
  [schedulingProblem.invalidTransition]:
    'This appointment can no longer be changed in that way: it has started, or its status has changed. Nothing was done, and this page now shows it as it is.',
  [schedulingProblem.notStartedYet]:
    'A patient can be recorded as not attending only after the appointment has started. Nothing was done.',
};

export function AppointmentPage() {
  const { id = '' } = useParams();
  const appointment = useQuery({
    queryKey: appointmentKey(id),
    queryFn: () => api<Appointment>(`/appointments/${id}`),
    // Read when somebody opens it, like every page about a patient.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (appointment.data) return <Details key={id} appointment={appointment.data} />;
  const missing = appointment.error instanceof ApiError && appointment.error.status === 404;
  return (
    <>
      <PageHeader title="Appointment" />
      {appointment.isPending && <Loading />}
      {missing && (
        <Notice tone="warning">There is no appointment at this address that you can open.</Notice>
      )}
      {appointment.isError && !missing && (
        <ErrorNotice error={appointment.error} onRetry={() => void appointment.refetch()} />
      )}
    </>
  );
}

function Details({ appointment }: { appointment: Appointment }) {
  const { id, status, timeZone } = appointment;
  const can = useCan();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { clinics } = useClinic();
  const providers = useProviders(appointment.clinicId);
  // What was just done: here, or on the appointment that this one replaced.
  const [did, setDid] = useState<keyof typeof DONE>();
  const moved = (useLocation().state as { notice?: 'moved' } | null)?.notice;
  const done = did ?? moved;
  const clinic = clinics.find((candidate) => candidate.id === appointment.clinicId);
  const provider = providers.data?.find((candidate) => candidate.id === appointment.providerId);

  const [panel, setPanel] = useState<'move' | 'cancel'>();
  const [slot, setSlot] = useState<Slot>();
  const [gone, setGone] = useState(false);
  const [reason, setReason] = useState('');
  const [noReason, setNoReason] = useState<{ message: string }>();
  // Why the last change was refused, in words, or the error itself when there are none.
  const [refusal, setRefusal] = useState<string | Error>();
  const refusalNotice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (typeof refusal === 'string') refusalNotice.current?.focus();
  }, [refusal]);

  const change = useMutation({
    mutationFn: ({ step, body }: { step: keyof typeof DONE | 'reschedule'; body?: object }) =>
      post(id, step === 'cancelled' ? 'cancel' : step === 'confirmed' ? 'confirm' : step, body),
    onMutate: () => setRefusal(undefined),
    onSuccess: (answer, { step }) => {
      void client.invalidateQueries({ queryKey: ['schedule'] });
      setPanel(undefined);
      if (step !== 'reschedule') {
        client.setQueryData(appointmentKey(id), answer);
        return setDid(step);
      }
      // The answer is the new appointment. This one is cancelled now.
      client.setQueryData(appointmentKey(answer.id), answer);
      void client.invalidateQueries({ queryKey: appointmentKey(id) });
      void navigate(`/schedule/appointments/${answer.id}`, { state: { notice: 'moved' } });
    },
    onError: async (error) => {
      if (slotGone(error)) {
        setSlot(undefined);
        setGone(true);
        return void client.invalidateQueries({ queryKey: ['slots'] });
      }
      const words = error instanceof ApiError ? OUTDATED[error.code] : undefined;
      if (words) await client.refetchQueries({ queryKey: appointmentKey(id) });
      setRefusal(words ?? error);
    },
  });

  // Whether it has started is the clinic's business as much as ours: the API decides, and this
  // only keeps buttons away that it would refuse.
  const started = Date.parse(appointment.startsAt) <= Date.now();
  const open = status === 'booked' || status === 'confirmed';
  const busy = change.isPending;
  const cancel = () => {
    const text = reason.trim();
    if (!text) return setNoReason({ message: 'Say why, in a few words' });
    setNoReason(undefined);
    const body: CancelAppointment = { version: appointment.version, reason: text };
    change.mutate({ step: 'cancelled', body });
  };
  const move = (to: Slot) => {
    const body: RescheduleAppointment = {
      version: appointment.version,
      providerId: to.providerId,
      startsAt: to.startsAt,
    };
    change.mutate({ step: 'reschedule', body });
  };

  return (
    <>
      <PageHeader
        title="Appointment"
        actions={<Link to={`/schedule?date=${appointment.localDate}`}>Schedule of that day</Link>}
      />
      {done && !refusal && <Notice tone="success">{DONE[done]}</Notice>}
      <div tabIndex={-1} ref={refusalNotice}>
        {typeof refusal === 'string' && <Notice tone="warning">{refusal}</Notice>}
      </div>
      {refusal instanceof Error && !busy && <ErrorNotice error={refusal} />}
      <ZoneNote zone={timeZone} clinicName={clinic?.name ?? 'the clinic'} />
      <dl className="wl-facts">
        <div>
          <dt>Patient</dt>
          <dd>
            <Link to={`/patients/${appointment.patient.id}`}>{appointment.patient.name}</Link>,
            record {appointment.patient.recordNumber}
          </dd>
        </div>
        <div>
          <dt>Appointment type</dt>
          <dd>
            {appointment.type.name}, {appointment.type.minutes} minutes
          </dd>
        </div>
        <div>
          <dt>When</dt>
          <dd>
            {longDate(appointment.localDate)}, {appointment.localTime} to{' '}
            {localTimeAt(new Date(appointment.endsAt), timeZone)}
          </dd>
        </div>
        <div>
          <dt>With</dt>
          <dd>
            {provider?.displayName ?? 'A provider'}
            {clinic && `, at ${clinic.name}`}
          </dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            {STATUS_LABELS[status]}
            {appointment.cancelledReason && `. Reason: ${appointment.cancelledReason}`}
          </dd>
        </div>
      </dl>
      {appointment.rescheduledFromId && (
        <p>
          This appointment replaced{' '}
          <Link to={`/schedule/appointments/${appointment.rescheduledFromId}`}>an earlier one</Link>
          , which was moved.
        </p>
      )}

      <section className="wl-section" aria-labelledby="appointment-changes">
        <h2 id="appointment-changes">Changes</h2>
        {!open && (
          <p>Nothing can be changed: this appointment is {STATUS_LABELS[status].toLowerCase()}.</p>
        )}
        {open && started && (
          <>
            <p>
              This appointment has already started, so it can no longer be moved or cancelled. What
              is left is to check the patient in, or to record that they did not attend.
            </p>
            {can('appointment:check-in') && (
              <Button
                variant="secondary"
                busy={busy}
                onClick={() => change.mutate({ step: 'no-show' })}
              >
                Record as not attended
              </Button>
            )}
          </>
        )}
        {open && !started && (
          <div className="wl-actions">
            {status === 'booked' && can('appointment:book') && (
              <Button busy={busy} onClick={() => change.mutate({ step: 'confirmed' })}>
                Confirm
              </Button>
            )}
            {can('appointment:reschedule') && (
              <Button
                variant="secondary"
                aria-expanded={panel === 'move'}
                onClick={() => setPanel('move')}
              >
                Move
              </Button>
            )}
            {can('appointment:cancel') && (
              <Button
                variant="secondary"
                aria-expanded={panel === 'cancel'}
                onClick={() => setPanel('cancel')}
              >
                Cancel the appointment
              </Button>
            )}
          </div>
        )}
        {open && !started && panel === 'move' && (
          <section aria-labelledby="appointment-move">
            <h3 id="appointment-move">Move to another time</h3>
            <p>The type and the clinic stay. The new appointment waits to be confirmed again.</p>
            <SlotPicker
              clinic={{ id: appointment.clinicId, timeZone }}
              typeId={appointment.type.id}
              start={{ date: appointment.localDate, providerId: appointment.providerId }}
              chosen={slot}
              onChoose={(chosen) => {
                setSlot(chosen);
                setGone(false);
              }}
              gone={gone}
            />
            {slot && (
              <>
                <p>
                  Move to {longDate(slot.localDate)} at {slot.localTime}. Nothing is moved until you
                  confirm here.
                </p>
                <Button busy={busy} onClick={() => move(slot)}>
                  Move the appointment
                </Button>
              </>
            )}
          </section>
        )}
        {open && !started && panel === 'cancel' && (
          <Form
            className="wl-form"
            onSubmit={cancel}
            error={noReason}
            aria-label="Cancel the appointment"
          >
            <TextField
              label="Reason for cancelling"
              hint="For colleagues. Not shown on the schedule."
              maxLength={200}
              error={noReason?.message}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
            <div className="wl-actions">
              <Button type="submit" busy={busy}>
                Cancel it now
              </Button>
              <Button variant="secondary" onClick={() => setPanel(undefined)}>
                Keep the appointment
              </Button>
            </div>
          </Form>
        )}
      </section>
    </>
  );
}
