import { NavLink, Outlet } from 'react-router';

/** Screens are added here by the team that owns them. */
const LINKS = [{ to: '/', label: 'Today' }];

export function Layout() {
  return (
    <div className="wl-shell">
      <a className="wl-skip" href="#main">
        Skip to content
      </a>
      <header className="wl-topbar">
        <strong>Wardline</strong>
        <nav aria-label="Main">
          {LINKS.map(({ to, label }) => (
            <NavLink key={to} to={to} end>
              {label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main id="main" className="wl-main">
        <Outlet />
      </main>
    </div>
  );
}
