import type { Me } from '@wardline/contracts';

export interface Person {
  email: string;
  password: string;
  me: Me;
}

type Answer = [status: number, body?: unknown];

export const CODE = '246810';

const NORTHSIDE = { id: 'g-1', slug: 'northside', name: 'Northside Health' };
// Real-looking IDs, because the forms check them against the contract before sending.
export const HARBOUR_ID = '11111111-1111-4111-8111-111111111111';
export const MILL_ID = '22222222-2222-4222-8222-222222222222';

const HARBOUR = { id: HARBOUR_ID, name: 'Harbour Street', timeZone: 'America/Halifax', roles: [] };
const MILL = { id: MILL_ID, name: 'Mill Road', timeZone: 'America/Toronto', roles: [] };

export const dana: Person = {
  email: 'dana.okafor@example.com',
  password: 'wardline-demo',
  me: {
    accountId: 'a-1',
    kind: 'staff',
    displayName: 'Dana Okafor',
    group: NORTHSIDE,
    clinics: [
      { ...HARBOUR, roles: ['front_desk'] },
      { ...MILL, roles: ['front_desk'] },
    ],
    permissions: [
      'patient:search',
      'patient:create',
      'patient:read',
      'patient:update',
      'patient.demographics:read',
      'patient.demographics:update',
      'patient.history:read',
      'clinic:read',
    ],
  },
};

export const sam: Person = {
  email: 'sam.lindqvist@example.com',
  password: 'wardline-demo',
  me: {
    accountId: 'a-2',
    kind: 'staff',
    displayName: 'Sam Lindqvist',
    group: NORTHSIDE,
    clinics: [{ ...MILL, roles: ['billing'] }],
    permissions: ['charge:read', 'clinic:read'],
  },
};

const problem = (status: number, code: string, more?: object): Answer => [
  status,
  { type: 'about:blank', title: code, status, code, ...more },
];

/** An answer from a route that is not a plain 200. */
class Reply {
  constructor(readonly answer: Answer) {}
}
export const refuse = (status: number, code: string, more?: object) =>
  new Reply(problem(status, code, more));

/** What a route is given: who asks, and what they sent. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read whatever was sent
export type Route = (who: Me, body: any) => unknown;

/**
 * Stands in for the API, as far as the browser can tell: sign-in in two steps, lock-out, reset
 * links, and a session that can end at any moment. `routes` are answers for signed-in people.
 */
export function clinicSystem(people: Person[] = [dana, sam], routes: Record<string, Route> = {}) {
  // Copies, so that a changed password does not leak into the next test.
  const accounts = people.map((one) => ({ ...one }));
  let halfway: Person | undefined;
  let current: Person | undefined;
  let reachable = true;
  let held: Promise<void> | undefined;
  const wrongPasswords = new Map<Person, number>();
  let wrongCodes = 0;
  const links = new Map<string, Person>();
  const requests: { call: string; body: unknown; key?: string }[] = [];

  function answer(call: string, body: Record<string, string>): Answer {
    const [, token] = /^POST \/api\/v1\/password-resets\/(.+)$/.exec(call) ?? [];
    if (token) {
      const owner = links.get(token);
      if (!owner) return problem(404, 'password-reset-not-found');
      links.delete(token);
      owner.password = body.password!;
      wrongPasswords.delete(owner);
      current = halfway = undefined;
      return [204];
    }
    switch (call) {
      case 'GET /health/ready':
        return [200, {}];
      case 'POST /api/v1/session': {
        const found = accounts.find(
          ({ email, me }) => email === body.email && me.group.slug === body.group,
        );
        if (!found) return problem(401, 'invalid-credentials');
        const wrong = wrongPasswords.get(found) ?? 0;
        // A locked account answers like a wrong password.
        if (wrong >= 5) return problem(401, 'invalid-credentials');
        if (found.password !== body.password) {
          wrongPasswords.set(found, wrong + 1);
          return problem(401, 'invalid-credentials');
        }
        halfway = found;
        wrongCodes = 0;
        return [200, { status: 'mfa-required' }];
      }
      case 'POST /api/v1/session/mfa':
        if (!halfway) return problem(401, 'not-signed-in');
        if (body.code !== CODE) {
          wrongCodes += 1;
          if (wrongCodes < 5) return problem(422, 'mfa-code-wrong');
          halfway = undefined;
          return problem(422, 'mfa-code-spent');
        }
        current = halfway;
        halfway = undefined;
        return [200, { status: 'signed-in' }];
      case 'GET /api/v1/session':
        if (halfway) return problem(403, 'mfa-required');
        return current ? [200, current.me] : problem(401, 'not-signed-in');
      case 'DELETE /api/v1/session':
        current = halfway = undefined;
        return [204];
      case 'POST /api/v1/password-resets':
        return [202];
      default: {
        if (!current) return problem(401, 'not-signed-in');
        const route = routes[call];
        if (!route) return problem(404, 'route-not-found');
        const result = route(current.me, body);
        return result instanceof Reply ? result.answer : [200, result];
      }
    }
  }

  globalThis.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const call = `${init.method ?? 'GET'} ${url}`;
    const body: unknown = init.body ? JSON.parse(init.body as string) : undefined;
    // The key that makes a repeated booking or payment safe, when one was sent.
    const key = (init.headers as Record<string, string> | undefined)?.['idempotency-key'];
    requests.push({ call, body, key });
    if (!reachable) throw new TypeError('Failed to fetch');
    const [status, data] = answer(call, (body ?? {}) as Record<string, string>);
    const text = data === undefined ? '' : JSON.stringify(data);
    // Decided when the request arrived, and delivered late.
    if (!call.includes('/session')) await held;
    return { ok: status < 400, status, text: async () => text };
  }) as unknown as typeof fetch;

  return {
    requests,
    /** What was sent with every request to one route. */
    sentTo: (call: string) => requests.filter((sent) => sent.call === call).map(({ body }) => body),
    /** Somebody who signed in earlier and still has their cookie. */
    signedIn(who: Person) {
      current = accounts.find(({ email }) => email === who.email);
    },
    /** Somebody whose password was accepted, and who has not entered the code yet. */
    halfwayIn(who: Person) {
      halfway = accounts.find(({ email }) => email === who.email);
    },
    /** The session runs out, or an admin ends it. */
    endSession() {
      current = undefined;
    },
    /** The link in the email. */
    resetLinkFor(who: Person) {
      links.set(
        'link-1',
        accounts.find(({ email }) => email === who.email)!,
      );
      return '/reset-password/link-1';
    },
    /** Answers for the person's screens wait until the function this returns is called. */
    hold() {
      let release = () => {};
      held = new Promise((resolve) => {
        release = () => {
          held = undefined;
          resolve();
        };
      });
      return release;
    },
    setReachable(value: boolean) {
      reachable = value;
    },
  };
}
