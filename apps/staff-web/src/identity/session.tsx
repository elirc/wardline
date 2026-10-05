import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { Me } from '@wardline/contracts';
import type { Permission } from '@wardline/permissions';
import { ErrorNotice, Loading, PersonCache } from '@wardline/ui';
import { createContext, useContext, useState } from 'react';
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

/**
 * What to keep after a new answer from the API. When the person is gone, however that was
 * found out, it says whose session it was and why it ended, until somebody signs in.
 */
function following(previous: SessionState | undefined, next: Session): SessionState {
  if (next.me) return next;
  if (previous?.me) return { ...next, ended: 'expired', lastAccountId: previous.me.accountId };
  return { ...next, ended: previous?.ended, lastAccountId: previous?.lastAccountId };
}

const sessionQuery = {
  queryKey: SESSION_KEY,
  queryFn: async (context: { signal: AbortSignal; client: QueryClient }): Promise<SessionState> =>
    following(context.client.getQueryData(SESSION_KEY), await fetchSession(context.signal)),
};

export const useSessionState = () => useQuery(sessionQuery);

/** Asks the API who is signed in now, after a sign-in. */
export const refreshSession = (client: QueryClient) =>
  client.fetchQuery({ ...sessionQuery, staleTime: 0 });

/** The password was accepted. Kept here so that the sign-in page knows when it is opened again. */
export function expectCode(client: QueryClient) {
  client.setQueryData<SessionState>(SESSION_KEY, (session) => ({
    ...session,
    me: null,
    codeNeeded: true,
  }));
}

/**
 * Says that nobody is signed in any more. `RequireSession` then takes the screens away, and
 * what was loaded for the person goes with them.
 */
export function endSession(client: QueryClient, ended: Ending) {
  const last = client.getQueryData<SessionState>(SESSION_KEY)?.me;
  // Several requests can fail at once when a session expires. The first one does the work.
  if (!last) return;
  // An answer that is still on its way belongs to the old session.
  void client.cancelQueries({ queryKey: SESSION_KEY });
  client.setQueryData<SessionState>(SESSION_KEY, {
    me: null,
    ended,
    lastAccountId: last.accountId,
  });
}

interface SignedIn {
  me: Me;
  end: (ended: Ending) => void;
}

const SessionContext = createContext<SignedIn | null>(null);

function useSignedIn(): SignedIn {
  const signedIn = useContext(SessionContext);
  if (!signedIn) throw new Error('This needs a signed-in person');
  return signedIn;
}

/** The person who is signed in. Only for screens inside `RequireSession`. */
export const useSession = (): Me => useSignedIn().me;

/** For sign-out, once the API has ended the session. */
export const useEndSession = () => useSignedIn().end;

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
  // The client that holds the session, and nothing of the person's.
  const client = useQueryClient();
  const { pathname, search, hash, key } = useLocation();
  const accountId = session.data?.me?.accountId;
  const [shownTo, setShownTo] = useState(accountId);
  const [leaving, setLeaving] = useState<string>();
  if (accountId && accountId !== shownTo) {
    // Somebody else signed in from another tab. Like anyone who signs in, they start on the
    // first page and not on the page of the person before.
    if (shownTo) setLeaving(key);
    setShownTo(accountId);
  }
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
  if (leaving === key) return <Navigate to="/" replace />;
  const end = (how: Ending) => endSession(client, how);
  return (
    <SessionContext value={{ me, end }}>
      <PersonCache personId={me.accountId} onSignedOut={() => end('expired')}>
        <ClinicProvider me={me}>
          <Outlet />
        </ClinicProvider>
      </PersonCache>
    </SessionContext>
  );
}
