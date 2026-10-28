import { useInfiniteQuery } from '@tanstack/react-query';
import type {
  PatientContactKind,
  PatientHistoryGroup,
  PatientRecordChange,
  PatientSex,
} from '@wardline/contracts';
import { formatAtClinic } from '@wardline/time';
import { Button, EmptyState, ErrorNotice, Loading, Notice, PageHeader } from '@wardline/ui';
import { Link, useParams } from 'react-router';
import { useClinic } from '../identity/clinic';
import { useSession } from '../identity/session';
import { fetchHistory, historyKey, ON_REQUEST_ONLY } from './api';
import { formatDate, GROUP_LABELS, languageName, SEX_LABELS } from './fields';

const FIELDS: Record<string, [label: string, show?: (value: string) => string]> = {
  givenName: ['Given name'],
  familyName: ['Family name'],
  preferredName: ['Preferred name'],
  dateOfBirth: ['Date of birth', formatDate],
  sex: ['Sex', (value) => SEX_LABELS[value as PatientSex] ?? value],
  language: ['Preferred language', languageName],
  status: ['Visit', (value) => (value === 'open' ? 'Opened' : 'Completed')],
  serviceCodes: ['Services'],
};

/** The history has one part that the record page does not show: the patient's visits. */
const PARTS: Record<PatientHistoryGroup, string> = { ...GROUP_LABELS, visits: 'Visits' };

/** The services of a visit, as "2 × VAC.FLU". They are the only values here that are lists. */
const services = (lines: unknown[]) =>
  lines
    .map((line) => {
      const { code, quantity } = line as { code: string; quantity: number };
      return `${quantity} × ${code}`;
    })
    .join(', ');

/** Which contact a change was to. The record holds one of each kind. */
const CONTACTS: Record<PatientContactKind, string> = {
  phone: 'phone',
  email: 'email',
  address: 'address',
  emergency: 'emergency contact',
};

function valueOf(name: string, values: Record<string, unknown> | null): string {
  const value = values?.[name];
  if (value === null || value === undefined || value === '') return 'nothing';
  if (Array.isArray(value)) return value.length > 0 ? services(value) : 'nothing';
  return FIELDS[name]?.[1]?.(String(value)) ?? String(value);
}

/** "Given name: Ana, was Anna", for every field the change touched. */
function describe({ before, after }: PatientRecordChange): string[] {
  return Object.keys({ ...before, ...after }).map((name) => {
    const label = FIELDS[name]?.[0] ?? name;
    return before
      ? `${label}: ${valueOf(name, after)}, was ${valueOf(name, before)}`
      : `${label}: ${valueOf(name, after)}`;
  });
}

export function PatientHistoryPage() {
  const { id = '' } = useParams();
  const me = useSession();
  const { clinic } = useClinic();
  const history = useInfiniteQuery({
    queryKey: historyKey(id),
    queryFn: ({ pageParam }) => fetchHistory(id, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    ...ON_REQUEST_ONLY,
  });
  const changes = history.data?.pages.flatMap((page) => page.items) ?? [];
  const withheld = history.data?.pages[0]?.withheld ?? [];
  const zone = clinic?.timeZone ?? 'UTC';
  // The name is not part of the history. Somebody at another clinic may stay unnamed.
  const who = (accountId: string | null) =>
    accountId === null ? 'The system' : accountId === me.accountId ? 'You' : 'A member of staff';

  return (
    <>
      <PageHeader
        title="History of changes"
        tabTitle="Patient history"
        actions={<Link to={`/patients/${id}`}>Back to the patient</Link>}
      />
      {history.isPending && <Loading />}
      {history.isError && (
        <ErrorNotice error={history.error} onRetry={() => void history.refetch()} />
      )}
      {withheld.length > 0 && (
        <Notice>
          Changes to these parts are not shown to your role:{' '}
          {withheld.map((group) => PARTS[group].toLowerCase()).join(', ')}. There may or may not be
          any.
        </Notice>
      )}
      {history.isSuccess && changes.length === 0 && <EmptyState title="No changes to show" />}
      {changes.length > 0 && (
        <table className="wl-table">
          <caption>Newest first. Times are for {clinic?.name ?? 'UTC'}.</caption>
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Who</th>
              <th scope="col">Part</th>
              <th scope="col">What changed</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((change) => (
              <tr key={change.id}>
                <td>{formatAtClinic(new Date(change.changedAt), zone)}</td>
                <td>{who(change.changedBy)}</td>
                <td>
                  {PARTS[change.fieldGroup]}
                  {change.contactKind && `: ${CONTACTS[change.contactKind]}`}
                </td>
                <td>
                  {describe(change).map((line) => (
                    <div key={line}>{line}</div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {history.hasNextPage && (
        <Button
          variant="secondary"
          busy={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
        >
          Show older changes
        </Button>
      )}
    </>
  );
}
