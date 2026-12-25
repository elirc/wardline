import { randomInt, randomUUID } from 'node:crypto';
import { Controller, Get, HttpCode, Logger, Post } from '@nestjs/common';
import type { Response } from 'supertest';
import { PatientsController } from '../../src/modules/patients/patients.controller';
import { Public, RequirePermission, SignedIn } from '../../src/platform/access';
import type { TenantContext } from '../../src/platform/context';
import {
  callerOf,
  Limited,
  PATIENT_SEARCH_LIMIT,
  ROUTE_LIMIT,
} from '../../src/platform/rate-limit';
import { RedisClient } from '../../src/platform/redis';
import { startApp, type TestApp } from '../app';

describe('the key a caller is counted under', () => {
  it('is the address itself for IPv4, also when Node reports it in IPv6 form', () => {
    expect(callerOf('203.0.113.9')).toBe('203.0.113.9');
    expect(callerOf('::ffff:203.0.113.9')).toBe('203.0.113.9');
  });

  it('is the /64 for IPv6, because one subscriber holds all of it', () => {
    const network = '2001:db8:12:34::/64';
    expect(callerOf('2001:db8:12:34::1')).toBe(network);
    expect(callerOf('2001:0db8:0012:0034:aaaa:bbbb:cccc:dddd')).toBe(network);
    expect(callerOf('2001:db8:12:35::1')).not.toBe(network);
    expect(callerOf('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(callerOf('::1')).toBe('0:0:0:0::/64');
  });

  it('still counts a caller whose address is not known', () => {
    expect(callerOf(undefined)).toBe('unknown');
  });
});

@Controller('limits')
class ProbeController {
  @Public()
  @Get('open')
  open() {
    return { ok: true };
  }

  @SignedIn()
  @Get('me')
  me() {
    return { ok: true };
  }

  @RequirePermission('clinic:read')
  @Get('clinics')
  clinics() {
    return { ok: true };
  }

  @RequirePermission('patient:search')
  @Limited(PATIENT_SEARCH_LIMIT)
  @Post('search')
  @HttpCode(200)
  search() {
    return { ok: true };
  }
}

const GROUP = '0197a5b0-0000-7000-8000-00000000000a';
const ME = '/api/v1/limits/me';
const OPEN = '/api/v1/limits/open';
const CLINICS = '/api/v1/limits/clinics';
const SEARCH = '/api/v1/limits/search';

// New people, clients and addresses on every run, so a second run within the minute starts
// from zero.
const person = (): TenantContext => ({
  clinicGroupId: GROUP,
  actor: {
    kind: 'staff',
    accountId: randomUUID(),
    staffMemberId: 'staff',
    displayName: 'Test Person',
    clinicRoles: [{ clinicId: 'north', role: 'front_desk' }],
  },
});
const client = (): TenantContext => ({
  clinicGroupId: GROUP,
  actor: { kind: 'service', clientId: randomUUID(), permissions: ['clinic:read'] },
});
const range = `172.${randomInt(16, 32)}.${randomInt(1, 250)}`;
let addresses = 0;
const nextAddress = () => `${range}.${(addresses += 1)}`;

/** Sends `times` requests, a few at a time, and returns the answers in the order sent. */
async function repeat(times: number, send: () => PromiseLike<Response>): Promise<Response[]> {
  const answers: Response[] = [];
  while (answers.length < times) {
    const batch = Math.min(20, times - answers.length);
    answers.push(...(await Promise.all(Array.from({ length: batch }, () => send()))));
  }
  return answers;
}
const statuses = (answers: Response[]) => [...new Set(answers.map(({ status }) => status))];
const header = (answer: Response, name: string) => Number(answer.headers[name]);

describe('rate limits on every route', () => {
  let t: TestApp;
  let caller: TenantContext | null = null;
  const get = (path: string, from?: string) => {
    const call = t.http().get(path);
    return from ? call.set('X-Forwarded-For', from) : call;
  };

  beforeAll(async () => {
    t = await startApp({ controllers: [ProbeController], authenticate: async () => caller });
    // Redis connects in the background, and until it has, requests go through uncounted.
    const deadline = Date.now() + 20_000;
    while ((await t.http().get('/health/ready')).status !== 200 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  });
  afterAll(() => t.stop());
  beforeEach(() => {
    caller = null;
  });

  it('allows a person 300 requests a minute, and says how many are left', async () => {
    caller = person();
    const first = await get(ME).expect(200);
    expect(header(first, 'ratelimit-limit')).toBe(300);
    expect(header(first, 'ratelimit-remaining')).toBe(299);
    expect(header(first, 'ratelimit-reset')).toBeGreaterThan(0);
    expect(header(first, 'ratelimit-reset')).toBeLessThanOrEqual(60);
    expect(first.headers['retry-after']).toBeUndefined();

    expect(statuses(await repeat(299, () => get(ME)))).toEqual([200]);
    const refused = await get(ME).expect(429);
    expect(refused.type).toBe('application/problem+json');
    expect(refused.body).toMatchObject({ status: 429, code: 'too-many-requests' });
    expect(header(refused, 'ratelimit-remaining')).toBe(0);
    expect(header(refused, 'retry-after')).toBeGreaterThan(0);
    expect(header(refused, 'retry-after')).toBeLessThanOrEqual(60);
    // From wherever they call: a person is counted by account and not by address.
    await get(ME, nextAddress()).expect(429);

    caller = person();
    await get(ME).expect(200);
  });

  it('allows a service client 600, whatever its keys', async () => {
    caller = client();
    const answers = await repeat(600, () => get(CLINICS));
    expect(statuses(answers)).toEqual([200]);
    expect(header(answers[0]!, 'ratelimit-limit')).toBe(600);
    await get(CLINICS).expect(429);

    caller = client();
    await get(CLINICS).expect(200);
  });

  it('counts callers it does not recognise by address, also the ones it turns away', async () => {
    const from = nextAddress();
    expect(statuses(await repeat(150, () => get(OPEN, from)))).toEqual([200]);
    // Nobody is signed in, so these are refused, and they still count.
    expect(statuses(await repeat(150, () => get(ME, from)))).toEqual([401]);
    await get(OPEN, from).expect(429);
    await get(ME, from).expect(429);
    await get(OPEN, nextAddress()).expect(200);

    // Whatever checks our health must never be told to wait.
    const live = await get('/health/live', from).expect(200);
    expect(live.headers['ratelimit-limit']).toBeUndefined();
  });

  it('counts a request that lacks the permission', async () => {
    caller = { ...person(), actor: { kind: 'service', clientId: randomUUID(), permissions: [] } };
    const answers = await repeat(600, () => get(CLINICS));
    expect(statuses(answers)).toEqual([403]);
    await get(CLINICS).expect(429);
  });

  it('puts the search limit on the real patient search', () => {
    // Its behaviour is tested below, on a route that needs no patients.
    const { search } = PatientsController.prototype;
    expect(Reflect.getMetadata(ROUTE_LIMIT, search)).toBe(PATIENT_SEARCH_LIMIT);
  });

  it('holds patient search to 30 a minute, and leaves the other routes alone', async () => {
    caller = person();
    const search = () => t.http().post(SEARCH).send({});
    const answers = await repeat(30, search);
    expect(statuses(answers)).toEqual([200]);
    // The headers describe the limit that will be reached first.
    expect(header(answers[0]!, 'ratelimit-limit')).toBe(30);
    const refused = await search().expect(429);
    expect(header(refused, 'retry-after')).toBeGreaterThan(0);

    const other = await get(ME).expect(200);
    expect(header(other, 'ratelimit-limit')).toBe(300);
    // 31 searches and this request.
    expect(header(other, 'ratelimit-remaining')).toBe(300 - 32);
  });
});

describe('rate limits without Redis', () => {
  let t: TestApp;
  let caller: TenantContext | null = null;
  const down = {
    client: {
      eval: async () => Promise.reject(new Error('Connection is closed.')),
      ping: async () => Promise.reject(new Error('Connection is closed.')),
    },
  };

  beforeAll(async () => {
    t = await startApp({
      controllers: [ProbeController],
      authenticate: async () => caller,
      replace: [[RedisClient, down]],
    });
  });
  afterAll(() => t.stop());

  it('lets requests through, and says so in the log now and then', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    caller = person();
    const answers = await repeat(320, () => t.http().get(ME));
    expect(statuses(answers)).toEqual([200]);
    expect(answers[0]!.headers['ratelimit-limit']).toBeUndefined();

    const skipped = warn.mock.calls.filter(
      ([entry]) => (entry as { msg?: string }).msg === 'rate limit skipped',
    );
    expect(skipped.length).toBeGreaterThan(0);
    // One line every ten seconds, not one per request.
    expect(skipped.length).toBeLessThan(10);
    warn.mockRestore();
  });

  it('still limits patient search, counted in the process', async () => {
    caller = person();
    const search = () => t.http().post(SEARCH).send({});
    expect(statuses(await repeat(30, search))).toEqual([200]);
    const refused = await search().expect(429);
    expect(header(refused, 'ratelimit-limit')).toBe(30);
    expect(header(refused, 'retry-after')).toBeGreaterThan(0);

    // Another person has a count of their own.
    caller = person();
    await search().expect(200);
  });
});
