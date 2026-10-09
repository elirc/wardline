import { seed } from '../../../../packages/db/seed/seed';
import { SMALL } from '../../../../packages/db/seed/shape';
import { MessageGateway, type OutgoingMessage } from '../../src/platform/messages';
import { startApp, STAFF_ORIGIN, type TestApp } from '../app';

const SESSION = '/api/v1/session';
const sent: OutgoingMessage[] = [];
const gateway = { send: async (message: OutgoingMessage) => void sent.push(message) };

/** The README promises that these addresses work. This signs in with them, as a person would. */
describe('the seeded accounts', () => {
  let t: TestApp;
  let callers = 0;

  beforeAll(async () => {
    t = await startApp({ replace: [[MessageGateway, gateway]] });
    await t.reset();
    await seed(t.prisma, SMALL);
  });
  afterAll(() => t.stop());

  const signIn = (app: 'staff' | 'portal', group: string, email: string) =>
    t
      .http()
      .post(SESSION)
      // An address of its own per caller, so the limit on sign-ins never applies.
      .set('X-Forwarded-For', `10.99.7.${(callers += 1)}`)
      .send({ app, group, email, password: SMALL.password });
  const cookieOf = (response: { headers: Record<string, unknown> }) =>
    (response.headers['set-cookie'] as string[] | undefined)?.[0]?.split(';')[0] ?? '';

  async function staffSession(group: string, email: string) {
    const cookie = cookieOf(await signIn('staff', group, email).expect(200));
    await t.flushEvents();
    const code = /\b\d{6}\b/.exec(sent.at(-1)?.body ?? '')?.[0] ?? '';
    await t
      .http()
      .post(`${SESSION}/mfa`)
      .set('Cookie', cookie)
      .set('Origin', STAFF_ORIGIN)
      .send({ code })
      .expect(200, { status: 'signed-in' });
    return (await t.http().get(SESSION).set('Cookie', cookie).expect(200)).body;
  }

  it('lets the front desk in, with its clinic and the right to register patients', async () => {
    const me = await staffSession('north-shore', 'front-desk@north-shore.example.com');

    expect(me).toMatchObject({
      kind: 'staff',
      group: { slug: 'north-shore' },
      clinics: [{ name: 'Lakeview Clinic', timeZone: 'America/Chicago', roles: ['front_desk'] }],
    });
    expect(me.permissions).toContain('patient:create');
  });

  it('lets the system admin into either clinic group, and into no patient record', async () => {
    const admin = 'system-admin@wardline-operations.example.com';
    const me = await staffSession('cedar-valley', admin);

    expect(me).toMatchObject({
      kind: 'operator',
      group: { slug: 'cedar-valley' },
      clinics: [{ name: 'Cedar Valley Family Practice', roles: [] }],
    });
    expect(me.permissions).not.toContain('patient:read');
  });

  it('keeps each address inside its own clinic group', async () => {
    await signIn('staff', 'cedar-valley', 'nurse@north-shore.example.com').expect(401);
  });

  it('lets a patient into the portal without a code', async () => {
    await signIn('portal', 'north-shore', 'patient@north-shore.example.com').expect(200, {
      status: 'signed-in',
    });
  });
});
