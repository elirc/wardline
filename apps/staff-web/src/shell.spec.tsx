import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Me } from '@wardline/contracts';
import { api, Button, ErrorNotice, Loading, PageHeader } from '@wardline/ui';
import { useClinic } from './identity/clinic';
import type { NavItem } from './navigation';
import { clinicSystem, dana, MILL_ID, sam } from './testing/clinic-system';
import { open, signIn } from './testing/open';

// The cache of whoever saw the chart last.
let cache: QueryClient;
const cached = () =>
  JSON.stringify(
    cache
      .getQueryCache()
      .getAll()
      .map((query) => query.state),
  );

// A screen with something loaded for the person, as the patient screens will have.
function Chart() {
  cache = useQueryClient();
  const chart = useQuery({
    queryKey: ['chart', 'p-1'],
    queryFn: () => api<{ name: string }>('/charts/p-1'),
    staleTime: 0,
  });
  const { clinic } = useClinic();
  return (
    <>
      <PageHeader title="Chart" />
      {chart.isPending && <Loading />}
      {chart.isError && <ErrorNotice error={chart.error} />}
      {chart.data && <p>{chart.data.name}</p>}
      <p>Working at {clinic?.name}</p>
      <Button onClick={() => void chart.refetch()}>Load again</Button>
    </>
  );
}

const SCREENS = [
  { index: true, element: <PageHeader title="Today" /> },
  { path: 'charts/p-1', element: <Chart /> },
];
const ITEMS: NavItem[] = [
  { to: '/', label: 'Today' },
  { to: '/charts/p-1', label: 'Charts', permission: 'patient:read' },
  { to: '/charges', label: 'Charges', permission: 'charge:read' },
];
// Each person gets their own answer, so that a test can tell whose is on the screen.
const CHARTS = {
  'GET /api/v1/charts/p-1': (who: Me) => ({
    name: who.accountId === dana.me.accountId ? 'Amina Synthetic' : 'Bruno Synthetic',
  }),
};
const withCharts = () => clinicSystem(undefined, CHARTS);

beforeEach(() => localStorage.clear());

describe('coming back to where the person was', () => {
  it('opens the page that was asked for, after sign-in', async () => {
    withCharts();
    open('/charts/p-1', SCREENS);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
    await signIn();
    expect(await screen.findByText('Amina Synthetic')).toBeVisible();
  });

  it('starts on the first page when nothing was asked for', async () => {
    withCharts();
    open('/sign-in', SCREENS);
    await signIn();
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
  });
});

describe('a session that ends in the middle of work', () => {
  it('clears the screen, says why, and comes back after sign-in', async () => {
    const system = withCharts();
    system.signedIn(dana);
    open('/charts/p-1', SCREENS);
    await screen.findByText('Amina Synthetic');

    system.endSession();
    await userEvent.click(screen.getByRole('button', { name: 'Load again' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Your session ended');
    expect(screen.queryByText('Amina Synthetic')).toBeNull();
    expect(screen.queryByText(/Dana Okafor/)).toBeNull();

    await signIn();
    expect(await screen.findByText('Amina Synthetic')).toBeVisible();
  });

  it('does not take the next person to the last person’s page', async () => {
    const system = withCharts();
    system.signedIn(dana);
    open('/charts/p-1', SCREENS);
    await screen.findByText('Amina Synthetic');

    system.endSession();
    await userEvent.click(screen.getByRole('button', { name: 'Load again' }));
    await signIn(sam);
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
    expect(screen.getByText(/Sam Lindqvist/)).toBeVisible();
    await waitFor(() => expect(cached()).not.toContain('Amina'));
  });
});

describe('finding out without a failed request', () => {
  // What the tab does when it gets the focus back after a while.
  const askAgain = (client: QueryClient) => client.invalidateQueries({ queryKey: ['session'] });

  it('forgets the person when the session check is the one that finds the session gone', async () => {
    const system = withCharts();
    system.signedIn(dana);
    const { client, router } = open('/charts/p-1', SCREENS, ITEMS);
    await screen.findByText('Amina Synthetic');

    system.endSession();
    await askAgain(client);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Your session ended');
    await waitFor(() => expect(cache.getQueryCache().getAll()).toEqual([]));

    await signIn(sam);
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
    await router.navigate('/charts/p-1');
    expect(await screen.findByText('Bruno Synthetic')).toBeVisible();
    expect(screen.queryByText('Amina Synthetic')).toBeNull();
  });

  it('shows nothing of the last person when another tab signed in as somebody else', async () => {
    const system = withCharts();
    system.signedIn(dana);
    const { client, router } = open('/charts/p-1', SCREENS, ITEMS);
    await screen.findByText('Amina Synthetic');
    const danas = cache;

    system.signedIn(sam);
    await askAgain(client);
    expect(await screen.findByText(/Sam Lindqvist/)).toBeVisible();
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
    expect(screen.queryByText('Amina Synthetic')).toBeNull();
    await waitFor(() => expect(danas.getQueryCache().getAll()).toEqual([]));

    // The same key is loaded again for the new person, not read from what was there.
    await router.navigate('/charts/p-1');
    expect(await screen.findByText('Bruno Synthetic')).toBeVisible();
    expect(screen.queryByText('Amina Synthetic')).toBeNull();
    expect(cached()).not.toContain('Amina');
  });

  it('does not let an answer that arrives late put the last person’s data back', async () => {
    const system = withCharts();
    system.signedIn(dana);
    const { client, router } = open('/', SCREENS, ITEMS);
    const release = system.hold();
    await userEvent.click(await screen.findByRole('link', { name: 'Charts' }));
    await screen.findByRole('heading', { name: 'Chart' });

    system.signedIn(sam);
    await askAgain(client);
    await screen.findByText(/Sam Lindqvist/);
    await router.navigate('/charts/p-1');
    await screen.findByRole('heading', { name: 'Chart' });
    // Both answers are let go, Dana's first.
    await waitFor(() => expect(system.sentTo('GET /api/v1/charts/p-1')).toHaveLength(2));
    release();
    expect(await screen.findByText('Bruno Synthetic')).toBeVisible();
    expect(screen.queryByText('Amina Synthetic')).toBeNull();
    expect(cached()).not.toContain('Amina');
  });

  it('still starts the next person afresh when the sign-in page checked again after sign-out', async () => {
    const system = withCharts();
    system.signedIn(dana);
    const { client, router } = open('/charts/p-1', SCREENS);
    await screen.findByText('Amina Synthetic');
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await userEvent.type(await screen.findByLabelText('Clinic group'), 'left behind');

    await askAgain(client);
    // As the Back button would. The sign-in page comes back, new and empty.
    await router.navigate('/charts/p-1');
    await waitFor(() => expect(screen.getByLabelText('Clinic group')).toHaveValue(''));
    await signIn(sam);
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
  });

  it('does not go back to an address that a browser would read as another site', async () => {
    withCharts();
    const { router } = open('/sign-in', SCREENS);
    await screen.findByLabelText('Clinic group');
    // React Router will not open such an address, so the state is made by hand.
    await router.navigate('/sign-in', { state: { from: '//example.com/charts' } });
    await signIn();
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/');
  });
});

describe('signing out', () => {
  it('leaves nothing of the person on the screen or in the query cache', async () => {
    const system = withCharts();
    system.signedIn(dana);
    const { client } = open('/charts/p-1', SCREENS);
    await screen.findByText('Amina Synthetic');

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('You have signed out.');
    expect(document.body).not.toHaveTextContent(/Amina|Dana|Northside|Harbour/);
    expect(system.sentTo('DELETE /api/v1/session')).toHaveLength(1);

    // The app's own client holds the session and nothing else. The person's is emptied.
    const kept = client.getQueryCache().getAll();
    expect(kept.map((query) => query.queryKey)).toEqual([['session']]);
    expect(JSON.stringify(kept.map((query) => query.state))).not.toMatch(/Amina|Dana|Northside/);
    await waitFor(() => expect(cache.getQueryCache().getAll()).toEqual([]));
    expect(cache.getMutationCache().getAll()).toEqual([]);

    // The next person starts on the first page, not on the chart.
    await signIn(sam);
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
  });

  it('does not pretend to have signed out when the server could not be reached', async () => {
    const system = withCharts();
    system.signedIn(dana);
    open('/charts/p-1', SCREENS);
    await screen.findByText('Amina Synthetic');

    system.setReachable(false);
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not reach the server');
    expect(screen.getByText(/You are still signed in/)).toBeVisible();

    system.setReachable(true);
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
  });

  it('can be reached and used with the keyboard', async () => {
    const system = withCharts();
    system.signedIn(dana);
    open('/', SCREENS);
    await screen.findByRole('heading', { name: 'Today' });
    await userEvent.tab();
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('link', { name: 'Today' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('link', { name: 'Patients' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('combobox', { name: 'Clinic' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Sign out' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
  });
});

describe('the clinic picker', () => {
  it('starts at the first clinic and remembers the choice for each person', async () => {
    const system = withCharts();
    system.signedIn(dana);
    open('/charts/p-1', SCREENS, ITEMS);
    const picker = await screen.findByRole('combobox', { name: 'Clinic' });
    expect(picker).toHaveDisplayValue('Harbour Street');
    expect(screen.getByText('Working at Harbour Street')).toBeVisible();

    await userEvent.selectOptions(picker, 'Mill Road');
    expect(screen.getByText('Working at Mill Road')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await signIn(dana);
    await userEvent.click(await screen.findByRole('link', { name: 'Charts' }));
    expect(await screen.findByText('Working at Mill Road')).toBeVisible();
  });

  it('shows the clinic without a choice to someone who has one', async () => {
    const system = withCharts();
    system.signedIn(sam);
    open('/', SCREENS);
    const account = await screen.findByText(/Sam Lindqvist/);
    expect(account.parentElement).toHaveTextContent('Clinic: Mill Road');
    expect(screen.queryByRole('combobox', { name: 'Clinic' })).toBeNull();
  });

  it('falls back to the first clinic when the remembered one was taken away', async () => {
    localStorage.setItem(`wardline.clinic.${dana.me.accountId}`, 'c-gone');
    const system = withCharts();
    system.signedIn(dana);
    open('/charts/p-1', SCREENS);
    expect(await screen.findByText('Working at Harbour Street')).toBeVisible();
  });

  it('does not use another person’s choice', async () => {
    localStorage.setItem(`wardline.clinic.${sam.me.accountId}`, MILL_ID);
    const system = withCharts();
    system.signedIn(dana);
    open('/charts/p-1', SCREENS);
    expect(await screen.findByText('Working at Harbour Street')).toBeVisible();
  });
});

describe('links in the navigation', () => {
  const linkNames = () =>
    within(screen.getByRole('navigation', { name: 'Main' }))
      .getAllByRole('link')
      .map((link) => link.textContent);

  it('are shown only to people who can use them', async () => {
    const system = withCharts();
    system.signedIn(dana);
    open('/', SCREENS, ITEMS);
    await screen.findByRole('heading', { name: 'Today' });
    expect(linkNames()).toEqual(['Today', 'Charts']);
    expect(screen.getByRole('link', { name: 'Today' })).toHaveAttribute('aria-current', 'page');
  });

  it('change with the person', async () => {
    const system = withCharts();
    system.signedIn(dana);
    open('/', SCREENS, ITEMS);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await signIn(sam);
    await waitFor(() => expect(linkNames()).toEqual(['Today', 'Charges']));
  });
});
