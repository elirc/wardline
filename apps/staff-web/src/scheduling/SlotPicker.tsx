import type { Slot } from '@wardline/contracts';
import { addDays } from '@wardline/time';
import {
  Button,
  EmptyState,
  ErrorNotice,
  Loading,
  Notice,
  SelectField,
  TextField,
} from '@wardline/ui';
import { useEffect, useRef, useState } from 'react';
import { useProviders, useSlots } from './api';
import { dayToShow, longDate } from './dates';

/** How many days of free times are shown at a time. */
const DAYS = 7;

export const sameSlot = (a: Slot | undefined, b: Slot) =>
  a?.startsAt === b.startsAt && a.providerId === b.providerId;

interface SlotPickerProps {
  clinic: { id: string; timeZone: string };
  /** Empty until a type is chosen. Free times depend on how long the type takes. */
  typeId: string;
  /** Where to start looking: a date on the clinic's calendar, and perhaps one provider. */
  start: { date: string; providerId?: string };
  chosen: Slot | undefined;
  /** Called with nothing when the times on offer change, which drops the one that was chosen. */
  onChoose: (slot: Slot | undefined) => void;
  /** The chosen time went to somebody else. The caller has the times read again. */
  gone: boolean;
}

/** Free times of seven days at a clinic, by day, as buttons. Times are the clinic's. */
export function SlotPicker({ clinic, typeId, start, chosen, onChoose, gone }: SlotPickerProps) {
  const today = dayToShow(null, clinic.timeZone);
  const [providerId, setProviderId] = useState(start.providerId ?? '');
  // Times in the past are never offered.
  const [from, setFrom] = useState(start.date < today ? today : start.date);
  const providers = useProviders(clinic.id);
  const slots = useSlots({
    clinicId: clinic.id,
    typeId,
    providerId: providerId || undefined,
    from,
    to: addDays(from, DAYS - 1),
  });
  const goneNotice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (gone) goneNotice.current?.focus();
  }, [gone]);

  const narrow = (change: () => void) => {
    change();
    onChoose(undefined);
  };
  const nameOf = (id: string) =>
    providers.data?.find((provider) => provider.id === id)?.displayName ?? 'A provider';
  const items = slots.data?.items ?? [];
  const days = [...new Set(items.map((item) => item.localDate))];

  return (
    <>
      <div className="wl-form wl-form-row">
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
            if (typed) narrow(() => setFrom(typed < today ? today : typed));
          }}
        />
      </div>
      <div tabIndex={-1} ref={goneNotice}>
        {gone && (
          <Notice tone="warning">
            <p>
              That time has just gone to somebody else, so nothing has changed. These are the times
              that are free now. Everything else you chose is kept.
            </p>
          </Notice>
        )}
      </div>
      {providers.error && (
        <ErrorNotice error={providers.error} onRetry={() => void providers.refetch()} />
      )}
      {!typeId && <p className="wl-muted">Choose an appointment type to see the free times.</p>}
      {typeId && slots.isFetching && <Loading label="Looking for free times" />}
      {typeId && slots.isError && !slots.isFetching && (
        <ErrorNotice error={slots.error} onRetry={() => void slots.refetch()} />
      )}
      {typeId && slots.data && !slots.isFetching && (
        <>
          <p role="status">
            {longDate(from, false)} to {longDate(addDays(from, DAYS - 1))}:{' '}
            {items.length === 1 ? '1 free time' : `${items.length} free times`}.
          </p>
          {days.length === 0 && <EmptyState title="No free times in these seven days" />}
          {days.map((day) => (
            <div key={day} role="group" aria-label={longDate(day)}>
              <h3>{longDate(day)}</h3>
              <ul className="wl-slots">
                {items
                  .filter((item) => item.localDate === day)
                  .map((item) => (
                    <li key={`${item.providerId} ${item.startsAt}`}>
                      <button
                        type="button"
                        className="wl-slot"
                        aria-pressed={sameSlot(chosen, item)}
                        onClick={() => onChoose(item)}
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
                  narrow(() => setFrom(addDays(from, -DAYS) < today ? today : addDays(from, -DAYS)))
                }
              >
                Earlier dates
              </Button>
            )}
            <Button variant="secondary" onClick={() => narrow(() => setFrom(addDays(from, DAYS)))}>
              Later dates
            </Button>
          </div>
        </>
      )}
    </>
  );
}
