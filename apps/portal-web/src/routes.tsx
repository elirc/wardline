import { EmptyState, PageHeader } from '@wardline/ui';
import { Link, Outlet, type RouteObject } from 'react-router';

function Layout() {
  return (
    <div className="wl-shell">
      <a className="wl-skip" href="#main">
        Skip to content
      </a>
      <header className="wl-topbar">
        <strong>Wardline patient portal</strong>
      </header>
      <main id="main" className="wl-main">
        <Outlet />
      </main>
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
    <EmptyState title="There is no page here">
      <p>
        <Link to="/">Go to the first page</Link>
      </p>
    </EmptyState>
  );
}

export const routes: RouteObject[] = [
  {
    element: <Layout />,
    children: [
      { index: true, element: <HomePage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
