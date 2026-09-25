import { CrashNotice, MainArea, PageHeader } from '@wardline/ui';
import { Link, Outlet, useLocation, type RouteObject } from 'react-router';

function Layout() {
  const { pathname } = useLocation();
  return (
    <div className="wl-shell">
      <a className="wl-skip" href="#main">
        Skip to content
      </a>
      <header className="wl-topbar">
        <strong>Wardline patient portal</strong>
      </header>
      <MainArea page={pathname}>
        <Outlet />
      </MainArea>
    </div>
  );
}

function HomePage() {
  return (
    <>
      <PageHeader title="Your care, in one place" />
      <p>Sign-in opens soon. Until then, please phone your clinic.</p>
    </>
  );
}

function NotFoundPage() {
  return (
    <>
      <PageHeader title="There is no page here" />
      <p>
        <Link to="/">Go to the first page</Link>
      </p>
    </>
  );
}

export const routes: RouteObject[] = [
  {
    element: <Layout />,
    errorElement: <CrashNotice />,
    children: [
      {
        errorElement: <CrashNotice />,
        children: [
          { index: true, element: <HomePage /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
