import { useQuery } from '@tanstack/react-query';
import {
  schedulingProblem,
  type Appointment,
  type AppointmentTypeList,
  type BookAppointment,
  type ProviderList,
  type Schedule,
  type SlotList,
} from '@wardline/contracts';
import { api, ApiError, ON_REQUEST_ONLY } from '@wardline/ui';

export const useProviders = (clinicId: string) =>
  useQuery({
    queryKey: ['providers', clinicId],
    queryFn: () => api<ProviderList>(`/providers?clinicId=${clinicId}`),
    enabled: clinicId !== '',
    // Who can be booked changes rarely.
    staleTime: 5 * 60_000,
    select: (list) => list.items,
  });

interface Range {
  clinicId: string;
  /** Dates on the clinic's calendar, both included. */
  from: string;
  to: string;
  providerId?: string;
}

/**
 * The appointments of some days at one clinic. Each load is one entry on the audit trail, so
 * it is read when somebody opens a day or asks to load it again, and not behind their back.
 */
export const useSchedule = ({ clinicId, from, to, providerId }: Range, enabled = true) =>
  useQuery({
    queryKey: ['schedule', clinicId, from, to, providerId ?? 'everyone'],
    queryFn: () => {
      const query = new URLSearchParams({ clinicId, from, to, ...(providerId && { providerId }) });
      return api<Schedule>(`/appointments?${query}`);
    },
    enabled: enabled && clinicId !== '',
    ...ON_REQUEST_ONLY,
  });

export const useAppointmentTypes = () =>
  useQuery({
    queryKey: ['appointment-types'],
    queryFn: () => api<AppointmentTypeList>('/appointment-types'),
    staleTime: 5 * 60_000,
    select: (list) => list.items,
  });

interface SlotRange extends Range {
  typeId: string;
}

/** Free slots for one type at one clinic. Never kept: a slot can go at any moment. */
export const useSlots = ({ clinicId, typeId, providerId, from, to }: SlotRange) =>
  useQuery({
    queryKey: ['slots', clinicId, typeId, providerId ?? 'anyone', from, to],
    queryFn: () => {
      const query = new URLSearchParams({
        clinicId,
        typeId,
        ...(providerId && { providerId }),
        from,
        to,
      });
      return api<SlotList>(`/slots?${query}`);
    },
    enabled: typeId !== '',
    staleTime: 0,
    gcTime: 0,
  });

/**
 * Books a slot. The key makes a repeat of the same request safe: the API answers with the
 * appointment the first one made, and books nothing twice.
 */
export const bookAppointment = (booking: BookAppointment, idempotencyKey: string) =>
  api<Appointment>('/appointments', { method: 'POST', body: booking, idempotencyKey });

/** The slot is no longer there to take, whoever took it or closed it. */
export const slotGone = (error: unknown) =>
  error instanceof ApiError &&
  (error.code === schedulingProblem.slotTaken ||
    error.code === schedulingProblem.outsideAvailability);
