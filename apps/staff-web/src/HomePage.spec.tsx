import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { routes } from './routes';

function open(path: string, tree = routes) {
  const router = createMemoryRouter(tree, { initialEntries: [path] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe('staff web shell', () => {
  it('shows a failed connection and recovers', async () => {
    globalThis.fetch = jest
      .fn()
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValue({ ok: true });
    open('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Connected to the clinic system.')).toBeVisible();
  });

  it('has a page for addresses that do not exist', async () => {
    open('/nowhere');
    expect(await screen.findByRole('heading', { name: 'There is no page here' })).toBeVisible();
  });

  it('keeps the navigation when a screen crashes', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const Broken = () => {
      throw new Error('synthetic crash');
    };
    const [layout] = routes;
    const [screens] = layout!.children!;
    const tree = [
      {
        ...layout!,
        children: [{ ...screens!, children: [{ path: 'broken', element: <Broken /> }] }],
      },
    ] as typeof routes;
    open('/broken', tree);
    expect(await screen.findByRole('heading', { name: 'This page stopped working' })).toBeVisible();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeVisible();
    expect(screen.queryByText(/synthetic crash/)).toBeNull();
  });
});
