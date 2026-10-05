import type { Me } from '@wardline/contracts';
import { SelectField } from '@wardline/ui';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

type Clinic = Me['clinics'][number];

interface ClinicChoice {
  clinics: Clinic[];
  /** The clinic the person is working at. Undefined for someone with no clinic. */
  clinic: Clinic | undefined;
  choose: (clinicId: string) => void;
}

const ClinicContext = createContext<ClinicChoice | null>(null);

const storageKey = (accountId: string) => `wardline.clinic.${accountId}`;

// Storage can be switched off in the browser. The choice then lasts until the page is closed.
function remembered(accountId: string): string | null {
  try {
    return localStorage.getItem(storageKey(accountId));
  } catch {
    return null;
  }
}

function remember(accountId: string, clinicId: string) {
  try {
    localStorage.setItem(storageKey(accountId), clinicId);
  } catch {
    // Nothing to do.
  }
}

export function ClinicProvider({ me, children }: { me: Me; children: ReactNode }) {
  const [chosen, setChosen] = useState(() => remembered(me.accountId));
  const choice = useMemo<ClinicChoice>(
    () => ({
      clinics: me.clinics,
      // A remembered clinic may since have been taken away.
      clinic: me.clinics.find((clinic) => clinic.id === chosen) ?? me.clinics[0],
      choose: (clinicId) => {
        remember(me.accountId, clinicId);
        setChosen(clinicId);
      },
    }),
    [me, chosen],
  );
  return <ClinicContext value={choice}>{children}</ClinicContext>;
}

/**
 * The clinic that lists and new records start from. It is a filter and not a permission: the
 * API checks the clinic of every request.
 */
export function useClinic(): ClinicChoice {
  const choice = useContext(ClinicContext);
  if (!choice) throw new Error('useClinic needs a signed-in person');
  return choice;
}

export function ClinicPicker() {
  const { clinics, clinic, choose } = useClinic();
  if (!clinic) return null;
  if (clinics.length === 1) {
    return (
      <span>
        <span className="wl-hidden">Clinic: </span>
        {clinic.name}
      </span>
    );
  }
  return (
    <SelectField label="Clinic" value={clinic.id} onChange={(event) => choose(event.target.value)}>
      {clinics.map(({ id, name }) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </SelectField>
  );
}
