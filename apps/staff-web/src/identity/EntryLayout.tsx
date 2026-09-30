import { MainArea } from '@wardline/ui';
import { Outlet, useLocation } from 'react-router';

/** The frame for the pages people see before they are signed in. */
export function EntryLayout() {
  const { pathname } = useLocation();
  return (
    <div className="wl-entry">
      <p className="wl-brand">Wardline</p>
      <MainArea page={pathname}>
        <Outlet />
      </MainArea>
    </div>
  );
}
