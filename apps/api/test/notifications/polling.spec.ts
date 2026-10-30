import { startApp, type TestApp } from '../app';

const MINUTE = 60_000;
const NOTIFICATIONS = '/api/v1/notifications';

/** With real sessions: the app's own question once a minute must not keep one alive (ADR 7). */
describe('asking for notifications on a timer', () => {
  let t: TestApp;
  let cookie: string;
  const ago = (ms: number) => new Date(Date.now() - ms);
  const lastSeen = async () => (await t.prisma.session.findFirstOrThrow()).lastSeenAt;
  const idleFor = (ms: number) => t.prisma.session.updateMany({ data: { lastSeenAt: ago(ms) } });
  const get = (path: string) => t.http().get(path).set('Cookie', cookie);

  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(() => t.stop());
  beforeEach(async () => {
    await t.reset();
    const group = await t.make.group();
    const clinic = await t.make.clinic(group);
    const { account } = await t.make.staff(group, [{ clinic, role: 'front_desk' }]);
    cookie = await t.cookieFor(account);
  });

  it('answers a session that is not idle, and leaves its idle time running', async () => {
    await idleFor(14 * MINUTE);
    const before = await lastSeen();

    await get(NOTIFICATIONS).expect(200);
    await get(NOTIFICATIONS).expect(200);

    expect(await lastSeen()).toEqual(before);
  });

  it('gets a 401 once nobody has used the app for 15 minutes, however often it asked', async () => {
    // One question a minute, for sixteen minutes in which the person did nothing.
    for (let minutes = 1; minutes <= 15; minutes += 1) {
      await idleFor(minutes * MINUTE - 1_000);
      await get(NOTIFICATIONS).expect(200);
    }
    await idleFor(16 * MINUTE);

    await get(NOTIFICATIONS).expect(401);
    await get('/api/v1/clinics').expect(401);
  });

  it('still counts what a person does: another route renews the session', async () => {
    await idleFor(14 * MINUTE);

    await get('/api/v1/clinics').expect(200);

    expect((await lastSeen()).getTime()).toBeGreaterThan(Date.now() - MINUTE);
    await get(NOTIFICATIONS).expect(200);
  });

  it('counts marking as read, which a person does', async () => {
    await idleFor(14 * MINUTE);

    await t
      .http()
      .post(`${NOTIFICATIONS}/read`)
      .set('Cookie', cookie)
      .set('Origin', 'http://localhost:5180')
      .send({ upTo: '0197a5b0-0000-7000-8000-0000000000a1' })
      .expect(200);

    expect((await lastSeen()).getTime()).toBeGreaterThan(Date.now() - MINUTE);
  });
});
