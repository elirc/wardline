import { randomInt } from 'node:crypto';
import type { Account, ClinicGroup } from '@wardline/db';
import { IdentityService } from '../../src/modules/identity';
import { Passwords } from '../../src/modules/identity/passwords';
import { systemContext } from '../../src/platform/context';
import { Database } from '../../src/platform/database';
import { MessageGateway, type OutgoingMessage } from '../../src/platform/messages';
import { startApp, type TestApp } from '../app';

const OLD = 'the password that was forgotten';
const NEW = 'a brand new long password';
const RESETS = '/api/v1/password-resets';

const range = `10.${randomInt(1, 250)}.${randomInt(1, 250)}`;
let callers = 0;
const nextAddress = () => `${range}.${(callers += 1)}`;

describe('password resets', () => {
  let t: TestApp;
  let passwordHash: string;
  let group: ClinicGroup;
  let account: Account;
  const sent: OutgoingMessage[] = [];
  const gateway = {
    send: async (message: OutgoingMessage) => {
      sent.push(message);
    },
  };

  const ask = (body: object, from = nextAddress()) =>
    t.http().post(RESETS).set('X-Forwarded-For', from).send(body);
  const choose = (token: string, password = NEW) =>
    t.http().post(`${RESETS}/${token}`).send({ password });
  const signIn = (password: string, email = account.email, app = 'staff') =>
    t
      .http()
      .post('/api/v1/session')
      .set('X-Forwarded-For', nextAddress())
      .send({ group: group.slug, email, password, app });
  const tokenIn = (message?: OutgoingMessage) => message?.body.split('/reset-password/')[1] ?? '';
  /** Asks for a link, lets the worker send it, and returns the token in it. */
  async function linkFor(email = account.email) {
    await ask({ group: group.slug, email }).expect(202);
    await t.flushEvents();
    return tokenIn(sent.at(-1));
  }

  beforeAll(async () => {
    t = await startApp({ replace: [[MessageGateway, gateway]] });
    passwordHash = await t.app.get(Passwords).hash(OLD);
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    sent.length = 0;
    group = await t.make.group({ slug: 'north-shore' });
    ({ account } = await t.make.staff(group, [], { email: 'nurse@example.com', passwordHash }));
  });

  it('answers 202 whether or not the account exists, and writes only to the one that does', async () => {
    const elsewhere = await t.make.group({ slug: 'south-bay' });
    const known = await ask({ group: 'north-shore', email: 'nurse@example.com' }).expect(202);
    const unknown = await ask({ group: 'north-shore', email: 'nobody@example.com' }).expect(202);
    // The right address in a group it does not belong to.
    const wrongGroup = await ask({ group: elsewhere.slug, email: 'nurse@example.com' }).expect(202);
    expect([known.text, unknown.text, wrongGroup.text]).toEqual(['', '', '']);

    expect(await t.flushEvents()).toBe(1);
    expect(sent).toMatchObject([{ channel: 'email', to: 'nurse@example.com' }]);
    expect(sent[0]?.body).toMatch(/http:\/\/localhost:5180\/reset-password\/[\w-]{43}$/);
  });

  it('keeps the token out of the database and the outbox', async () => {
    const token = await linkFor();
    expect(token).toHaveLength(43);
    const stored = JSON.stringify({
      resets: await t.prisma.passwordReset.findMany(),
      events: await t.prisma.outboxEvent.findMany(),
    });
    expect(stored).not.toContain(token);
  });

  it('sets the password once, and signs the account out everywhere', async () => {
    const [desk, laptop] = [await t.cookieFor(account), await t.cookieFor(account)];
    const colleague = await t.make.staff(group, []);
    const theirs = await t.cookieFor(colleague.account);
    const token = await linkFor();

    await choose(token).expect(204);

    await signIn(OLD).expect(401);
    await signIn(NEW).expect(200);
    for (const cookie of [desk, laptop]) {
      await t.http().get('/api/v1/session').set('Cookie', cookie).expect(401);
    }
    await t.http().get('/api/v1/session').set('Cookie', theirs).expect(200);
    const again = await choose(token, 'yet another long password').expect(404);
    expect(again.body.code).toBe('password-reset-not-found');
    await signIn(NEW).expect(200);
  });

  it('uses a link once when it is sent twice at the same moment', async () => {
    const token = await linkFor();
    const both = await Promise.all([choose(token), choose(token, 'the other long password')]);
    expect(both.map((response) => response.status).sort()).toEqual([204, 404]);
  });

  it('refuses a made-up link, and one that is an hour old', async () => {
    await choose('made-up').expect(404);

    const token = await linkFor();
    const [reset] = await t.prisma.passwordReset.findMany();
    const minutes = (reset!.expiresAt.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(59);
    expect(minutes).toBeLessThanOrEqual(60);
    await t.prisma.passwordReset.updateMany({ data: { expiresAt: new Date(Date.now() - 1_000) } });
    await choose(token).expect(404);
    await signIn(OLD).expect(200);
  });

  it('asks for at least twelve characters, and leaves the link usable', async () => {
    const token = await linkFor();
    const response = await choose(token, 'too short').expect(400);
    expect(response.body.fields).toEqual([{ path: 'password', message: expect.any(String) }]);
    expect(response.text).not.toContain('too short');
    await choose(token).expect(204);
  });

  it('stops older links when one is used', async () => {
    const older = await linkFor();
    const newer = await linkFor();
    await choose(newer).expect(204);
    await choose(older, 'an attacker with an old email').expect(404);
    await signIn(NEW).expect(200);
  });

  it('ends a lock, because the person has shown they read the mailbox', async () => {
    for (let n = 0; n < 5; n += 1) await signIn('wrong').expect(401);
    await signIn(OLD).expect(401);
    await choose(await linkFor()).expect(204);
    await signIn(NEW).expect(200);
  });

  it('sends nothing to a disabled account', async () => {
    const token = await linkFor();
    await t.prisma.account.update({ where: { id: account.id }, data: { status: 'disabled' } });
    await choose(token).expect(404);
    sent.length = 0;
    await ask({ group: group.slug, email: account.email }).expect(202);
    expect(await t.flushEvents()).toBe(0);
    expect(sent).toEqual([]);
  });

  it('sends a patient to the portal', async () => {
    await t.prisma.account.create({
      data: {
        clinicGroupId: group.id,
        kind: 'patient',
        status: 'active',
        email: 'patient@example.com',
        passwordHash,
      },
    });
    const token = await linkFor('patient@example.com');
    expect(sent[0]?.body).toContain('http://localhost:5181/reset-password/');
    await choose(token).expect(204);
    await signIn(NEW, 'patient@example.com', 'portal').expect(200, { status: 'signed-in' });
  });

  it('lets another module invite someone, within its own clinic group', async () => {
    const invited = await t.prisma.account.create({
      data: { clinicGroupId: group.id, kind: 'staff', email: 'new.nurse@example.com' },
    });
    const send = (groupId: string) => {
      const ctx = systemContext(groupId, 'test');
      return t.app
        .get(Database)
        .transaction(ctx, (tx) => t.app.get(IdentityService).sendPasswordLink(ctx, tx, invited.id));
    };

    const elsewhere = await t.make.group();
    await send(elsewhere.id);
    await t.flushEvents();
    expect(sent).toEqual([]);

    await send(group.id);
    await t.flushEvents();
    expect(sent).toMatchObject([{ to: 'new.nurse@example.com' }]);
    await signIn(NEW, invited.email).expect(401);
    await choose(tokenIn(sent[0])).expect(204);
    const { status } = await t.prisma.account.findUniqueOrThrow({ where: { id: invited.id } });
    expect(status).toBe('active');
    await signIn(NEW, invited.email).expect(200);
  });

  it('allows five requests a minute from one address', async () => {
    const from = nextAddress();
    const body = { group: group.slug, email: account.email };
    for (let n = 0; n < 5; n += 1) await ask(body, from).expect(202);
    expect((await ask(body, from).expect(429)).body.code).toBe('too-many-requests');
    await ask(body).expect(202);
  });
});
