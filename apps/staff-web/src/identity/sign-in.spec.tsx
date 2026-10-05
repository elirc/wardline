import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clinicSystem, dana } from '../testing/clinic-system';
import { enterCode, enterPassword, open, signIn } from '../testing/open';

beforeEach(() => localStorage.clear());

describe('signing in', () => {
  it('asks for the clinic group, address and password, then for the code', async () => {
    const system = clinicSystem();
    open('/');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
    await enterPassword();
    expect(await screen.findByRole('heading', { name: 'Enter your code' })).toBeVisible();
    expect(screen.getByLabelText('Code')).toHaveFocus();
    await enterCode();
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
    expect(screen.getByText('Signed in as')).toBeInTheDocument();
    expect(system.sentTo('POST /api/v1/session')).toEqual([
      { group: 'northside', email: dana.email, password: dana.password, app: 'staff' },
    ]);
  });

  it('works with the keyboard alone', async () => {
    clinicSystem();
    open('/');
    await screen.findByRole('heading', { name: 'Sign in' });
    await userEvent.tab();
    await userEvent.keyboard('northside');
    await userEvent.tab();
    await userEvent.keyboard(dana.email);
    await userEvent.tab();
    await userEvent.keyboard(`${dana.password}{Enter}`);
    await screen.findByRole('heading', { name: 'Enter your code' });
    await userEvent.keyboard('246810{Enter}');
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
    await userEvent.tab();
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveFocus();
  });

  it('says what is missing and goes to the first empty field', async () => {
    const system = clinicSystem();
    open('/sign-in');
    await userEvent.type(await screen.findByLabelText('Clinic group'), 'northside');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const email = screen.getByLabelText('Email address');
    expect(email).toHaveFocus();
    expect(email).toHaveAccessibleDescription('Enter your email address');
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription('Enter your password');
    expect(system.sentTo('POST /api/v1/session')).toEqual([]);
  });

  it('does not say which of the three was wrong', async () => {
    clinicSystem();
    open('/sign-in');
    await enterPassword(dana, 'not-the-password');
    const wrongPassword = (await screen.findByRole('alert')).textContent;
    expect(wrongPassword).toMatch(/^The clinic group, email address or password is not right/);
    // The password is to be typed again, and the rest is kept.
    const password = screen.getByLabelText('Password');
    expect(password).toHaveValue('');
    expect(password).toHaveFocus();
    expect(screen.getByLabelText('Email address')).toHaveValue(dana.email);

    await userEvent.clear(screen.getByLabelText('Clinic group'));
    await userEvent.type(screen.getByLabelText('Clinic group'), 'another-group');
    await userEvent.type(password, `${dana.password}{Enter}`);
    await waitFor(() => expect(password).toHaveValue(''));
    expect((await screen.findByRole('alert')).textContent).toBe(wrongPassword);
    expect(screen.queryByRole('heading', { name: 'Enter your code' })).toBeNull();
  });

  it('keeps refusing once the account is locked, and says that this can happen', async () => {
    clinicSystem();
    open('/sign-in');
    await enterPassword(dana, 'wrong-1');
    for (const attempt of [2, 3, 4, 5]) {
      await screen.findByRole('alert');
      await userEvent.type(screen.getByLabelText('Password'), `wrong-${attempt}{Enter}`);
      await waitFor(() => expect(screen.getByLabelText('Password')).toHaveValue(''));
    }
    // Even the right password is refused now.
    await userEvent.type(screen.getByLabelText('Password'), `${dana.password}{Enter}`);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'or the account is locked. Five wrong passwords lock an account for 15 minutes.',
    );
    expect(screen.queryByRole('heading', { name: 'Enter your code' })).toBeNull();
  });

  it('explains when the server cannot be reached, and keeps the form', async () => {
    const system = clinicSystem();
    open('/sign-in');
    await screen.findByLabelText('Clinic group');
    system.setReachable(false);
    await enterPassword();
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not reach the server');
    system.setReachable(true);
    await userEvent.type(screen.getByLabelText('Password'), `${dana.password}{Enter}`);
    expect(await screen.findByRole('heading', { name: 'Enter your code' })).toBeVisible();
  });

  it('sends someone who is already signed in straight on', async () => {
    clinicSystem().signedIn(dana);
    open('/sign-in');
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
  });
});

describe('the code step', () => {
  it('points at a wrong code and lets the person correct it', async () => {
    clinicSystem();
    open('/');
    await enterPassword();
    await enterCode('111111');
    const code = screen.getByLabelText('Code');
    await waitFor(() => expect(code).toBeInvalid());
    expect(code).toHaveAccessibleDescription('That code is not right. Check it and try again.');
    expect(code).toHaveFocus();
    await userEvent.clear(code);
    await enterCode();
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
  });

  it('carries on with the code when the page is loaded again halfway', async () => {
    clinicSystem().halfwayIn(dana);
    open('/');
    await enterCode();
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
  });

  it('still asks for the code when the page is opened again without loading', async () => {
    clinicSystem();
    const { router } = open('/');
    await enterPassword();
    await userEvent.type(await screen.findByLabelText('Code'), '1');
    // The page inside sends the person back here. The page is new, and still at the code.
    await router.navigate('/');
    await waitFor(() => expect(screen.getByLabelText('Code')).toHaveValue(''));
    await enterCode();
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
  });

  it('does not send anything that is not six digits', async () => {
    const system = clinicSystem();
    open('/');
    await enterPassword();
    await enterCode('2468');
    expect(screen.getByLabelText('Code')).toHaveAccessibleDescription('Enter the 6 digits');
    expect(system.sentTo('POST /api/v1/session/mfa')).toEqual([]);
  });

  it('starts again when the code was wrong too many times', async () => {
    clinicSystem();
    open('/');
    await enterPassword();
    for (const wrong of ['111111', '222222', '333333', '444444', '555555']) {
      const code = await screen.findByLabelText('Code');
      await userEvent.clear(code);
      await userEvent.type(code, `${wrong}{Enter}`);
      await waitFor(() => expect(screen.queryByRole('button', { busy: true })).toBeNull());
    }
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(screen.getByText(/Sign in again to get a new one/)).toBeVisible();
    expect(screen.getByLabelText('Clinic group')).toHaveFocus();
    await signIn();
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeVisible();
  });

  it('lets the person go back to use another account', async () => {
    clinicSystem();
    open('/');
    await enterPassword();
    await userEvent.click(await screen.findByRole('button', { name: 'Start again' }));
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });
});
