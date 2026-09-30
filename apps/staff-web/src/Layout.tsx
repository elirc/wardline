import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, ErrorNotice, MainArea } from '@wardline/ui';
import { NavLink, Outlet, useLocation } from 'react-router';
import { signOut } from './identity/api';
import { ClinicPicker } from './identity/clinic';
import { endSession, useCan, useSession } from './identity/session';
import { NAV_ITEMS, type NavItem } from './navigation';

export function Layout({ items = NAV_ITEMS }: { items?: NavItem[] }) {
  const { pathname } = useLocation();
  const me = useSession();
  const can = useCan();
  const client = useQueryClient();
  // Only once the API has ended the session. Until then the cookie still opens everything.
  const leave = useMutation({
    mutationFn: signOut,
    onSuccess: () => endSession(client, 'signed-out'),
  });
  return (
    <div className="wl-shell">
      <a className="wl-skip" href="#main">
        Skip to content
      </a>
      <header className="wl-topbar">
        <strong>Wardline</strong>
        <nav aria-label="Main">
          {items
            .filter(({ permission }) => !permission || can(permission))
            .map(({ to, label }) => (
              <NavLink key={to} to={to}>
                {label}
              </NavLink>
            ))}
        </nav>
        <div className="wl-account">
          <ClinicPicker />
          <span>
            <span className="wl-hidden">Signed in as </span>
            {me.displayName}, {me.group.name}
          </span>
          <Button variant="secondary" busy={leave.isPending} onClick={() => leave.mutate()}>
            Sign out
          </Button>
        </div>
      </header>
      <MainArea page={pathname}>
        {leave.isError && (
          <>
            <ErrorNotice error={leave.error} />
            <p>You are still signed in. Do not leave this computer until signing out has worked.</p>
          </>
        )}
        <Outlet />
      </MainArea>
    </div>
  );
}
