import { AuditService } from '../../src/platform/audit';
import { systemContext } from '../../src/platform/context';
import { Database } from '../../src/platform/database';
import { startApp, type TestApp } from '../app';

describe('tenancy and audit in the database', () => {
  let t: TestApp;
  let db: Database;
  beforeAll(async () => {
    t = await startApp();
    db = t.app.get(Database);
  });
  afterAll(() => t.stop());
  beforeEach(() => t.reset());

  it('shows one group only its own rows, inside and outside a transaction', async () => {
    const [ours, theirs] = [await t.make.group(), await t.make.group()];
    const clinic = await t.make.clinic(ours);
    const foreign = await t.make.clinic(theirs);
    const ctx = systemContext(ours.id, 'test');

    expect((await db.for(ctx).clinic.findMany()).map((row) => row.id)).toEqual([clinic.id]);
    expect(await db.for(ctx).clinic.findUnique({ where: { id: foreign.id } })).toBeNull();
    expect(await db.for(ctx).clinic.count({ where: { clinicGroupId: theirs.id } })).toBe(0);
    await db.transaction(ctx, async (tx) => {
      expect(await tx.clinic.count()).toBe(1);
      const { count } = await tx.clinic.updateMany({ data: { name: 'Renamed' } });
      expect(count).toBe(1);
    });
    expect((await t.prisma.clinic.findUniqueOrThrow({ where: { id: foreign.id } })).name).toBe(
      foreign.name,
    );
  });

  it('hides other groups themselves, and what hangs off them', async () => {
    const [ours, theirs] = [await t.make.group(), await t.make.group()];
    await t.make.clinic(theirs);
    const scoped = db.for(systemContext(ours.id, 'test'));

    const groups = await scoped.clinicGroup.findMany({ include: { clinics: true } });
    expect(groups.map((group) => group.id)).toEqual([ours.id]);
    const rename = { where: { id: theirs.id }, data: { name: 'Taken over' } };
    await expect(scoped.clinicGroup.update(rename)).rejects.toMatchObject({ code: 'P2025' });
    await expect(async () =>
      scoped.clinicGroup.create({ data: { slug: 'new', name: 'New' } }),
    ).rejects.toThrow('cannot be created');
  });

  it('refuses to move a row between groups through a relation', async () => {
    const [ours, theirs] = [await t.make.group(), await t.make.group()];
    const clinic = await t.make.clinic(ours);
    const { account } = await t.make.staff(ours);
    const { account: foreign } = await t.make.staff(theirs);
    const reset = await t.prisma.passwordReset.create({
      data: {
        clinicGroupId: theirs.id,
        accountId: foreign.id,
        tokenHash: 'synthetic',
        expiresAt: new Date(),
      },
    });
    const ctx = systemContext(ours.id, 'test');
    const steal = {
      where: { id: account.id },
      data: { passwordResets: { connect: { id: reset.id } } },
    };
    await expect(async () => db.for(ctx).account.update(steal)).rejects.toThrow('ID column');
    await expect(db.transaction(ctx, (tx) => tx.account.update(steal))).rejects.toThrow(
      'ID column',
    );
    await expect(async () =>
      db.for(ctx).clinic.update({
        where: { id: clinic.id },
        data: { clinicGroup: { connect: { id: theirs.id } } },
      }),
    ).rejects.toThrow('ID column');
    await expect(async () =>
      db.for(ctx).clinic.update({
        where: { id: clinic.id },
        data: { clinicGroup: { create: { slug: 'new', name: 'New' } } },
      }),
    ).rejects.toThrow('cannot be created');
    expect(await t.prisma.passwordReset.findUnique({ where: { id: reset.id } })).toMatchObject({
      clinicGroupId: theirs.id,
      accountId: foreign.id,
    });
  });

  it('cannot point at a row in another group, whatever the code does', async () => {
    const [ours, theirs] = [await t.make.group(), await t.make.group()];
    const foreignClinic = await t.make.clinic(theirs);
    const { staffMember } = await t.make.staff(ours);
    const assign = t.prisma.staffAssignment.create({
      data: {
        clinicGroupId: ours.id,
        staffMemberId: staffMember.id,
        clinicId: foreignClinic.id,
        role: 'nurse',
        startsOn: new Date('2026-01-01'),
      },
    });
    await expect(assign).rejects.toMatchObject({ code: 'P2003' });
  });

  it('adds audit rows and never changes them', async () => {
    const group = await t.make.group();
    const ctx = systemContext(group.id, 'test');
    await t.app.get(AuditService).record(ctx, db.for(ctx), {
      action: 'patient:read',
      resourceType: 'patient',
      fieldGroups: ['identity'],
    });
    const rows = await db.for(ctx).auditEvent.findMany();
    expect(rows).toMatchObject([{ actorKind: 'system', fieldGroups: ['identity'] }]);

    const where = { id: rows[0]!.id };
    await expect(
      db.for(ctx).auditEvent.updateMany({ where, data: { action: 'x' } }),
    ).rejects.toThrow(/permission denied/);
    await expect(db.for(ctx).auditEvent.deleteMany({ where })).rejects.toThrow(/permission denied/);
  });

  it('cannot rewrite the history of migrations', async () => {
    const [role] = await t.prisma.$queryRaw<{ allowed: boolean }[]>`
      SELECT has_table_privilege('wardline_app', '_prisma_migrations', 'SELECT, UPDATE') AS allowed`;
    expect(role).toEqual({ allowed: false });
  });

  it('adds the same audit partitions in every time zone', async () => {
    const bounds = async (zone: string) => {
      const [row] = await t.prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE '${zone}'`);
        await tx.$executeRaw`SELECT ensure_audit_partitions('2030-02-01'::date, 3)`;
        await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE 'UTC'`);
        return tx.$queryRaw<{ list: string }[]>`
          SELECT string_agg(pg_get_expr(relpartbound, oid), ' ' ORDER BY relname) AS list
          FROM pg_class WHERE relname LIKE 'audit_events_2030_%' AND relkind = 'r'`;
      });
      await t.prisma.$executeRawUnsafe(
        'DROP TABLE audit.audit_events_2030_02, audit.audit_events_2030_03, audit.audit_events_2030_04',
      );
      return row?.list;
    };
    const utc = await bounds('UTC');
    expect(utc).toContain("FROM ('2030-03-01 00:00:00+00') TO ('2030-04-01 00:00:00+00')");
    expect(await bounds('America/Los_Angeles')).toBe(utc);
  });

  it('only accepts lower-case email addresses', async () => {
    const group = await t.make.group();
    await expect(t.make.staff(group, [], { email: 'Someone@example.com' })).rejects.toThrow();
  });
});
