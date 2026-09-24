import { CrashNotice } from '@wardline/ui';
import type { RouteObject } from 'react-router';
import { HomePage } from './HomePage';
import { Layout } from './Layout';
import { NotFoundPage } from './NotFoundPage';

export const routes: RouteObject[] = [
  {
    element: <Layout />,
    // The outer one is for a crash in the layout. The inner one keeps the navigation on screen.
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
