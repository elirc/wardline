import { randomInt } from 'node:crypto';
import type { Account, ClinicGroup } from '@wardline/db';
import { Passwords } from '../../src/modules/identity/passwords';
import { MessageGateway, type OutgoingMessage } from '../../src/platform/messages';
import { RedisClient } from '../../src/platform/redis';
import { startApp, STAFF_ORIGIN, type TestApp } from '../app';

const PASSWORD = 'correct horse battery staple';
const SESSION = '/api/v1/session';

const sent: OutgoingMessage[] = [];
const gateway = {
  send: async (message: OutgoingMessage) => {
    sent.push(message);
  },
};
const codeIn = (message?: OutgoingMessage) => /\b\d{6}\b/.exec(message?.body ?? '')?.[0] ?? '';
const cookieOf = (response: { headers: Record<string, unknown> }) =>
  (response.headers['set-cookie'] as string[] | undefined)?.[0]?.split(';')[0] ?? '';

// A new range on every run, so a second run within the minute starts from zero.
const range = `10.${randomInt(1, 250)}.${randomInt(1, 250)}`;
let callers = 0;
/** Every caller gets an address of its own, so one test's sign-ins do not use up another's. */
const nextAddress = () => `${range}.${(callers += 1)}`;

function client(t: TestApp) {
  const signIn = (body: object, from = nextAddress()) =>
    t
      .http()
      .post(SESSION)
      .set('X-Forwarded-For', from)
      .send({ app: 'staff', ...body });
  const mfa = (cookie: string, code: string) =>
    t
      .http()
      .post(`${SESSION}/mfa`)
      .set('Cookie', cookie)
      .set('Origin', STAFF_ORIGIN)
      .send({ code });
  const me = (cookie: string) => t.http().get(SESSION).set('Cookie', cookie);
  return { signIn, mfa, me };
}

describe('signing in', () => {
  let t: TestApp;
  let passwordHash: string;
  let group: ClinicGroup;
  let account: Account;
  let api: ReturnType<typeof client>;
  const good = () => ({ group: group.slug, email: account.email, password: PASSWORD });

  beforeAll(async () => {
    t = await startApp({ replace: [[MessageGateway, gateway]] });
    passwordHash = await t.app.get(Passwords).hash(PASSWORD);
    api = client(t);
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    sent.length = 0;
    group = await t.make.group({ slug: 'north-shore', name: 'North Shore' });
    const clinic = await t.make.clinic(group, { name: 'Harbour' });
    ({ account } = await t.make.staff(group, [{ clinic, role: 'nurse' }], {
      email: 'nurse@example.com',
      passwordHash,
      displayName: 'Nurse Okafor',
    }));
  });

  /** Password, then the code from the message. Returns the cookie of a full session. */
  async function signInFully(body: object = good()) {
    const cookie = cookieOf(await api.signIn(body).expect(200, { status: 'mfa-required' }));
    await t.flushEvents();
    await api.mfa(cookie, codeIn(sent.at(-1))).expect(200, { status: 'signed-in' });
    return cookie;
  }

  it('takes staff through the password and the code', async () => {
    const response = await api.signIn(good()).expect(200, { status: 'mfa-required' });
    const [header] = response.headers['set-cookie'] as unknown as string[];
    expect(header).toMatch(/^wl_session=[\w-]{43}; Path=\/api; HttpOnly; SameSite=Lax$/);
    const cookie = cookieOf(response);

    expect((await api.me(cookie).expect(403)).body.code).toBe('mfa-required');
    // The worker has not sent the code yet, so no guess can be right and none is counted.
    expect((await api.mfa(cookie, '000000').expect(422)).body.code).toBe('mfa-code-wrong');

    await t.flushEvents();
    expect(sent).toMatchObject([{ channel: 'email', to: 'nurse@example.com' }]);
    await api.mfa(cookie, codeIn(sent[0])).expect(200, { status: 'signed-in' });

    const me = await api.me(cookie).expect(200);
    expect(me.body).toMatchObject({
      accountId: account.id,
      kind: 'staff',
      displayName: 'Nurse Okafor',
      group: { id: group.id, slug: 'north-shore', name: 'North Shore' },
      clinics: [{ name: 'Harbour', timeZone: 'America/Chicago', roles: ['nurse'] }],
    });
    expect(me.body.permissions).toContain('patient.allergies:read');
    expect(me.body.permissions).not.toContain('claim:read');
  });

  it('keeps tokens and codes out of the database and the outbox', async () => {
    const cookie = cookieOf(await api.signIn(good()));
    await t.flushEvents();
    const code = codeIn(sent[0]);
    expect(code).toHaveLength(6);
    const stored = JSON.stringify({
      sessions: await t.prisma.session.findMany(),
      factors: await t.prisma.mfaFactor.findMany(),
      events: await t.prisma.outboxEvent.findMany(),
      accounts: await t.prisma.account.findMany(),
    });
    expect(stored).not.toContain(cookie.split('=')[1]);
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(PASSWORD);
    expect(passwordHash).toMatch(/^\$argon2id\$/);
  });

  it('refuses every wrong detail in the same words', async () => {
    const elsewhere = await t.make.group({ slug: 'south-bay' });
    await t.make.staff(elsewhere, [], { email: 'other@example.com', passwordHash });
    const disabled = await t.make.staff(group, [], { email: 'gone@example.com', passwordHash });
    await t.prisma.account.update({
      where: { id: disabled.account.id },
      data: { status: 'disabled' },
    });

    const refusals = [
      { ...good(), password: 'not the password' },
      { ...good(), email: 'nobody@example.com' },
      { ...good(), group: 'no-such-group' },
      // A real account and its real password, in a group it does not belong to.
      { ...good(), group: 'south-bay' },
      { ...good(), email: 'other@example.com' },
      { ...good(), email: 'gone@example.com' },
      { ...good(), app: 'portal' },
    ];
    for (const body of refusals) {
      const response = await api.signIn(body).expect(401);
      expect(response.headers['set-cookie']).toBeUndefined();
      const { requestId: _, ...problem } = response.body;
      expect(problem).toEqual({
        type: 'about:blank',
        title: 'Sign in to continue',
        status: 401,
        code: 'invalid-credentials',
      });
    }
    expect(await t.prisma.session.count()).toBe(0);
  });

  it('locks the account for 15 minutes after five wrong passwords', async () => {
    for (let n = 0; n < 5; n += 1) await api.signIn({ ...good(), password: 'wrong' }).expect(401);

    await api.signIn(good()).expect(401);
    const locked = await t.prisma.account.findUniqueOrThrow({ where: { id: account.id } });
    const minutes = (locked.lockedUntil!.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);
    expect(
      await t.prisma.outboxEvent.findMany({ where: { type: 'account.locked' } }),
    ).toMatchObject([{ clinicGroupId: group.id, payload: { accountId: account.id } }]);

    await t.prisma.account.update({
      where: { id: account.id },
      data: { lockedUntil: new Date(Date.now() - 1_000) },
    });
    await api.signIn(good()).expect(200);
  });

  it('locks once when wrong passwords arrive together', async () => {
    const tries = Array.from({ length: 8 }, () => api.signIn({ ...good(), password: 'wrong' }));
    for (const response of await Promise.all(tries)) expect(response.status).toBe(401);

    expect(await t.prisma.outboxEvent.count({ where: { type: 'account.locked' } })).toBe(1);
    await api.signIn(good()).expect(401);
  });

  it('forgets earlier failures after a complete sign-in', async () => {
    for (let n = 0; n < 4; n += 1) await api.signIn({ ...good(), password: 'wrong' }).expect(401);
    await signInFully();
    for (let n = 0; n < 4; n += 1) await api.signIn({ ...good(), password: 'wrong' }).expect(401);
    await api.signIn(good()).expect(200);
  });

  it('ends the session after five wrong codes, and counts them as one failure', async () => {
    const cookie = cookieOf(await api.signIn(good()));
    await t.flushEvents();
    const wrong = codeIn(sent[0]) === '111111' ? '222222' : '111111';

    for (let n = 0; n < 4; n += 1) {
      expect((await api.mfa(cookie, wrong).expect(422)).body.code).toBe('mfa-code-wrong');
    }
    expect((await api.mfa(cookie, wrong).expect(422)).body.code).toBe('mfa-code-spent');
    await api.mfa(cookie, codeIn(sent[0])).expect(401);
    await api.me(cookie).expect(401);
    const { failedAttempts } = await t.prisma.account.findUniqueOrThrow({
      where: { id: account.id },
    });
    expect(failedAttempts).toBe(1);
  });

  it('refuses a code after ten minutes', async () => {
    const cookie = cookieOf(await api.signIn(good()));
    await t.flushEvents();
    const [factor] = await t.prisma.mfaFactor.findMany();
    const minutes = (factor!.codeExpiresAt!.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9);
    expect(minutes).toBeLessThanOrEqual(10);

    await t.prisma.mfaFactor.updateMany({ data: { codeExpiresAt: new Date(Date.now() - 1_000) } });
    expect((await api.mfa(cookie, codeIn(sent[0])).expect(422)).body.code).toBe('mfa-code-spent');
    await api.me(cookie).expect(401);
  });

  it('accepts a code only in the sign-in it was sent for', async () => {
    const first = cookieOf(await api.signIn(good()));
    await t.flushEvents();
    const second = cookieOf(await api.signIn(good()));
    // The first code stopped working when the second sign-in began.
    expect((await api.mfa(first, codeIn(sent[0])).expect(422)).body.code).toBe('mfa-code-wrong');
    await t.flushEvents();
    expect((await api.mfa(first, codeIn(sent[1])).expect(422)).body.code).toBe('mfa-code-wrong');
    await api.mfa(second, codeIn(sent[1])).expect(200);
  });

  it('signs a patient in to the portal without a code', async () => {
    const patient = await t.prisma.account.create({
      data: {
        clinicGroupId: group.id,
        kind: 'patient',
        status: 'active',
        email: 'patient@example.com',
        passwordHash,
      },
    });
    const body = { ...good(), email: patient.email };
    await api.signIn(body).expect(401);

    const response = await api.signIn({ ...body, app: 'portal' }).expect(200);
    expect(response.body).toEqual({ status: 'signed-in' });
    const me = await api.me(cookieOf(response)).expect(200);
    expect(me.body).toMatchObject({ accountId: patient.id, kind: 'patient', clinics: [] });
    expect(me.body.permissions).toContain('appointment:book');
    expect(await t.flushEvents()).toBe(0);
  });

  it('lets an operator choose the clinic group to work in', async () => {
    const operations = await t.make.group({ slug: 'wardline-operations' });
    await t.prisma.account.create({
      data: {
        clinicGroupId: operations.id,
        kind: 'operator',
        status: 'active',
        email: 'operator@example.com',
        passwordHash,
      },
    });
    const cookie = await signInFully({ ...good(), email: 'operator@example.com' });
    const me = await api.me(cookie).expect(200);
    expect(me.body).toMatchObject({
      kind: 'operator',
      group: { slug: 'north-shore' },
      clinics: [{ name: 'Harbour', roles: [] }],
    });
    expect(me.body.permissions).toEqual(expect.arrayContaining(['staff:manage', 'clinic:read']));
    expect(me.body.permissions).not.toContain('patient:read');
  });

  it('signs out, and ends the old session when the same browser signs in again', async () => {
    const first = await signInFully();
    const again = await api.signIn(good()).set('Cookie', first).set('Origin', STAFF_ORIGIN);
    expect(again.status).toBe(200);
    await api.me(first).expect(401);

    const second = await signInFully();
    const out = await t.http().delete(SESSION).set('Cookie', second).set('Origin', STAFF_ORIGIN);
    expect(out.status).toBe(204);
    expect(cookieOf(out)).toBe('wl_session=');
    await api.me(second).expect(401);
  });

  it('accepts a change with the cookie only from our own two web apps', async () => {
    const cookie = await signInFully();
    const signOut = () => t.http().delete(SESSION).set('Cookie', cookie);

    expect((await signOut().expect(403)).body.code).toBe('origin-not-allowed');
    await signOut().set('Origin', 'https://elsewhere.example.com').expect(403);
    await signOut().set('Origin', 'http://localhost:5180.example.com').expect(403);
    await api.me(cookie).expect(200);
    await signOut().set('Origin', 'http://localhost:5181').expect(204);
  });

  it('allows ten sign-ins a minute from one address', async () => {
    const from = nextAddress();
    for (let n = 0; n < 10; n += 1) {
      await api.signIn({ ...good(), email: `nobody${n}@example.com` }, from).expect(401);
    }
    const response = await api.signIn(good(), from).expect(429);
    expect(response.body.code).toBe('too-many-requests');
    await api.signIn(good()).expect(200);
  });
});

describe('signing in, when things around the API are not as usual', () => {
  let t: TestApp | undefined;
  afterEach(async () => {
    await t?.stop();
    process.env.TRUSTED_PROXIES = '127.0.0.1,::1';
  });

  async function nurse(app: TestApp) {
    await app.reset();
    const passwordHash = await app.app.get(Passwords).hash(PASSWORD);
    const group = await app.make.group();
    const { account } = await app.make.staff(group, [], { passwordHash });
    return { group: group.slug, email: account.email, password: PASSWORD };
  }

  it('ignores X-Forwarded-For from a caller that is not our proxy', async () => {
    process.env.TRUSTED_PROXIES = '';
    t = await startApp({ replace: [[MessageGateway, gateway]] });
    const { signIn } = client(t);
    const good = await nurse(t);
    // Whatever address the caller claims, the limit follows the one it really came from.
    for (let n = 0; n < 10; n += 1) await signIn({ ...good, email: `n${n}@example.com` });
    await signIn(good).expect(429);
  });

  it('falls back to the lock on the account when Redis is down', async () => {
    const down = {
      client: {
        eval: async () => Promise.reject(new Error('Connection is closed.')),
        ping: async () => Promise.reject(new Error('Connection is closed.')),
      },
    };
    t = await startApp({
      replace: [
        [MessageGateway, gateway],
        [RedisClient, down],
      ],
    });
    const { signIn } = client(t);
    const good = await nurse(t);
    const from = nextAddress();
    for (let n = 0; n < 12; n += 1) await signIn({ ...good, password: 'wrong' }, from).expect(401);
    await signIn(good, from).expect(401);
    expect(await t.prisma.outboxEvent.count({ where: { type: 'account.locked' } })).toBe(1);
  });
});
