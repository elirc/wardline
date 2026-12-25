import { PASSWORD_RESET_PATH } from '@wardline/contracts';
import { CrashNotice } from '@wardline/ui';
import type { RouteObject } from 'react-router';
import { HomePage } from './HomePage';
import { EntryLayout } from './identity/EntryLayout';
import { ForgotPasswordPage } from './identity/ForgotPasswordPage';
import { ResetPasswordPage } from './identity/ResetPasswordPage';
import { RequireSession } from './identity/session';
import { SignInPage } from './identity/SignInPage';
import { Layout } from './Layout';
import type { NavItem } from './navigation';
import { NotFoundPage } from './NotFoundPage';
import { patientScreens } from './patients';
import { scheduleScreens } from './scheduling';

/** Screens for signed-in people. Each domain adds its own. */
const SCREENS: RouteObject[] = [
  { index: true, element: <HomePage /> },
  ...scheduleScreens,
  ...patientScreens,
  { path: '*', element: <NotFoundPage /> },
];

/** The whole app. Tests pass their own screens and links to try the shell around them. */
export function appRoutes(screens = SCREENS, items?: NavItem[]): RouteObject[] {
  return [
    {
      // For a crash in a layout. The one further in keeps the navigation on screen.
      errorElement: <CrashNotice />,
      children: [
        {
          element: <EntryLayout />,
          children: [
            { path: 'sign-in', element: <SignInPage /> },
            { path: 'forgot-password', element: <ForgotPasswordPage /> },
            // The API writes this address into the email.
            { path: `${PASSWORD_RESET_PATH}/:token`, element: <ResetPasswordPage /> },
          ],
        },
        {
          element: <RequireSession />,
          children: [
            {
              element: <Layout items={items} />,
              children: [{ errorElement: <CrashNotice />, children: screens }],
            },
          ],
        },
      ],
    },
  ];
}

export const routes = appRoutes();
