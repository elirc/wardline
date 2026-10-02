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
  const keys: string[] = [];
  const gateway = {
    /** The provider takes the next message, and we never hear that it did. */
    loseNextAnswer: false,
    send: async (message: OutgoingMessage, key: string) => {
      sent.push(message);
      keys.push(key);
      if (gateway.loseNextAnswer) {
        gateway.loseNextAnswer = false;
        throw new Error('The message provider answered 503');
      }
    },
  };
  /** Moves every link so far into the past, beyond the two quiet minutes. */
  const minutesPass = (minutes: number) =>
    t.prisma.passwordReset.updateMany({
      data: { createdAt: new Date(Date.now() - minutes * 60_000) },
    });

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
    keys.length = 0;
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
    await minutesPass(3);
    const newer = await linkFor();
    await choose(newer).expect(204);
    await choose(older, 'an attacker with an old email').expect(404);
    await signIn(NEW).expect(200);
  });

  it('answers both when two links of one account are used at the same moment', async () => {
    const first = await linkFor();
    await minutesPass(3);
    const second = await linkFor();
    expect(second).not.toBe(first);
    const both = await Promise.all([choose(first), choose(second, 'the other long password')]);
    // One of them wins, and the other is told that its link is spent. Neither gets a 500.
    expect(both.map((response) => response.status).sort()).toEqual([204, 404]);
  });

  it('sends a working link every time, also when a job is repeated', async () => {
    await ask({ group: group.slug, email: account.email }).expect(202);
    gateway.loseNextAnswer = true;
    await expect(t.flushEvents()).rejects.toThrow('503');
    await t.flushEvents();

    expect(sent).toHaveLength(2);
    // With one key for both, a provider that took the first would drop the second.
    expect(keys[0]).not.toBe(keys[1]);
    // The first message did arrive, so its link has to work.
    await choose(tokenIn(sent[0])).expect(204);
    await signIn(NEW).expect(200);
    await choose(tokenIn(sent[1]), 'the other long password').expect(404);
  });

  it('sends one message per account in two minutes, whoever asks and from wherever', async () => {
    const body = { group: group.slug, email: account.email };
    for (let n = 0; n < 4; n += 1) await ask(body).expect(202);
    await t.flushEvents();
    await ask(body).expect(202);
    await t.flushEvents();
    expect(sent).toHaveLength(1);
    // Requests that were not answered do not push the next message further away.
    expect(await t.prisma.passwordReset.count()).toBe(1);

    const colleague = await t.make.staff(group, [], { email: 'colleague@example.com' });
    await ask({ ...body, email: colleague.account.email }).expect(202);
    await t.flushEvents();
    expect(sent.map((message) => message.to)).toEqual([account.email, colleague.account.email]);

    await minutesPass(3);
    await ask(body).expect(202);
    await t.flushEvents();
    expect(sent).toHaveLength(3);
    await choose(tokenIn(sent[0])).expect(204);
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

  describe('an invitation from another module', () => {
    const invite = (groupId: string, accountId: string) => {
      const ctx = systemContext(groupId, 'test');
      return t.app
        .get(Database)
        .transaction(ctx, (tx) => t.app.get(IdentityService).sendPasswordLink(ctx, tx, accountId));
    };
    const invited = () =>
      t.prisma.account.create({
        data: { clinicGroupId: group.id, kind: 'staff', email: 'new.nurse@example.com' },
      });

    it('says what it is, lasts seven days, and makes the account active', async () => {
      const { id, email } = await invited();
      await invite(group.id, id);
      await t.flushEvents();

      expect(sent).toMatchObject([{ to: email, subject: 'Your Wardline account is ready' }]);
      expect(sent[0]?.body).toContain('seven days');
      const [link] = await t.prisma.passwordReset.findMany();
      const days = (link!.expiresAt.getTime() - Date.now()) / (24 * 3_600_000);
      expect(days).toBeGreaterThan(6.99);
      expect(days).toBeLessThanOrEqual(7);

      await signIn(NEW, email).expect(401);
      await choose(tokenIn(sent[0])).expect(204);
      const { status } = await t.prisma.account.findUniqueOrThrow({ where: { id } });
      expect(status).toBe('active');
      await signIn(NEW, email).expect(200);
    });

    it('can be sent again at once, and both links work until one is used', async () => {
      const { id } = await invited();
      await invite(group.id, id);
      await invite(group.id, id);
      await t.flushEvents();
      expect(sent).toHaveLength(2);
      await choose(tokenIn(sent[0])).expect(204);
      await choose(tokenIn(sent[1]), 'the other long password').expect(404);
    });

    it('reaches nobody in another clinic group', async () => {
      const { id } = await invited();
      const elsewhere = await t.make.group();
      await invite(elsewhere.id, id);
      await t.flushEvents();
      expect(sent).toEqual([]);
      expect(await t.prisma.passwordReset.count()).toBe(0);
    });

    it('is the ordinary message, for one hour, when the account is already active', async () => {
      await invite(group.id, account.id);
      await t.flushEvents();
      expect(sent).toMatchObject([{ subject: 'Choose a new Wardline password' }]);
      const [link] = await t.prisma.passwordReset.findMany();
      expect(link!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(3_600_000);
    });
  });

  it('allows five requests a minute from one address', async () => {
    const from = nextAddress();
    const body = { group: group.slug, email: account.email };
    for (let n = 0; n < 5; n += 1) await ask(body, from).expect(202);
    expect((await ask(body, from).expect(429)).body.code).toBe('too-many-requests');
    await ask(body).expect(202);
  });
});
