import { createHash, randomBytes } from 'node:crypto';
import type { Account, ClinicGroup } from '@wardline/db';
import { IdentityCleanUp } from '../../src/modules/identity/clean-up';
import { EventRegistry } from '../../src/platform/events';
import { startApp, type TestApp } from '../app';

const HOUR = 3_600_000;
const NOW = new Date('2026-12-10T03:00:00Z');
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const token = () => randomBytes(32).toString('base64url');

describe('the nightly clean-up of identity', () => {
  let t: TestApp;
  let cleanUp: IdentityCleanUp;
  let groups: ClinicGroup[];
  let accounts: Account[];

  beforeAll(async () => {
    t = await startApp();
    cleanUp = t.app.get(IdentityCleanUp);
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    // One account in each of two clinic groups. The job visits every group.
    groups = [await t.make.group(), await t.make.group()];
    accounts = [];
    for (const group of groups) accounts.push((await t.make.staff(group)).account);
  });

  const session = (account: Account, expiresAt: Date, data: { revokedAt?: Date } = {}) =>
    t.prisma.session.create({
      data: {
        clinicGroupId: account.clinicGroupId,
        accountId: account.id,
        tokenHash: hash(token()),
        mfaVerifiedAt: at(-13),
        expiresAt,
        ...data,
      },
    });
  const reset = (account: Account, expiresAt: Date, data: { usedAt?: Date } = {}) =>
    t.prisma.passwordReset.create({
      data: {
        clinicGroupId: account.clinicGroupId,
        accountId: account.id,
        tokenHash: hash(token()),
        expiresAt,
        ...data,
      },
    });
  const factor = (account: Account, codeExpiresAt: Date | null) =>
    t.prisma.mfaFactor.create({
      data: {
        clinicGroupId: account.clinicGroupId,
        accountId: account.id,
        codeHash: codeExpiresAt ? hash('a code') : null,
        codeExpiresAt,
        attemptsLeft: codeExpiresAt ? 3 : 0,
      },
    });
  const ids = (rows: { id: string }[]) => rows.map(({ id }) => id).sort();

  it('deletes sessions past their end, in every group, and keeps the rest', async () => {
    const [ours, theirs] = accounts as [Account, Account];
    const gone = [await session(ours, at(-1)), await session(theirs, at(-30))];
    const kept = [
      await session(ours, at(1)),
      await session(theirs, at(11)),
      // Signed out, and not at its end yet. It goes when the others of its day go.
      await session(ours, at(2), { revokedAt: at(-3) }),
    ];

    const done = await cleanUp.run(NOW);

    expect(done).toEqual({ sessions: 2, passwordResets: 0, codes: 0 });
    const left = await t.prisma.session.findMany();
    expect(ids(left)).toEqual(ids(kept));
    expect(ids(left)).not.toEqual(expect.arrayContaining(ids(gone)));
  });

  it('deletes reset links and invitations past their end, used or not', async () => {
    const [ours, theirs] = accounts as [Account, Account];
    await reset(ours, at(-1));
    await reset(theirs, at(-2), { usedAt: at(-2.5) });
    const kept = [
      // An invitation with days to go, and a link that was used a moment ago.
      await reset(theirs, at(100)),
      await reset(ours, at(0.5), { usedAt: at(-0.1) }),
    ];

    const done = await cleanUp.run(NOW);

    expect(done).toEqual({ sessions: 0, passwordResets: 2, codes: 0 });
    expect(ids(await t.prisma.passwordReset.findMany())).toEqual(ids(kept));
  });

  it('forgets a sign-in code once no sign-in can still be waiting for it', async () => {
    const [ours, theirs] = accounts as [Account, Account];
    const { account: third } = await t.make.staff(groups[0]!);
    const { account: fourth } = await t.make.staff(groups[1]!);
    const old = await factor(ours, at(-13));
    // Ran out an hour ago. The session it was sent for may still be open, and a wrong try
    // there must still be told that the code is spent.
    const recent = await factor(theirs, at(-1));
    const live = await factor(third, at(0.1));
    const unused = await factor(fourth, null);

    const done = await cleanUp.run(NOW);

    expect(done).toEqual({ sessions: 0, passwordResets: 0, codes: 1 });
    const rows = await t.prisma.mfaFactor.findMany();
    const row = (id: string) => rows.find((found) => found.id === id);
    // The factor itself stays: an account has one for good.
    expect(rows).toHaveLength(4);
    expect(row(old.id)).toMatchObject({ codeHash: null, codeExpiresAt: null, attemptsLeft: 0 });
    expect(row(recent.id)).toEqual(recent);
    expect(row(live.id)).toEqual(live);
    expect(row(unused.id)).toEqual(unused);
  });

  it('leaves everything else alone', async () => {
    const [ours] = accounts as [Account, Account];
    const expired = await session(ours, at(-1));
    const client = await t.prisma.serviceClient.create({
      data: { clinicGroupId: ours.clinicGroupId, name: 'warehouse', permissions: ['clinic:read'] },
    });
    // Keys that no longer work stay, so that the audit log can name whoever still uses one.
    for (const data of [{ expiresAt: at(-50) }, { revokedAt: at(-50) }]) {
      await t.prisma.serviceClientKey.create({
        data: {
          clinicGroupId: ours.clinicGroupId,
          serviceClientId: client.id,
          keyHash: hash(token()),
          prefix: 'wl_test',
          ...data,
        },
      });
    }
    await t.prisma.auditEvent.create({
      data: {
        clinicGroupId: ours.clinicGroupId,
        actorKind: 'staff',
        actorAccountId: ours.id,
        sessionId: expired.id,
        action: 'clinic:read',
        resourceType: 'route',
        occurredAt: at(-2),
      },
    });
    await t.prisma.outboxEvent.create({
      data: { clinicGroupId: ours.clinicGroupId, type: 'account.locked', payload: {} },
    });
    const count = async () => ({
      groups: await t.prisma.clinicGroup.count(),
      accounts: await t.prisma.account.count(),
      staff: await t.prisma.staffMember.count(),
      clients: await t.prisma.serviceClient.count(),
      keys: await t.prisma.serviceClientKey.count(),
      audit: await t.prisma.auditEvent.count(),
      outbox: await t.prisma.outboxEvent.count(),
    });
    const before = await count();

    await cleanUp.run(NOW);

    expect(await count()).toEqual(before);
    // The audit event outlives the session it speaks of.
    expect(await t.prisma.auditEvent.findMany()).toMatchObject([{ sessionId: expired.id }]);
    expect(await t.prisma.session.count()).toBe(0);
  });

  it('works through more rows than fit in one batch', async () => {
    const [ours, theirs] = accounts as [Account, Account];
    for (let n = 0; n < 7; n += 1) await session(n % 2 ? ours : theirs, at(-1 - n));
    for (let n = 0; n < 6; n += 1) await reset(ours, at(-1));
    const kept = await session(ours, at(1));

    const done = await cleanUp.run(NOW, 3);

    expect(done).toEqual({ sessions: 7, passwordResets: 6, codes: 0 });
    expect(ids(await t.prisma.session.findMany())).toEqual([kept.id]);
  });

  it('is safe to repeat, and to run twice at once', async () => {
    const [ours, theirs] = accounts as [Account, Account];
    for (let n = 0; n < 20; n += 1) await session(n % 2 ? ours : theirs, at(-1));
    await reset(ours, at(-1));
    await factor(ours, at(-20));
    const kept = await session(theirs, at(1));

    const both = await Promise.all([cleanUp.run(NOW, 4), cleanUp.run(NOW, 4)]);
    // Each row was handled by exactly one of the two.
    expect(both[0].sessions + both[1].sessions).toBe(20);
    expect(both[0].passwordResets + both[1].passwordResets).toBe(1);
    expect(both[0].codes + both[1].codes).toBe(1);

    expect(await cleanUp.run(NOW)).toEqual({ sessions: 0, passwordResets: 0, codes: 0 });
    expect(ids(await t.prisma.session.findMany())).toEqual([kept.id]);
    expect(await t.prisma.mfaFactor.count()).toBe(1);
  });

  it('does not wait for a row that a request is working on', async () => {
    const [ours, theirs] = accounts as [Account, Account];
    const busy = await session(ours, at(-1));
    await session(theirs, at(-1));
    const busyReset = await reset(ours, at(-1));

    // A second connection holds both rows, as a sign-out or a reset in progress would. If
    // the clean-up waited for them, this transaction would time out.
    await t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM sessions WHERE id = ${busy.id}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM password_resets WHERE id = ${busyReset.id}::uuid FOR UPDATE`;
      expect(await cleanUp.run(NOW)).toEqual({ sessions: 1, passwordResets: 0, codes: 0 });
    });
    expect(ids(await t.prisma.session.findMany())).toEqual([busy.id]);

    // The next night finds them.
    expect(await cleanUp.run(NOW)).toEqual({ sessions: 1, passwordResets: 1, codes: 0 });
  });

  it('changes nothing for whoever still holds an old cookie or link', async () => {
    const [ours] = accounts as [Account, Account];
    const [cookie, link] = [token(), token()];
    await t.prisma.session.create({
      data: {
        clinicGroupId: ours.clinicGroupId,
        accountId: ours.id,
        tokenHash: hash(cookie),
        mfaVerifiedAt: new Date(),
        expiresAt: new Date(Date.now() - HOUR),
      },
    });
    await t.prisma.passwordReset.create({
      data: {
        clinicGroupId: ours.clinicGroupId,
        accountId: ours.id,
        tokenHash: hash(link),
        expiresAt: new Date(Date.now() - HOUR),
      },
    });
    const me = () => t.http().get('/api/v1/session').set('Cookie', `wl_session=${cookie}`);
    const choose = () =>
      t.http().post(`/api/v1/password-resets/${link}`).send({ password: 'a new long password' });
    await me().expect(401);
    await choose().expect(404);

    expect(await cleanUp.run()).toEqual({ sessions: 1, passwordResets: 1, codes: 0 });

    // The same answers as before the rows went.
    await me().expect(401);
    await choose().expect(404);
  });

  it('is scheduled once a day', () => {
    const job = t.app.get(EventRegistry).scan().scheduled.get('identity.clean-up');
    expect(job?.everyMs).toBe(24 * HOUR);
  });
});
