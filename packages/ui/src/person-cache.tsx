import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createQueryClient } from './query-client';

interface PersonCacheProps {
  /** Whose answers these are. Another ID means another, empty cache. */
  personId: string;
  /** Called when a request of this person finds that the session is gone. */
  onSignedOut?: () => void;
  children: ReactNode;
}

/**
 * Gives one signed-in person a query cache of their own. When the person changes or leaves,
 * for whatever reason, the screens inside start again with nothing loaded. An answer or a save
 * that was still on its way for the last person lands in their cache, which nothing reads any
 * more, so it cannot appear under the next person's name.
 */
export function PersonCache({ personId, ...props }: PersonCacheProps) {
  return <OwnCache key={personId} {...props} />;
}

function OwnCache({ onSignedOut, children }: Omit<PersonCacheProps, 'personId'>) {
  const signedOut = useRef(onSignedOut);
  useEffect(() => {
    signedOut.current = onSignedOut;
    // A late answer for somebody who has left must not end the session of whoever came next.
    return () => {
      signedOut.current = undefined;
    };
  });
  const [client] = useState(() => createQueryClient({ onSignedOut: () => signedOut.current?.() }));
  const emptying = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    clearTimeout(emptying.current);
    return () => {
      // A moment later, because in development React leaves and comes straight back.
      emptying.current = setTimeout(() => {
        void client.cancelQueries();
        client.clear();
      });
    };
  }, [client]);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
