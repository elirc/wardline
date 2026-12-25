import type { ScheduledAppointment } from '@wardline/contracts';
import { EmptyState, ErrorNotice, Loading, Notice, PageHeader } from '@wardline/ui';
import { Link, useLocation, useSearchParams } from 'react-router';
import { useClinic } from '../identity/clinic';
import { useCan } from '../identity/session';
import { useProviders, useSchedule } from './api';
import { dayToShow, longDate } from './dates';
import { AppointmentList, countOf, DateControls, LoadAgain, ZoneNote } from './parts';

export function NoClinic() {
  return (
    <>
      <PageHeader title="Schedule" />
      <Notice tone="warning">You work at no clinic, so there is no schedule to show.</Notice>
    </>
  );
}

/** One day at the chosen clinic, with a column for each provider. */
export function DaySchedulePage() {
  const { clinic } = useClinic();
  const can = useCan();
  const booked = (useLocation().state as { notice?: string } | null)?.notice === 'booked';
  const [params] = useSearchParams();
  const date = dayToShow(params.get('date'), clinic?.timeZone ?? 'UTC');
  const providers = useProviders(clinic?.id ?? '');
  const schedule = useSchedule({ clinicId: clinic?.id ?? '', from: date, to: date });
  if (!clinic) return <NoClinic />;

  const zone = schedule.data?.timeZone ?? clinic.timeZone;
  const items = schedule.data?.items ?? [];
  const listed = new Set(providers.data?.map((provider) => provider.id));
  // Somebody who can no longer be booked here may still have appointments on the day. The
  // schedule gives no name for them, and each still gets a column, so two days are not read as one.
  const unlisted = [
    ...new Set(items.map((item) => item.providerId).filter((id) => !listed.has(id))),
  ];
  const failure = providers.error ?? schedule.error;

  return (
    <>
      <PageHeader
        title={`Schedule for ${longDate(date)}`}
        actions={
          <>
            {can('appointment:book') && (
              <Link to={`/schedule/book?date=${date}`}>Book an appointment</Link>
            )}
            <Link to={`/schedule/week?date=${date}`}>Week view</Link>
          </>
        }
      />
      {booked && <Notice tone="success">The appointment is booked.</Notice>}
      <ZoneNote zone={zone} clinicName={clinic.name} />
      <DateControls date={date} step={1} zone={zone} to={(day) => `/schedule?date=${day}`} />
      {failure && (
        <ErrorNotice
          error={failure}
          onRetry={() => void Promise.all([providers.refetch(), schedule.refetch()])}
        />
      )}
      {!failure && (providers.isPending || schedule.isPending) && <Loading />}
      {providers.data && schedule.data && (
        <>
          <p role="status">
            {clinic.name}, {longDate(date)}: {countOf(items)}.
          </p>
          <LoadAgain busy={schedule.isFetching} onLoad={() => void schedule.refetch()} />
          {providers.data.length === 0 && unlisted.length === 0 && (
            <EmptyState title="Nobody can be booked at this clinic yet" />
          )}
          <div className="wl-columns">
            {providers.data.map((provider) => (
              <Column
                key={provider.id}
                name={provider.displayName}
                week={`/schedule/week?date=${date}&provider=${provider.id}`}
                items={items.filter((item) => item.providerId === provider.id)}
              />
            ))}
            {unlisted.map((id, index) => (
              <Column
                key={id}
                name={
                  unlisted.length === 1
                    ? 'Provider no longer listed'
                    : `Provider no longer listed (${index + 1} of ${unlisted.length})`
                }
                items={items.filter((item) => item.providerId === id)}
              />
            ))}
          </div>
        </>
      )}
    </>
  );
}

function Column({
  name,
  week,
  items,
}: {
  name: string;
  week?: string;
  items: ScheduledAppointment[];
}) {
  return (
    <section className="wl-column" aria-label={name}>
      <h2>{name}</h2>
      <AppointmentList items={items} label={`Appointments with ${name}`} />
      {week && (
        <Link to={week}>
          Week<span className="wl-hidden"> of {name}</span>
        </Link>
      )}
    </section>
  );
}
