import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clinicSystem, dana } from '../testing/clinic-system';
import { enterCode, enterPassword, open } from '../testing/open';

beforeEach(() => localStorage.clear());

describe('a forgotten password', () => {
  it('answers the same whether or not the account exists', async () => {
    const system = clinicSystem();
    open('/sign-in');
    await userEvent.click(await screen.findByRole('link', { name: 'Forgot your password?' }));
    await userEvent.type(await screen.findByLabelText('Clinic group'), 'northside');
    await userEvent.type(screen.getByLabelText('Email address'), 'nobody@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send the link' }));
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('If there is an account');
    expect(system.sentTo('POST /api/v1/password-resets')).toEqual([
      { group: 'northside', email: 'nobody@example.com' },
    ]);
    await userEvent.click(screen.getByRole('link', { name: 'Back to sign in' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
  });

  it('asks for both the clinic group and the address', async () => {
    const system = clinicSystem();
    open('/forgot-password');
    await userEvent.click(await screen.findByRole('button', { name: 'Send the link' }));
    expect(screen.getByLabelText('Clinic group')).toHaveFocus();
    expect(screen.getByLabelText('Clinic group')).toHaveAccessibleDescription(
      'The short name your clinic signs in with. Enter your clinic group',
    );
    expect(system.sentTo('POST /api/v1/password-resets')).toEqual([]);
  });

  it('sets a new password from the link, and signs in with it', async () => {
    const system = clinicSystem();
    open(system.resetLinkFor(dana));
    await userEvent.type(await screen.findByLabelText('New password'), 'a-longer-new-phrase');
    await userEvent.type(screen.getByLabelText('New password again'), 'a-longer-new-phrase');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Your password is changed');

    await enterPassword(dana);
    expect(await screen.findByRole('alert')).toHaveTextContent('is not right');
    await userEvent.type(screen.getByLabelText('Password'), 'a-longer-new-phrase{Enter}');
    await enterCode();
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
  });

  it('catches a short password, and two that differ, before sending anything', async () => {
    const system = clinicSystem();
    const link = system.resetLinkFor(dana);
    open(link);
    await userEvent.type(await screen.findByLabelText('New password'), 'too-short');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(screen.getByLabelText('New password')).toHaveFocus();
    expect(screen.getByLabelText('New password')).toBeInvalid();
    await userEvent.type(screen.getByLabelText('New password'), '-but-now-longer');
    await userEvent.type(screen.getByLabelText('New password again'), 'too-short-but-now-longes');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    const again = screen.getByLabelText('New password again');
    expect(again).toHaveFocus();
    expect(again).toHaveAccessibleDescription('The two passwords are not the same');
    expect(
      system.sentTo(`POST /api/v1${link.replace('reset-password', 'password-resets')}`),
    ).toEqual([]);
  });

  it('says so when the link was used before, and offers a new one', async () => {
    clinicSystem();
    open('/reset-password/used-up');
    await userEvent.type(await screen.findByLabelText('New password'), 'a-longer-new-phrase');
    await userEvent.type(screen.getByLabelText('New password again'), 'a-longer-new-phrase');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByRole('heading', { name: 'This link no longer works' })).toBeVisible();
    await userEvent.click(screen.getByRole('link', { name: 'Ask for a new link' }));
    expect(await screen.findByRole('heading', { name: 'Set a new password' })).toBeVisible();
  });

  it('ends the session in this tab when the password is changed here', async () => {
    const system = clinicSystem();
    system.signedIn(dana);
    const { router } = open('/');
    await screen.findByRole('heading', { name: 'Today' });
    await router.navigate(system.resetLinkFor(dana));
    await userEvent.type(await screen.findByLabelText('New password'), 'a-longer-new-phrase');
    await userEvent.type(screen.getByLabelText('New password again'), 'a-longer-new-phrase');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(screen.queryByText('Dana Okafor', { exact: false })).toBeNull();
  });
});
