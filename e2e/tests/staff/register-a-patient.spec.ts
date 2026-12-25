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

interface Message {
  id: string;
  body: string;
}

/** The newest message to this address, if there is one. The list is newest first. */
async function newestTo(page: Page, email: string): Promise<Message | undefined> {
  const response = await page.request.get(MESSAGES, { params: { to: email } });
  return ((await response.json()) as Message[])[0];
}

/**
 * The six digits from a message that came after `before`, as the person would read them.
 * Messages are told apart by their IDs and not by their times: the clock of this test and the
 * clock of the container that stamps a message can be minutes apart on a laptop.
 */
async function codeSentTo(page: Page, email: string, before: Message | undefined): Promise<string> {
  let code: string | undefined;
  await expect
    .poll(
      async () => {
        const newest = await newestTo(page, email);
        // The same newest message as before the click holds the code of an earlier sign-in.
        code = newest && newest.id !== before?.id ? /\b\d{6}\b/.exec(newest.body)?.[0] : undefined;
        return code;
      },
      { message: `A sign-in code reaches ${email}`, timeout: 20_000, intervals: [500] },
    )
    .toBeDefined();
  return code!;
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
    const before = await newestTo(page, FRONT_DESK.email);
    await page.goto('/patients');
    await expect(heading('Sign in')).toBeVisible();
    await page.getByLabel('Clinic group').fill(FRONT_DESK.group);
    await page.getByLabel('Email address').fill(FRONT_DESK.email);
    await page.getByLabel('Password').fill(FRONT_DESK.password);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(heading('Enter your code')).toBeVisible();
    await page.getByLabel('Code').fill(await codeSentTo(page, FRONT_DESK.email, before));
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

    // The search matches parts of a name, and no earlier run has used this one.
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
    // The value next to its label on the record, and not the word anywhere on the page.
    await expect(page.locator('dt:text-is("Preferred name") + dd')).toHaveText('Eddie');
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
