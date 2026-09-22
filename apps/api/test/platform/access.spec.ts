import { Controller, Get } from '@nestjs/common';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { z } from 'zod';
import { Ctx, Public, RequirePermission, ROUTE_ACCESS, SignedIn } from '../../src/platform/access';
import type { TenantContext } from '../../src/platform/context';
import { ZodQuery } from '../../src/platform/validation';
import { startApp, type TestApp } from '../app';

@Controller('probe')
class ProbeController {
  @Public()
  @Get('public')
  open(@ZodQuery(z.object({ n: z.coerce.number().max(5) })) query: { n: number }) {
    return query;
  }

  @SignedIn()
  @Get('me')
  me(@Ctx() ctx: TenantContext) {
    return { group: ctx.clinicGroupId };
  }

  @RequirePermission('claim:read')
  @Get('claims')
  claims() {
    return { ok: true };
  }

  @Get('undeclared')
  undeclared() {
    return { ok: true };
  }
}

const GROUP = '0197a5b0-0000-7000-8000-00000000000a';
const ACCOUNT = '0197a5b0-0000-7000-8000-00000000000b';

describe('route access', () => {
  let t: TestApp;
  let caller: TenantContext | null = null;
  const as = (role: 'billing' | 'nurse'): TenantContext => ({
    clinicGroupId: GROUP,
    requestId: `request-by-${role}`,
    actor: {
      kind: 'staff',
      accountId: ACCOUNT,
      staffMemberId: 'staff',
      displayName: 'Test Person',
      clinicRoles: [{ clinicId: 'north', role }],
    },
  });

  beforeAll(async () => {
    t = await startApp({ controllers: [ProbeController], authenticate: async () => caller });
  });
  afterAll(() => t.stop());
  beforeEach(() => {
    caller = null;
  });

  it('lets anyone call a public route', async () => {
    await t.http().get('/api/v1/probe/public?n=3').expect(200, { n: 3 });
  });

  it('asks for a sign-in everywhere else', async () => {
    const response = await t.http().get('/api/v1/probe/me').expect(401);
    expect(response.type).toBe('application/problem+json');
    expect(response.body).toMatchObject({ status: 401, code: 'not-signed-in' });
    expect(response.body.requestId).toBe(response.headers['x-request-id']);
  });

  it('checks the permission a route declares', async () => {
    caller = as('nurse');
    await t.http().get('/api/v1/probe/claims').expect(403);
    caller = as('billing');
    await t.http().get('/api/v1/probe/claims').expect(200);
  });

  it('records who was refused, and what they lacked', async () => {
    await t.reset();
    caller = as('billing');
    await t.http().get('/api/v1/probe/claims').expect(200);
    caller = as('nurse');
    await t.http().get('/api/v1/probe/claims').expect(403);
    expect(await t.prisma.auditEvent.findMany()).toMatchObject([
      {
        clinicGroupId: GROUP,
        actorAccountId: ACCOUNT,
        actorRoles: ['nurse'],
        action: 'claim:read',
        outcome: 'denied',
        requestId: 'request-by-nurse',
      },
    ]);
  });

  it('refuses a route that declares nothing, even to someone signed in', async () => {
    caller = as('billing');
    await t.http().get('/api/v1/probe/undeclared').expect(403);
  });

  it('names the wrong field and does not repeat what was sent', async () => {
    const response = await t.http().get('/api/v1/probe/public?n=my-secret').expect(400);
    expect(response.body.fields).toEqual([{ path: 'n', message: expect.any(String) }]);
    expect(response.text).not.toContain('my-secret');
  });
});

describe('every route in the application', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(() => t.stop());

  it('says who may call it', () => {
    const reflector = t.app.get(Reflector);
    const scanner = t.app.get(MetadataScanner);
    const undeclared = t.app
      .get(DiscoveryService)
      .getControllers()
      .flatMap(({ instance, metatype }) => {
        const prototype = Object.getPrototypeOf(instance);
        return scanner
          .getAllMethodNames(prototype)
          .filter((name) => Reflect.hasMetadata('path', prototype[name]))
          .filter(
            (name) => !reflector.getAllAndOverride(ROUTE_ACCESS, [prototype[name], metatype!]),
          )
          .map((name) => `${metatype?.name}.${name}`);
      });
    expect(undeclared).toEqual([]);
  });

  it('is live at once, and ready when PostgreSQL and Redis answer', async () => {
    await t.http().get('/health/live').expect(200);
    const deadline = Date.now() + 20_000;
    let status = 0;
    // Redis connects in the background, so the first answer may be "not ready yet".
    while (status !== 200 && Date.now() < deadline) {
      status = (await t.http().get('/health/ready')).status;
      if (status !== 200) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(status).toBe(200);
  });
});
