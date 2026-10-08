import { AuditService } from '../../src/platform/audit';
import { systemContext, type TenantContext } from '../../src/platform/context';
import { Database } from '../../src/platform/database';
import { startApp, type TestApp } from '../app';

describe('what an audit entry says about a change', () => {
  let t: TestApp;
  let audit: AuditService;
  let db: Database;
  let ctx: TenantContext;
  const CLINIC = '0197a5b0-0000-7000-8000-00000000000c';
  const STAFF = '0197a5b0-0000-7000-8000-00000000000d';

  beforeAll(async () => {
    t = await startApp();
    audit = t.app.get(AuditService);
    db = t.app.get(Database);
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    ctx = systemContext((await t.make.group()).id, 'test');
  });

  const staffChange = { resourceType: 'staff-member', resourceId: STAFF } as const;

  it('keeps which role was given, and where', async () => {
    await audit.record(ctx, db.for(ctx), {
      ...staffChange,
      action: 'staff:manage',
      clinicId: CLINIC,
      detail: { change: 'given', role: 'nurse', clinicId: CLINIC },
    });
    await audit.record(ctx, db.for(ctx), {
      ...staffChange,
      action: 'staff:manage',
      detail: { change: 'left' },
    });
    const rows = await t.prisma.auditEvent.findMany({ orderBy: { id: 'asc' } });
    expect(rows.map((row) => row.detail)).toEqual([
      { change: 'given', role: 'nurse', clinicId: CLINIC },
      { change: 'left' },
    ]);
    expect(rows[0]).toMatchObject({ action: 'staff:manage', resourceId: STAFF, clinicId: CLINIC });
  });

  it('can be asked who gave a role at a clinic', async () => {
    for (const change of ['given', 'taken'] as const) {
      await audit.record(ctx, db.for(ctx), {
        ...staffChange,
        action: 'staff:manage',
        detail: { change, role: 'physician', clinicId: CLINIC },
      });
    }
    const given = await t.prisma.auditEvent.findMany({
      where: { detail: { path: ['change'], equals: 'given' } },
    });
    expect(given).toHaveLength(1);
  });

  it('leaves the detail empty for an entry that has none', async () => {
    await audit.record(ctx, db.for(ctx), { ...staffChange, action: 'staff:read' });
    expect((await t.prisma.auditEvent.findFirstOrThrow()).detail).toBeNull();
  });

  it('keeps another group from reading the detail', async () => {
    await audit.record(ctx, db.for(ctx), {
      ...staffChange,
      action: 'staff:manage',
      detail: { change: 'invited' },
    });
    const other = systemContext((await t.make.group()).id, 'test');
    expect(await db.for(other).auditEvent.count()).toBe(0);
    expect(await db.for(ctx).auditEvent.count()).toBe(1);
  });

  it.each([
    ['a sentence', 'Asked for by Jane Example on the phone'],
    ['a date', '1984-03-07T00:00:00Z and more'],
    ['nothing', ''],
  ])('refuses %s where an ID belongs, and records nothing', async (_what, clinicId) => {
    const entry = audit.record(ctx, db.for(ctx), {
      ...staffChange,
      action: 'staff:manage',
      detail: { change: 'given', role: 'nurse', clinicId },
    });
    await expect(entry).rejects.toThrow('codes and IDs');
    expect(await t.prisma.auditEvent.count()).toBe(0);
  });

  it('refuses a value that is not text, however it got past the compiler', async () => {
    const detail = { change: 'given', role: 'nurse', clinicId: { nested: 'object' } };
    const entry = audit.record(ctx, db.for(ctx), {
      ...staffChange,
      action: 'staff:manage',
      detail: detail as never,
    });
    await expect(entry).rejects.toThrow('codes and IDs');
  });

  // These never run. The compiler checks them: each line must be an error, or the build fails.
  it('does not compile with a key or an action that is not on the list', () => {
    const rejectedByTheCompiler = () => [
      audit.record(ctx, db.for(ctx), {
        ...staffChange,
        action: 'staff:manage',
        // @ts-expect-error a note is free text, and the type has no such key
        detail: { change: 'left', note: 'x' },
      }),
      audit.record(ctx, db.for(ctx), {
        ...staffChange,
        action: 'staff:manage',
        // @ts-expect-error a code that is not on the list
        detail: { change: 'promoted' },
      }),
      audit.record(ctx, db.for(ctx), {
        ...staffChange,
        action: 'staff:manage',
        // @ts-expect-error a role given without saying which
        detail: { change: 'given' },
      }),
      audit.record(ctx, db.for(ctx), {
        ...staffChange,
        action: 'patient:read',
        // @ts-expect-error reading a patient has no detail
        detail: { change: 'left' },
      }),
    ];
    expect(rejectedByTheCompiler).toBeInstanceOf(Function);
  });
});
