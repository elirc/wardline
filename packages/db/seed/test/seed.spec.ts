import { verify } from '@node-rs/argon2';
// By path, because `testing` depends on `db` and the reverse would be a circle.
import { openTestDatabase, type TestDatabase } from '../../../testing/src';
import { seed } from '../seed';
import { SMALL } from '../shape';

let db: TestDatabase;

beforeAll(async () => {
  db = await openTestDatabase();
});
beforeEach(() => db.reset());
afterAll(() => db.close());

const inserted = (counts: Awaited<ReturnType<typeof seed>>) =>
  Object.values(counts).reduce((sum, count) => sum + count.inserted, 0);

describe('seed', () => {
  it('inserts everything once, and nothing the second time', async () => {
    const first = await seed(db.prisma, SMALL);
    const second = await seed(db.prisma, SMALL);

    expect(first.clinicGroup).toEqual({ built: 3, inserted: 3 });
    expect(first.clinic).toEqual({ built: 3, inserted: 3 });
    expect(inserted(second)).toBe(0);
    expect(await db.prisma.clinic.count()).toBe(3);
    expect(await db.prisma.patient.count()).toBe(30);
    expect(await db.prisma.payer.count()).toBe(9);
    expect(await db.prisma.patientContact.count()).toBe(first.patientContact.built);
    expect(await db.prisma.insurancePolicy.count()).toBe(first.insurancePolicy.built);
    expect(first.insurancePolicy.built).toBeGreaterThan(15);
    expect(await db.prisma.patientRecordVersion.count()).toBe(
      60 + first.patientContact.built + first.insurancePolicy.built,
    );
    expect(await db.prisma.account.count()).toBe(first.account.built);
  });

  it('leaves a changed row alone, and puts back a missing one', async () => {
    await seed(db.prisma, SMALL);
    const [kept, gone] = await db.prisma.staffAssignment.findMany({ orderBy: { id: 'asc' } });
    await db.prisma.clinic.updateMany({ data: { city: 'Moved' } });
    await db.prisma.staffAssignment.delete({ where: { id: gone?.id } });

    const again = await seed(db.prisma, SMALL);

    expect(inserted(again)).toBe(1);
    expect(await db.prisma.clinic.count({ where: { city: 'Moved' } })).toBe(3);
    const ids = await db.prisma.staffAssignment.findMany({ select: { id: true } });
    expect(ids).toEqual(expect.arrayContaining([{ id: kept?.id }, { id: gone?.id }]));
  });

  it('stops with a reason when the database holds a group that it did not build', async () => {
    await db.prisma.clinicGroup.create({ data: { slug: 'north-shore', name: 'Somebody else' } });

    await expect(seed(db.prisma, SMALL)).rejects.toThrow(/clinicGroup clashes .* another ID/);
    expect(await db.prisma.clinic.count()).toBe(0);
  });

  it('lets everyone sign in with the demo password', async () => {
    await seed(db.prisma, SMALL);
    const accounts = await db.prisma.account.findMany();

    expect(accounts.every((account) => account.status === 'active')).toBe(true);
    for (const hash of new Set(accounts.map((account) => account.passwordHash))) {
      expect(await verify(hash ?? '', 'wardline-demo')).toBe(true);
    }
  });
});
