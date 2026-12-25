import { randomUUID } from 'node:crypto';
import type { Response } from 'supertest';
import type { TenantContext, TestApp } from '../app';
import { makeWorld } from '../patients/world';

export const API = '/api/v1';
/** Words that occur nowhere else, so a test can look for them in whatever must not hold them. */
export const SUBJECT = 'Zebrafinch about the appointment';
export const BODY = 'Quokka wrote this first message';
export const REPLY = 'Axolotl wrote this answer';

/**
 * The world of the patient tests: Lovelace at North, Byron at South, King at both, and
 * Babbage in another clinic group. Here each of them can write to a care team.
 */
export async function messagingWorld(t: TestApp, as: (ctx: TenantContext | null) => void) {
  const w = await makeWorld(t);
  const { clinicId: elsewhereId } = await t.prisma.patientClinic.findFirstOrThrow({
    where: { patientId: w.foreign.id },
  });
  const elsewhere = { id: elsewhereId };
  /** Babbage's own portal session, in the other clinic group. */
  const foreignPortal: TenantContext = {
    clinicGroupId: w.otherGroup.id,
    actor: { kind: 'patient', accountId: randomUUID(), patientId: w.foreign.id },
  };
  /** A nurse of the other clinic group, the role that may do the most with messages. */
  const outsider: TenantContext = {
    clinicGroupId: w.otherGroup.id,
    actor: {
      kind: 'staff',
      accountId: randomUUID(),
      staffMemberId: randomUUID(),
      displayName: 'Other Person',
      clinicRoles: [{ clinicId: elsewhereId, role: 'nurse' }],
    },
  };

  const call = (ctx: TenantContext | null) => {
    as(ctx);
    return t.http();
  };
  const api = {
    mine: (ctx: TenantContext, query = '') => call(ctx).get(`${API}/portal/threads${query}`),
    start: (ctx: TenantContext, clinic: { id: string }, more: object = {}) =>
      call(ctx)
        .post(`${API}/portal/threads`)
        .send({ clinicId: clinic.id, subject: SUBJECT, body: BODY, ...more }),
    open: (ctx: TenantContext, id: string) => call(ctx).get(`${API}/portal/threads/${id}`),
    write: (ctx: TenantContext, id: string, body = BODY) =>
      call(ctx).post(`${API}/portal/threads/${id}/messages`).send({ body }),
    atClinic: (ctx: TenantContext, clinic: { id: string }, query = '') =>
      call(ctx).get(`${API}/threads?clinicId=${clinic.id}${query}`),
    read: (ctx: TenantContext, id: string) => call(ctx).get(`${API}/threads/${id}`),
    answer: (ctx: TenantContext, id: string, body = REPLY) =>
      call(ctx).post(`${API}/threads/${id}/messages`).send({ body }),
    close: (ctx: TenantContext, id: string) => call(ctx).post(`${API}/threads/${id}/close`),
  };

  /** A thread that the patient started over HTTP. Returns its ID. */
  const threadOf = async (
    patient: { id: string },
    clinic: { id: string },
    ctx: TenantContext = w.portal(patient),
  ): Promise<string> => {
    const response: Response = await api.start(ctx, clinic);
    if (response.status !== 201) throw new Error(`No thread: ${response.status}`);
    return (response.body as { id: string }).id;
  };

  return { ...w, elsewhere, foreignPortal, outsider, api, threadOf };
}

export type MessagingWorld = Awaited<ReturnType<typeof messagingWorld>>;

/** Everything that was written about what happened, as one text to search. */
export async function trail(t: TestApp): Promise<string> {
  const [audit, events] = [
    await t.prisma.auditEvent.findMany(),
    await t.prisma.outboxEvent.findMany(),
  ];
  return JSON.stringify({ audit, events });
}
