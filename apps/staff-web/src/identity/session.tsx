import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { Me } from '@wardline/contracts';
import type { Permission } from '@wardline/permissions';
import { createQueryClient, ErrorNotice, Loading } from '@wardline/ui';
import { createContext, useContext } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { fetchSession, type Session } from './api';
import { ClinicProvider } from './clinic';

type Ending = 'expired' | 'signed-out' | 'password-changed';

interface SessionState extends Session {
  /** How the last session in this tab ended, and whose it was. */
  ended?: Ending;
  lastAccountId?: string;
}

/** What the sign-in page is told by whoever sent the person there. */
export interface SignInState {
  /** Where to go back to. A path inside this app, never taken from the address bar. */
  from?: string;
  /** Whose work `from` was. Somebody else starts on the first page. */
  accountId?: string;
  notice?: Ending;
}

const SESSION_KEY = ['session'] as const;

const sessionQuery = {
  queryKey: SESSION_KEY,
  queryFn: ({ signal }: { signal: AbortSignal }): Promise<SessionState> => fetchSession(signal),
};

export const useSessionState = () => useQuery(sessionQuery);

/** Asks the API who is signed in now, after a sign-in. */
export const refreshSession = (client: QueryClient) =>
  client.fetchQuery({ ...sessionQuery, staleTime: 0 });

/**
 * Forgets the person and everything loaded for them. The session entry goes first: the
 * screens that read the other entries leave when it changes.
 */
export function endSession(client: QueryClient, ended: Ending) {
  const last = client.getQueryData<SessionState>(SESSION_KEY)?.me;
  // Several requests can fail at once when a session expires. The first one does the work.
  if (!last) return;
  // An answer that is still on its way belongs to the old session.
  void client.cancelQueries();
  client.setQueryData<SessionState>(SESSION_KEY, {
    me: null,
    ended,
    lastAccountId: last.accountId,
  });
  client.removeQueries({ predicate: (query) => query.queryKey[0] !== SESSION_KEY[0] });
  client.getMutationCache().clear();
}

/** The app's query client. Any request that finds the session gone ends it here too. */
export const createSessionQueryClient = () =>
  createQueryClient({ onSignedOut: (client) => endSession(client, 'expired') });

const SessionContext = createContext<Me | null>(null);

/** The person who is signed in. Only for screens inside `RequireSession`. */
export function useSession(): Me {
  const me = useContext(SessionContext);
  if (!me) throw new Error('useSession needs a signed-in person');
  return me;
}

/**
 * Whether to show something the person could use at some clinic. Only for hiding: the API
 * decides for each request.
 */
export function useCan(): (permission: Permission) => boolean {
  const { permissions } = useSession();
  return (permission) => (permissions as readonly string[]).includes(permission);
}

/** Shows its screens to a signed-in person, and sends everyone else to sign in. */
export function RequireSession() {
  const session = useSessionState();
  const { pathname, search, hash } = useLocation();
  if (!session.data) {
    return (
      <main className="wl-entry">
        {session.isError ? (
          <ErrorNotice error={session.error} onRetry={() => void session.refetch()} />
        ) : (
          <Loading label="Checking who is signed in" />
        )}
      </main>
    );
  }
  const { me, ended, lastAccountId } = session.data;
  if (!me) {
    // After a deliberate sign-out the next person starts fresh.
    const state: SignInState =
      ended === 'signed-out'
        ? { notice: ended }
        : { from: pathname + search + hash, accountId: lastAccountId, notice: ended };
    return <Navigate to="/sign-in" replace state={state} />;
  }
  return (
    <SessionContext value={me}>
      <ClinicProvider key={me.accountId} me={me}>
        <Outlet />
      </ClinicProvider>
    </SessionContext>
  );
}
