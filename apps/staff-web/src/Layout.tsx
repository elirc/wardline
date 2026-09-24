import { MainArea } from '@wardline/ui';
import { NavLink, Outlet, useLocation } from 'react-router';

/** Screens are added here by the team that owns them. */
const LINKS = [{ to: '/', label: 'Today' }];

export function Layout() {
  const { pathname } = useLocation();
  return (
    <div className="wl-shell">
      <a className="wl-skip" href="#main">
        Skip to content
      </a>
      <header className="wl-topbar">
        <strong>Wardline</strong>
        <nav aria-label="Main">
          {LINKS.map(({ to, label }) => (
            <NavLink key={to} to={to}>
              {label}
            </NavLink>
          ))}
        </nav>
      </header>
      <MainArea page={pathname}>
        <Outlet />
      </MainArea>
    </div>
  );
}
