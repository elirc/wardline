import { Controller, Get } from '@nestjs/common';
import { IdentityService } from '../../src/modules/identity';
import { Ctx, SignedIn } from '../../src/platform/access';
import { systemContext, type TenantContext } from '../../src/platform/context';
import { Database } from '../../src/platform/database';
import { startApp, type TestApp } from '../app';

@Controller('probe')
class ProbeController {
  @SignedIn()
  @Get('me')
  me(@Ctx() ctx: TenantContext) {
    return ctx;
  }
}

const MINUTE = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

describe('sessions', () => {
  let t: TestApp;
  const me = (cookie: string) => t.http().get('/api/v1/probe/me').set('Cookie', cookie);

  beforeAll(async () => {
    t = await startApp({ controllers: [ProbeController] });
  });
  afterAll(() => t.stop());
  beforeEach(() => t.reset());

  async function nurse() {
    const group = await t.make.group();
    const clinic = await t.make.clinic(group);
    const { account, staffMember } = await t.make.staff(group, [{ clinic, role: 'nurse' }]);
    return { group, clinic, account, staffMember, cookie: await t.cookieFor(account) };
  }

  it('turns the cookie into the person, their group and their roles', async () => {
    const { group, clinic, account, staffMember, cookie } = await nurse();
    const response = await me(cookie).expect(200);
    expect(response.body).toMatchObject({
      clinicGroupId: group.id,
      requestId: response.headers['x-request-id'],
      actor: {
        kind: 'staff',
        accountId: account.id,
        staffMemberId: staffMember.id,
        clinicRoles: [{ clinicId: clinic.id, role: 'nurse' }],
      },
    });
    const [session] = await t.prisma.session.findMany();
    expect(response.body.sessionId).toBe(session?.id);
  });

  it('refuses a cookie it did not issue', async () => {
    await nurse();
    await me('wl_session=not-a-real-token').expect(401);
    await t.http().get('/api/v1/probe/me').expect(401);
  });

  it('opens nothing before the second step', async () => {
    const { account } = await nurse();
    const response = await me(await t.cookieFor(account, { mfa: false })).expect(403);
    expect(response.body.code).toBe('mfa-required');
  });

  it('ends a staff session after 15 idle minutes, and keeps a busy one alive', async () => {
    const { cookie } = await nurse();
    await t.prisma.session.updateMany({ data: { lastSeenAt: ago(14 * MINUTE) } });
    await me(cookie).expect(200);
    const [session] = await t.prisma.session.findMany();
    expect(session!.lastSeenAt.getTime()).toBeGreaterThan(Date.now() - MINUTE);

    await t.prisma.session.updateMany({ data: { lastSeenAt: ago(16 * MINUTE) } });
    await me(cookie).expect(401);
  });

  it('ends a session after 12 hours however busy it was', async () => {
    const { cookie } = await nurse();
    await t.prisma.session.updateMany({ data: { expiresAt: ago(1_000) } });
    await me(cookie).expect(401);
  });

  it('reads roles on every request', async () => {
    const { group, clinic, staffMember, cookie } = await nurse();
    const other = await t.make.clinic(group);
    const day = (offset: number) => new Date(Date.now() + offset * 24 * 60 * MINUTE);
    await t.prisma.staffAssignment.createMany({
      data: [
        { role: 'billing' as const, startsOn: day(-30), endsOn: day(-2) },
        { role: 'clinic_admin' as const, startsOn: day(2) },
        { role: 'front_desk' as const, startsOn: day(-2), endsOn: day(2) },
      ].map((row) => ({
        ...row,
        clinicGroupId: group.id,
        staffMemberId: staffMember.id,
        clinicId: other.id,
      })),
    });
    const before = await me(cookie).expect(200);
    expect(before.body.actor.clinicRoles).toEqual([
      { clinicId: clinic.id, role: 'nurse' },
      { clinicId: other.id, role: 'front_desk' },
    ]);

    await t.prisma.staffAssignment.deleteMany({ where: { clinicId: clinic.id } });
    await t.prisma.clinic.update({ where: { id: other.id }, data: { status: 'closed' } });
    const after = await me(cookie).expect(200);
    expect(after.body.actor.clinicRoles).toEqual([]);
  });

  it('stops working when the account is disabled or the person has left', async () => {
    const first = await nurse();
    await t.prisma.account.update({
      where: { id: first.account.id },
      data: { status: 'disabled' },
    });
    await me(first.cookie).expect(401);

    const second = await nurse();
    await t.prisma.staffMember.update({
      where: { id: second.staffMember.id },
      data: { status: 'left' },
    });
    await me(second.cookie).expect(401);
  });

  it('lets an operator work in one clinic group at a time', async () => {
    const [operations, group] = [await t.make.group(), await t.make.group()];
    const operator = await t.prisma.account.create({
      data: {
        clinicGroupId: operations.id,
        kind: 'operator',
        status: 'active',
        email: 'operator@example.com',
      },
    });
    const response = await me(await t.cookieFor(operator, { group: group.id })).expect(200);
    expect(response.body).toMatchObject({
      clinicGroupId: group.id,
      actor: { kind: 'operator', accountId: operator.id },
    });
  });

  describe('ending every session of an account', () => {
    const endSessions = (ctx: TenantContext, accountId: string) =>
      t.app
        .get(Database)
        .transaction(ctx, (tx) => t.app.get(IdentityService).endSessions(ctx, tx, accountId));

    it('signs the person out everywhere, and nobody else', async () => {
      const leaver = await nurse();
      const laptop = await t.cookieFor(leaver.account);
      const colleague = await nurse();

      const ended = await endSessions(systemContext(leaver.group.id, 'test'), leaver.account.id);

      expect(ended).toBe(2);
      await me(leaver.cookie).expect(401);
      await me(laptop).expect(401);
      await me(colleague.cookie).expect(200);
    });

    it('happens only if the transaction around it commits', async () => {
      const { group, account, cookie } = await nurse();
      const ctx = systemContext(group.id, 'test');
      const work = t.app.get(Database).transaction(ctx, async (tx) => {
        await t.app.get(IdentityService).endSessions(ctx, tx, account.id);
        throw new Error('the change around it failed');
      });
      await expect(work).rejects.toThrow('the change around it failed');
      await me(cookie).expect(200);
    });

    it('cannot reach an account in another clinic group', async () => {
      const victim = await nurse();
      const elsewhere = await t.make.group();
      const ended = await endSessions(systemContext(elsewhere.id, 'test'), victim.account.id);
      expect(ended).toBe(0);
      await me(victim.cookie).expect(200);
    });
  });
});
