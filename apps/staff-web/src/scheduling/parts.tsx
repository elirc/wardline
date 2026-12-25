import type { AppointmentStatus, ScheduledAppointment } from '@wardline/contracts';
import { addDays, localTimeAt, type LocalDate } from '@wardline/time';
import { Button, Form, Notice, TextField } from '@wardline/ui';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { browserZone, dayToShow } from './dates';

/** Always shown as words. Colour and a line through the name only repeat them. */
export const STATUS_LABELS: Record<AppointmentStatus, string> = {
  booked: 'Booked',
  confirmed: 'Confirmed',
  checked_in: 'Checked in',
  completed: 'Completed',
  cancelled: 'Cancelled',
  no_show: 'Did not attend',
};

/** Says whose clocks the times are on, when they are not this computer's. */
export function ZoneNote({ zone, clinicName }: { zone: string; clinicName: string }) {
  if (zone === browserZone()) return null;
  return (
    <Notice>
      Times are those at {clinicName} ({zone.replaceAll('_', ' ')}), not the time on this computer.
    </Notice>
  );
}

interface DateControlsProps {
  date: LocalDate;
  /** How far "previous" and "next" go, in days. */
  step: 1 | 7;
  zone: string;
  /** The address for a date, with whatever else the view keeps in it. */
  to: (date: LocalDate) => string;
}

export function DateControls({ date, step, zone, to }: DateControlsProps) {
  const navigate = useNavigate();
  const unit = step === 1 ? 'day' : 'week';
  return (
    <nav className="wl-date-controls" aria-label="Dates">
      <Link to={to(addDays(date, -step))}>Previous {unit}</Link>
      {/* Not "Today", which is the name of the first page. */}
      <Link to={to(dayToShow(null, zone))}>Current {unit}</Link>
      <Link to={to(addDays(date, step))}>Next {unit}</Link>
      {/* Starts again from the date that is shown, whenever that changes. */}
      <GoToDate key={date} date={date} onGo={(day) => void navigate(to(day))} />
    </nav>
  );
}

/**
 * Goes nowhere until the person says so, with Enter or the button. While a date is being
 * typed the field holds other dates on the way, and each would be a load of its own.
 */
function GoToDate({ date, onGo }: { date: LocalDate; onGo: (date: LocalDate) => void }) {
  const [typed, setTyped] = useState(date);
  // An emptied or half-filled field is not a date to go to.
  const go = () => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(typed) && typed !== date) onGo(typed);
  };
  return (
    <Form className="wl-date-controls" onSubmit={go}>
      <TextField
        label="Go to date"
        type="date"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
      />
      <Button type="submit" variant="secondary">
        Go
      </Button>
    </Form>
  );
}

/** The appointments of one provider on one day, in the order they start. */
export function AppointmentList({
  items,
  label,
}: {
  items: ScheduledAppointment[];
  label: string;
}) {
  if (items.length === 0) return <p className="wl-muted">No appointments</p>;
  return (
    <ol className="wl-appointments" aria-label={label}>
      {items.map((item) => (
        <li key={item.id} className={`wl-appointment wl-appointment-${item.status}`}>
          {/* Both ends on the clinic's clocks: the start as the API gives it, the end worked out. */}
          <strong>
            {item.localTime} to {localTimeAt(new Date(item.endsAt), item.timeZone)}
          </strong>
          <Link to={`/patients/${item.patient.id}`}>{item.patient.name}</Link>
          <span>
            {item.patient.recordNumber}, {item.type.name}
          </span>
          <span className="wl-status">{STATUS_LABELS[item.status]}</span>
          <Link to={`/schedule/appointments/${item.id}`}>
            Open
            <span className="wl-hidden">
              {' '}
              the appointment of {item.patient.name} at {item.localTime}
            </span>
          </Link>
        </li>
      ))}
    </ol>
  );
}

/** Reads the days again, for somebody who wants to see what changed since they opened them. */
export function LoadAgain({ busy, onLoad }: { busy: boolean; onLoad: () => void }) {
  return (
    <Button variant="secondary" busy={busy} onClick={onLoad}>
      Load again
    </Button>
  );
}

/** "3 appointments", for the line that is read out when the dates change. */
export const countOf = (items: ScheduledAppointment[]) => {
  const kept = items.filter((item) => item.status !== 'cancelled').length;
  const cancelled = items.length - kept;
  return `${kept === 1 ? '1 appointment' : `${kept} appointments`}${cancelled ? `, and ${cancelled} cancelled` : ''}`;
};
