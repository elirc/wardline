import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clinicSystem, dana } from './testing/clinic-system';
import { open } from './testing/open';

describe('staff web shell', () => {
  it('shows a failed connection after trying three times, and recovers', async () => {
    const system = clinicSystem();
    system.signedIn(dana);
    const answer = globalThis.fetch;
    const health = jest.fn().mockResolvedValue({ ok: true });
    for (let failure = 0; failure < 3; failure += 1) health.mockResolvedValueOnce({ ok: false });
    globalThis.fetch = ((url: string, init?: RequestInit) =>
      url === '/health/ready' ? health() : answer(url, init)) as typeof fetch;
    open('/');
    // The app's own client waits one second, then two, before it gives up.
    const again = await screen.findByRole('button', { name: 'Try again' }, { timeout: 8000 });
    expect(health).toHaveBeenCalledTimes(3);
    await userEvent.click(again);
    expect(await screen.findByText('Connected to the clinic system.')).toBeVisible();
  });

  it('has a page for addresses that do not exist', async () => {
    clinicSystem().signedIn(dana);
    open('/nowhere');
    expect(await screen.findByRole('heading', { name: 'There is no page here' })).toBeVisible();
  });

  it('keeps the navigation when a screen crashes', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    clinicSystem().signedIn(dana);
    const Broken = () => {
      throw new Error('synthetic crash');
    };
    open('/broken', [{ path: 'broken', element: <Broken /> }]);
    expect(await screen.findByRole('heading', { name: 'This page stopped working' })).toBeVisible();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeVisible();
    expect(screen.queryByText(/synthetic crash/)).toBeNull();
  });
});
