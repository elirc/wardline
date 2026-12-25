import { useQuery } from '@tanstack/react-query';
import type { ProviderList, Schedule } from '@wardline/contracts';
import { api, ON_REQUEST_ONLY } from '@wardline/ui';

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
