import { createHash } from 'node:crypto';
import { Controller, Get } from '@nestjs/common';
import type { Account, ClinicGroup } from '@wardline/db';
import { Ctx, RequirePermission, SignedIn } from '../../src/platform/access';
import type { TenantContext } from '../../src/platform/context';
import { startApp, STAFF_ORIGIN, type TestApp } from '../app';

/** Routes for a key to call. The real ones for clinics and reports come with their modules. */
@Controller('probe')
class ProbeController {
  @RequirePermission('clinic:read')
  @Get('clinics')
  clinics(@Ctx() ctx: TenantContext) {
    return { group: ctx.clinicGroupId, actor: ctx.actor };
  }

  @RequirePermission('report.operations:read')
  @Get('report')
  report() {
    return { ok: true };
  }

  @RequirePermission('patient:read')
  @Get('patients')
  patients() {
    return { ok: true };
  }

  @SignedIn()
  @Get('me')
  me() {
    return { ok: true };
  }
}

const CLIENTS = '/api/v1/service-clients';
const CLINICS = '/api/v1/probe/clinics';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe('service clients', () => {
  let t: TestApp;
  let ours: ClinicGroup;
  let theirs: ClinicGroup;
  let operator: Account;
  /** A system admin at work in our group, and in the other one. */
  let admin: string;
  let adminThere: string;

  const as = (cookie: string) => ({
    list: () => t.http().get(CLIENTS).set('Cookie', cookie),
    create: (body: object) =>
      t.http().post(CLIENTS).set('Cookie', cookie).set('Origin', STAFF_ORIGIN).send(body),
    issueKey: (id: string, body: object = {}) =>
      t
        .http()
        .post(`${CLIENTS}/${id}/keys`)
        .set('Cookie', cookie)
        .set('Origin', STAFF_ORIGIN)
        .send(body),
    revokeKey: (id: string, keyId: string) =>
      t
        .http()
        .delete(`${CLIENTS}/${id}/keys/${keyId}`)
        .set('Cookie', cookie)
        .set('Origin', STAFF_ORIGIN),
    revoke: (id: string) =>
      t.http().delete(`${CLIENTS}/${id}`).set('Cookie', cookie).set('Origin', STAFF_ORIGIN),
  });
  const call = (key: string, path = CLINICS) =>
    t.http().get(path).set('Authorization', `Bearer ${key}`);
  /** A client in our group that may read clinics, and its first key. */
  async function reporting(name = 'reporting-warehouse') {
    const { body } = await as(admin)
      .create({ name, permissions: ['clinic:read'] })
      .expect(201);
    return { id: body.client.id as string, key: body.key as string, client: body.client };
  }
  const refusals = () =>
    t.prisma.auditEvent.findMany({
      where: { outcome: 'denied' },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });

  beforeAll(async () => {
    t = await startApp({ controllers: [ProbeController] });
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    const operations = await t.make.group({ slug: 'wardline-operations' });
    [ours, theirs] = [await t.make.group(), await t.make.group()];
    operator = await t.prisma.account.create({
      data: {
        clinicGroupId: operations.id,
        kind: 'operator',
        status: 'active',
        email: 'operator@example.com',
      },
    });
    admin = await t.cookieFor(operator, { group: ours.id });
    adminThere = await t.cookieFor(operator, { group: theirs.id });
  });

  describe('making one', () => {
    it('shows the key once, and stores only its hash', async () => {
      const response = await as(admin)
        .create({ name: 'reporting-warehouse', permissions: ['clinic:read', 'clinic:read'] })
        .expect(201);
      const { client, key } = response.body;
      expect(key).toMatch(/^wl_[\w-]{43}$/);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(client).toMatchObject({
        name: 'reporting-warehouse',
        permissions: ['clinic:read'],
        revokedAt: null,
        keys: [{ prefix: key.slice(0, 7), expiresAt: null, revokedAt: null, lastUsedAt: null }],
      });

      const stored = await t.prisma.serviceClientKey.findMany();
      expect(stored).toMatchObject([{ keyHash: sha256(key), clinicGroupId: ours.id }]);
      expect(JSON.stringify([stored, await t.prisma.serviceClient.findMany()])).not.toContain(key);

      const listed = await as(admin).list().expect(200);
      expect(listed.body).toMatchObject({ items: [{ id: client.id }], nextCursor: null });
      expect(listed.text).not.toContain(key);
      expect(listed.text).not.toContain(sha256(key));
    });

    it('accepts only the permissions a key may hold', async () => {
      const refused = await as(admin)
        .create({ name: 'curious', permissions: ['clinic:read', 'patient:read'] })
        .expect(400);
      expect(refused.body.code).toBe('invalid-request');
      await as(admin).create({ name: 'curious', permissions: [] }).expect(400);
      expect(await t.prisma.serviceClient.count()).toBe(0);
    });

    it('is for system admins only', async () => {
      const clinic = await t.make.clinic(ours);
      const { account } = await t.make.staff(ours, [{ clinic, role: 'clinic_admin' }]);
      const clinicAdmin = await t.cookieFor(account);
      const body = { name: 'mine', permissions: ['clinic:read'] };

      await as(clinicAdmin).create(body).expect(403);
      await as(clinicAdmin).list().expect(403);
      await t.http().post(CLIENTS).send(body).expect(401);
      // A key cannot make keys.
      const { key } = await reporting();
      await call(key, CLIENTS).expect(403);
      expect(await t.prisma.serviceClient.count()).toBe(1);
    });

    it('never gives a name out twice in one group, and leaves other groups their own', async () => {
      const { id } = await reporting('warehouse');
      const body = { name: 'warehouse', permissions: ['clinic:read'] };
      const taken = await as(admin).create(body).expect(409);
      expect(taken.body.code).toBe('service-client-name-taken');
      await as(admin).revoke(id).expect(204);
      await as(admin).create(body).expect(409);

      await as(adminThere).create(body).expect(201);
    });

    it('leaves a trace of who made, replaced and revoked', async () => {
      const { id, client } = await reporting();
      await as(admin).issueKey(id).expect(201);
      await as(admin).revokeKey(id, client.keys[0].id).expect(204);
      await as(admin).revoke(id).expect(204);

      const events = await t.prisma.auditEvent.findMany();
      expect(events).toHaveLength(4);
      for (const event of events) {
        expect(event).toMatchObject({
          clinicGroupId: ours.id,
          actorAccountId: operator.id,
          actorClientId: null,
          action: 'service-client:manage',
          resourceType: 'service-client',
          resourceId: id,
          outcome: 'allowed',
        });
      }
    });
  });

  describe('calling with a key', () => {
    it("acts as the client, in the client's own group", async () => {
      const { id, key } = await reporting();
      const response = await call(key).expect(200);
      expect(response.body).toEqual({
        group: ours.id,
        actor: { kind: 'service', clientId: id, permissions: ['clinic:read'] },
      });
      const [stored] = await t.prisma.serviceClientKey.findMany();
      expect(stored?.lastUsedAt).toBeInstanceOf(Date);
    });

    it('reads the clinics of its own group, and changes none', async () => {
      const here = await t.make.clinic(ours, { name: 'Harbour' });
      await t.make.clinic(theirs, { name: 'Elsewhere' });
      const { id, key } = await reporting();

      const { items } = (await call(key, '/api/v1/clinics').expect(200)).body;
      expect(items.map((clinic: { name: string }) => clinic.name)).toEqual(['Harbour']);

      await t
        .http()
        .patch(`/api/v1/clinics/${here.id}`)
        .set('Authorization', `Bearer ${key}`)
        .send({ name: 'Renamed', version: 1 })
        .expect(403);
      expect(await refusals()).toMatchObject([{ actorClientId: id, action: 'clinic:update' }]);
      expect((await t.prisma.clinic.findUniqueOrThrow({ where: { id: here.id } })).name).toBe(
        'Harbour',
      );
    });

    it('refuses what the client does not hold, and the audit log says which client asked', async () => {
      const { id, key } = await reporting();
      await call(key, '/api/v1/probe/report').expect(403);
      // Routes for whoever is signed in are about a person.
      await call(key, '/api/v1/probe/me').expect(403);

      expect(await refusals()).toMatchObject([
        {
          clinicGroupId: ours.id,
          actorKind: 'service',
          actorClientId: id,
          actorAccountId: null,
          action: 'report.operations:read',
        },
        { actorClientId: id, action: 'route:use' },
      ]);
    });

    it('cannot reach patient data, even if its row says it can', async () => {
      const { id, key } = await reporting();
      await t.prisma.serviceClient.update({
        where: { id },
        data: { permissions: ['clinic:read', 'patient:read'] },
      });
      await call(key, '/api/v1/probe/patients').expect(403);
      expect((await call(key).expect(200)).body.actor.permissions).toEqual(['clinic:read']);
    });

    it('gives one answer for every key that does not work, and names only clients it knows', async () => {
      const unknown = await call(`wl_${'a'.repeat(43)}`).expect(401);
      expect(unknown.body).toMatchObject({ status: 401, code: 'invalid-api-key' });
      await t.http().get(CLINICS).set('Authorization', 'Basic b3BlcmF0b3I6eA==').expect(401);
      await t.http().get(CLINICS).set('Authorization', 'Bearer ').expect(401);
      // There is no client to name and no group to file it under.
      expect(await refusals()).toEqual([]);

      const { id, key } = await reporting();
      await as(admin).revoke(id).expect(204);
      const revoked = await call(key).expect(401);
      expect(revoked.body.code).toBe('invalid-api-key');
      expect(await refusals()).toMatchObject([
        { clinicGroupId: ours.id, actorKind: 'service', actorClientId: id, action: 'clinic:read' },
      ]);
    });

    it('is judged by the key alone when a session cookie comes with it', async () => {
      const clinic = await t.make.clinic(ours);
      const { account } = await t.make.staff(ours, [{ clinic, role: 'nurse' }]);
      const nurse = await t.cookieFor(account);
      await t.http().get(CLINICS).set('Cookie', nurse).expect(200);
      await call(`wl_${'b'.repeat(43)}`)
        .set('Cookie', nurse)
        .expect(401);
    });
  });

  describe('replacing and revoking', () => {
    it('replaces a key without a gap: both work until the old one runs out', async () => {
      const { id, key: old, client } = await reporting();
      const before = Date.now();
      const response = await as(admin).issueKey(id).expect(201);
      const { key: fresh } = response.body;
      expect(fresh).not.toBe(old);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body.client.keys).toHaveLength(2);

      await call(old).expect(200);
      await call(fresh).expect(200);
      const oldRow = await t.prisma.serviceClientKey.findUniqueOrThrow({
        where: { id: client.keys[0].id },
      });
      const day = 24 * 3_600_000;
      expect(oldRow.expiresAt!.getTime()).toBeGreaterThanOrEqual(before + day);
      expect(oldRow.expiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + day);

      // A day later.
      await t.prisma.serviceClientKey.update({
        where: { id: oldRow.id },
        data: { expiresAt: new Date(Date.now() - 1_000) },
      });
      await call(old).expect(401);
      await call(fresh).expect(200);
      // Whoever forgot to change over shows up by name.
      expect(await refusals()).toMatchObject([{ actorClientId: id, action: 'clinic:read' }]);
    });

    it('never lengthens the life of a key that already ends sooner', async () => {
      const { id, key: first } = await reporting();
      const second = (await as(admin).issueKey(id, { overlapHours: 1 }).expect(201)).body;
      const third = (await as(admin).issueKey(id, { overlapHours: 48 }).expect(201)).body;
      const rows = await t.prisma.serviceClientKey.findMany({ orderBy: { id: 'asc' } });
      const hours = rows.map(({ expiresAt }) =>
        expiresAt ? Math.round((expiresAt.getTime() - Date.now()) / 3_600_000) : null,
      );
      expect(hours).toEqual([1, 48, null]);
      for (const key of [first, second.key, third.key]) await call(key).expect(200);
    });

    it('ends the old key at once when asked to', async () => {
      const { id, key: old } = await reporting();
      const { key: fresh } = (await as(admin).issueKey(id, { overlapHours: 0 }).expect(201)).body;
      await call(old).expect(401);
      await call(fresh).expect(200);
      await as(admin).issueKey(id, { overlapHours: 169 }).expect(400);
    });

    it('revokes one key and leaves the other working', async () => {
      const { id, key: old, client } = await reporting();
      const { key: fresh } = (await as(admin).issueKey(id).expect(201)).body;
      await as(admin).revokeKey(id, client.keys[0].id).expect(204);
      await call(old).expect(401);
      await call(fresh).expect(200);
      // Safe to repeat.
      await as(admin).revokeKey(id, client.keys[0].id).expect(204);
      const missing = await as(admin).revokeKey(id, id).expect(404);
      expect(missing.body.code).toBe('service-key-not-found');
    });

    it('revokes a client with all its keys, for good', async () => {
      const { id, key: old } = await reporting();
      const { key: fresh } = (await as(admin).issueKey(id).expect(201)).body;
      await as(admin).revoke(id).expect(204);
      await call(old).expect(401);
      await call(fresh).expect(401);
      await as(admin).revoke(id).expect(204);
      const refused = await as(admin).issueKey(id).expect(409);
      expect(refused.body.code).toBe('service-client-revoked');

      const { items } = (await as(admin).list().expect(200)).body;
      expect(items).toMatchObject([{ id, revokedAt: expect.any(String) }]);
    });
  });

  describe('with a second clinic group', () => {
    it("keeps each group's clients to itself", async () => {
      const { id, key, client } = await reporting();
      expect((await as(adminThere).list().expect(200)).body.items).toEqual([]);
      const hidden = await as(adminThere).issueKey(id).expect(404);
      expect(hidden.body.code).toBe('service-client-not-found');
      await as(adminThere).revokeKey(id, client.keys[0].id).expect(404);
      await as(adminThere).revoke(id).expect(404);

      // Still whole, and still ours.
      expect((await call(key).expect(200)).body.group).toBe(ours.id);
      expect(await t.prisma.serviceClientKey.count()).toBe(1);
    });

    it("pages through a group's clients, newest first", async () => {
      for (const name of ['one', 'two', 'three']) await reporting(name);
      await as(adminThere)
        .create({ name: 'other', permissions: ['clinic:read'] })
        .expect(201);

      const list = (query: string) => t.http().get(`${CLIENTS}?${query}`).set('Cookie', admin);
      const first = (await list('limit=2').expect(200)).body;
      expect(first.items.map((item: { name: string }) => item.name)).toEqual(['three', 'two']);
      const second = (await list(`limit=2&cursor=${first.nextCursor}`).expect(200)).body;
      expect(second.items.map((item: { name: string }) => item.name)).toEqual(['one']);
      expect(second.nextCursor).toBeNull();
    });
  });
});
