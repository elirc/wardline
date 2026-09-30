import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { createSessionQueryClient } from '../identity/session';
import type { NavItem } from '../navigation';
import { appRoutes } from '../routes';
import { CODE, dana, type Person } from './clinic-system';

/** Opens the app at an address, as typing it into the browser would. */
export function open(path: string, screens?: RouteObject[], items?: NavItem[]) {
  const router = createMemoryRouter(appRoutes(screens, items), { initialEntries: [path] });
  const client = createSessionQueryClient();
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { client, router };
}

export async function enterPassword(who: Person = dana, password = who.password) {
  await userEvent.type(await screen.findByLabelText('Clinic group'), who.me.group.slug);
  await userEvent.type(screen.getByLabelText('Email address'), who.email);
  await userEvent.type(screen.getByLabelText('Password'), password);
  await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

export async function enterCode(code = CODE) {
  await userEvent.type(await screen.findByLabelText('Code'), code);
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
}

export async function signIn(who: Person = dana) {
  await enterPassword(who);
  await enterCode();
}
