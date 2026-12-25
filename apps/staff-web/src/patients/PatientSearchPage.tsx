import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { patientSearchRequest } from '@wardline/contracts';
import {
  Button,
  EmptyState,
  ErrorNotice,
  Form,
  Loading,
  ON_REQUEST_ONLY,
  PageHeader,
  TextField,
} from '@wardline/ui';
import { useState } from 'react';
import { Link } from 'react-router';
import { useCan } from '../identity/session';
import { searchPatients, type SearchCriteria } from './api';
import { formatDate } from './fields';

// The last search, so that it is still there on the way back from a patient. It lives in the
// person's cache and goes when they do.
const LAST_SEARCH = ['patients', 'last-search'];

export function PatientSearchPage() {
  const can = useCan();
  const client = useQueryClient();
  const [criteria, setCriteria] = useState(() => client.getQueryData<SearchCriteria>(LAST_SEARCH));
  const [typed, setTyped] = useState<SearchCriteria>(criteria ?? {});
  const [problem, setProblem] = useState<{ message: string }>();
  const found = useInfiniteQuery({
    queryKey: ['patients', 'search', criteria],
    queryFn: ({ pageParam }) => searchPatients(criteria!, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: criteria !== undefined,
    ...ON_REQUEST_ONLY,
  });

  const search = () => {
    const filled = Object.fromEntries(
      Object.entries(typed)
        .map(([name, value]) => [name, (value ?? '').trim()])
        .filter(([, value]) => value),
    ) as SearchCriteria;
    const checked = patientSearchRequest.safeParse(filled);
    if (!checked.success) {
      const short = filled.query !== undefined && filled.query.length < 2;
      setProblem({
        message: short
          ? 'Enter at least 2 letters of the name'
          : 'Enter a name, a date of birth or a record number',
      });
      return;
    }
    setProblem(undefined);
    client.setQueryData(LAST_SEARCH, filled);
    setCriteria(filled);
    // The same search again is a wish for a fresh answer.
    if (JSON.stringify(filled) === JSON.stringify(criteria)) void found.refetch();
  };
  const field = (name: keyof SearchCriteria) => ({
    value: typed[name] ?? '',
    onChange: (event: { target: { value: string } }) =>
      setTyped((current) => ({ ...current, [name]: event.target.value })),
  });
  const patients = found.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      <PageHeader
        title="Patients"
        actions={can('patient:create') && <Link to="/patients/new">Register a patient</Link>}
      />
      <Form className="wl-form wl-form-row" role="search" onSubmit={search} error={problem}>
        <TextField label="Name" autoComplete="off" error={problem?.message} {...field('query')} />
        <TextField label="Date of birth" type="date" autoComplete="off" {...field('dateOfBirth')} />
        <TextField label="Record number" autoComplete="off" {...field('recordNumber')} />
        <div className="wl-actions">
          <Button type="submit" busy={found.isFetching && !found.isFetchingNextPage}>
            Search
          </Button>
        </div>
      </Form>

      {found.isLoading && <Loading label="Searching" />}
      {found.isError && <ErrorNotice error={found.error} onRetry={() => void found.refetch()} />}
      {found.isSuccess && patients.length === 0 && (
        <EmptyState title="No patients found">
          <p>Check the spelling, or search by date of birth alone.</p>
        </EmptyState>
      )}
      {patients.length > 0 && (
        <>
          <p role="status">
            {patients.length === 1 ? '1 patient' : `${patients.length} patients`} shown
            {found.hasNextPage ? ', and there are more' : ''}.
          </p>
          <table className="wl-table">
            <caption className="wl-hidden">Patients found</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Date of birth</th>
                <th scope="col">Record number</th>
                <th scope="col">Clinics</th>
              </tr>
            </thead>
            <tbody>
              {patients.map((patient) => (
                <tr key={patient.id}>
                  <th scope="row">
                    <Link to={`/patients/${patient.id}`}>{patient.name}</Link>
                  </th>
                  <td>{formatDate(patient.dateOfBirth)}</td>
                  <td>{patient.recordNumber}</td>
                  <td>{patient.clinicNames.join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {found.hasNextPage && (
            <Button
              variant="secondary"
              busy={found.isFetchingNextPage}
              onClick={() => void found.fetchNextPage()}
            >
              Show more patients
            </Button>
          )}
        </>
      )}
    </>
  );
}
