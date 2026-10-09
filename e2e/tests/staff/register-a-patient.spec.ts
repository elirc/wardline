import { randomInt } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

// The seeded front desk of North Shore. The README has the whole sign-in table.
const FRONT_DESK = {
  group: 'north-shore',
  email: 'front-desk@north-shore.example.com',
  password: 'wardline-demo',
};
/** Where the stand-in for the email provider shows what it "sent". */
const MESSAGES = `${process.env.PARTNERS_URL ?? 'http://localhost:3181'}/messages`;

/** The six digits from the newest message to this address, as the person would read them. */
async function codeSentTo(page: Page, email: string, since: number): Promise<string> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const response = await page.request.get(MESSAGES, { params: { to: email } });
    const messages = (await response.json()) as { body: string; sentAt: string }[];
    // Newest first. An older message would hold the code of an earlier sign-in.
    const [newest] = messages.filter(({ sentAt }) => Date.parse(sentAt) >= since);
    const code = /\b\d{6}\b/.exec(newest?.body ?? '')?.[0];
    if (code) return code;
    await page.waitForTimeout(500);
  }
  throw new Error(`No sign-in code reached ${email} within 20 seconds`);
}

/** A family name that no earlier run has used, so the journey never meets its own patient. */
function newFamilyName(): string {
  const letters = Array.from({ length: 8 }, () => String.fromCharCode(97 + randomInt(26)));
  return `Journey${letters.join('')}`;
}

test('the front desk signs in, registers a patient, finds them and changes their name', async ({
  page,
}) => {
  // The code arrives through the worker, which can take a few seconds on a busy runner.
  test.setTimeout(90_000);
  const familyName = newFamilyName();
  const heading = (name: string | RegExp) => page.getByRole('heading', { level: 1, name });

  await test.step('sign in with the password and the code from the message', async () => {
    // Slightly early, because this clock and the server's are not read at the same moment.
    const started = Date.now() - 2_000;
    await page.goto('/patients');
    await expect(heading('Sign in')).toBeVisible();
    await page.getByLabel('Clinic group').fill(FRONT_DESK.group);
    await page.getByLabel('Email address').fill(FRONT_DESK.email);
    await page.getByLabel('Password').fill(FRONT_DESK.password);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(heading('Enter your code')).toBeVisible();
    await page.getByLabel('Code').fill(await codeSentTo(page, FRONT_DESK.email, started));
    await page.getByRole('button', { name: 'Continue' }).click();

    // Back at the page that was asked for, at the one clinic this person works at.
    await expect(heading('Patients')).toBeVisible();
    await expect(page.getByText('North Shore Health')).toBeVisible();
  });

  await test.step('register a patient', async () => {
    await page.getByRole('link', { name: 'Register a patient' }).click();
    await expect(heading('Register a patient')).toBeVisible();
    await page.getByLabel('Clinic to register at').selectOption({ label: 'Lakeview Clinic' });
    await page.getByLabel('Given name').fill('Edda');
    await page.getByLabel('Family name').fill(familyName);
    await page.getByLabel('Date of birth').fill('1990-04-12');
    await page.getByLabel('Sex').selectOption({ label: 'Female' });
    await page.getByLabel('Preferred language').selectOption({ label: 'English' });
    await page.getByRole('button', { name: 'Register', exact: true }).click();

    await expect(page.getByText('The patient is registered.')).toBeVisible();
    await expect(heading(new RegExp(familyName))).toBeVisible();
  });

  await test.step('find them again by name', async () => {
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Patients' })
      .click();
    await page.getByLabel('Name', { exact: true }).fill(familyName);
    await page.getByRole('button', { name: 'Search' }).click();

    // Other rows may be there too: the search also finds names that are merely alike.
    const found = page.getByRole('table', { name: 'Patients found' });
    await found.getByRole('link', { name: new RegExp(familyName) }).click();
    await expect(heading(new RegExp(familyName))).toBeVisible();
  });

  await test.step('change the name they go by', async () => {
    await page.getByRole('link', { name: 'Change name and date of birth' }).click();
    await expect(heading('Change name and date of birth')).toBeVisible();
    await page.getByLabel('Preferred name').fill('Eddie');
    await page.getByRole('button', { name: 'Save' }).click();

    await expect(page.getByText('The changes are saved.')).toBeVisible();
    await expect(page.getByText('Eddie').first()).toBeVisible();
  });

  await test.step('see the change in the history', async () => {
    await page.getByRole('link', { name: 'History of changes' }).click();
    await expect(heading('History of changes')).toBeVisible();

    await expect(page.getByText('Preferred name: Eddie, was nothing')).toBeVisible();
  });

  await test.step('sign out', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(heading('Sign in')).toBeVisible();
  });
});
