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

  describe('refuses, and records nothing,', () => {
    const refused = async (entry: Promise<void>) => {
      await expect(entry).rejects.toThrow('listed for its action');
      expect(await t.prisma.auditEvent.count()).toBe(0);
    };
    const given = (detail: object) =>
      audit.record(ctx, db.for(ctx), {
        ...staffChange,
        action: 'staff:manage',
        detail: detail as never,
      });

    it.each([
      ['a date of birth', '1984-03-07'],
      ['a name of one word', 'Lovelace'],
      ['a record number', 'P00012345'],
      ['a sentence', 'Asked for by Jane Example on the phone'],
      ['nothing', ''],
    ])('%s where an ID belongs', async (_what, clinicId) => {
      // No cast here: to the compiler an ID is any string, so only the check can refuse it.
      await refused(
        audit.record(ctx, db.for(ctx), {
          ...staffChange,
          action: 'staff:manage',
          detail: { change: 'given', role: 'nurse', clinicId },
        }),
      );
    });

    it('a key that is not on the list, in a variable that the compiler lets through', async () => {
      const detail = { change: 'left' as const, note: 'Lovelace' };
      await refused(
        audit.record(ctx, db.for(ctx), { ...staffChange, action: 'staff:manage', detail }),
      );
    });

    it('a role that is not on the list', async () => {
      await refused(given({ change: 'given', role: 'head_of_everything', clinicId: CLINIC }));
    });

    it('a code that is not on the list', async () => {
      await refused(given({ change: 'promoted' }));
    });

    it('a shape with a key missing, or with the keys of two shapes mixed', async () => {
      await refused(given({ change: 'given', role: 'nurse' }));
      await refused(given({ change: 'left', role: 'nurse', clinicId: CLINIC }));
      await refused(given({}));
    });

    it('a value that is not text', async () => {
      await refused(given({ change: 'given', role: 'nurse', clinicId: { nested: CLINIC } }));
      await refused(given({ change: ['left'] }));
    });

    it('a detail on an action that has none, or a key borrowed from every object', async () => {
      await refused(
        audit.record(ctx, db.for(ctx), {
          ...staffChange,
          action: 'staff:read',
          detail: { change: 'left' } as never,
        }),
      );
      await refused(given({ toString: 'left' }));
    });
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
