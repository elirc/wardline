import { EmptyState, ErrorNotice, Loading, PageHeader, SelectField } from '@wardline/ui';
import { useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useClinic } from '../identity/clinic';
import { useProviders, useSchedule } from './api';
import { dayToShow, longDate, weekOf } from './dates';
import { NoClinic } from './DaySchedulePage';
import { AppointmentList, countOf, DateControls, LoadAgain, ZoneNote } from './parts';

/** One provider's week at the chosen clinic, Monday to Sunday on the clinic's calendar. */
export function WeekSchedulePage() {
  const { clinic } = useClinic();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const date = dayToShow(params.get('date'), clinic?.timeZone ?? 'UTC');
  const days = weekOf(date);
  const [monday, sunday] = [days[0]!, days[6]!];
  const providers = useProviders(clinic?.id ?? '');
  // The one in the address if they work here, otherwise the first by name.
  const asked = params.get('provider');
  const provider =
    providers.data?.find((candidate) => candidate.id === asked) ?? providers.data?.[0];
  // Not before the provider is known: without one, the answer would be everybody's week.
  const schedule = useSchedule(
    { clinicId: clinic?.id ?? '', from: monday, to: sunday, providerId: provider?.id },
    provider !== undefined,
  );
  const to = (day: string, who = provider?.id) =>
    `/schedule/week?date=${day}${who ? `&provider=${who}` : ''}`;
  const failure = providers.error ?? (provider ? schedule.error : null);
  // The address names the provider whose week is shown, also when the one it asked for does
  // not work at this clinic. A copied link then opens the same week for a colleague.
  const settled = provider && provider.id !== asked ? to(date, provider.id) : undefined;
  useEffect(() => {
    if (settled) void navigate(settled, { replace: true });
  }, [settled, navigate]);
  if (!clinic) return <NoClinic />;

  const zone = schedule.data?.timeZone ?? clinic.timeZone;
  const items = schedule.data?.items ?? [];

  return (
    <>
      <PageHeader
        title={`Week of ${longDate(monday)}`}
        actions={<Link to={`/schedule?date=${date}`}>Day view</Link>}
      />
      <ZoneNote zone={zone} clinicName={clinic.name} />
      <DateControls date={date} step={7} zone={zone} to={to} />
      {failure && (
        <ErrorNotice
          error={failure}
          onRetry={() => void Promise.all([providers.refetch(), schedule.refetch()])}
        />
      )}
      {providers.data?.length === 0 && (
        <EmptyState title="Nobody can be booked at this clinic yet" />
      )}
      {provider && (
        <SelectField
          label="Provider"
          value={provider.id}
          onChange={(event) => void navigate(to(date, event.target.value))}
        >
          {providers.data?.map(({ id, displayName }) => (
            <option key={id} value={id}>
              {displayName}
            </option>
          ))}
        </SelectField>
      )}
      {!failure && (providers.isPending || (provider && schedule.isPending)) && <Loading />}
      {provider && schedule.data && (
        <>
          <p role="status">
            {provider.displayName} at {clinic.name}, {longDate(monday, false)} to {longDate(sunday)}
            : {countOf(items)}.
          </p>
          <LoadAgain busy={schedule.isFetching} onLoad={() => void schedule.refetch()} />
          <div className="wl-columns">
            {days.map((day) => (
              <section key={day} className="wl-column" aria-label={longDate(day, false)}>
                <h2>
                  <Link to={`/schedule?date=${day}`}>{longDate(day, false)}</Link>
                </h2>
                <AppointmentList
                  items={items.filter((item) => item.localDate === day)}
                  label={`Appointments on ${longDate(day, false)}`}
                />
              </section>
            ))}
          </div>
        </>
      )}
    </>
  );
}
