import { Injectable } from '@nestjs/common';
import {
  AUDIT_SEARCH_DEFAULT_DAYS,
  AUDIT_SEARCH_MAX_DAYS,
  type AuditEvent,
  type AuditEventSearchQuery,
  type Page,
} from '@wardline/contracts';
import type { AuditEvent as AuditRow, Db, Prisma } from '@wardline/db';
import { grantFor } from '@wardline/permissions';
import { z } from 'zod';
import { AuditService } from '../../platform/audit';
import { subjectOf, type TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { ProblemError } from '../../platform/problem';
import type { CheckedPatient } from './checked-patient';

const DAY_MS = 24 * 60 * 60 * 1000;
const cursorShape = z.tuple([z.iso.datetime(), z.uuid()]);

type Filters = Omit<AuditEventSearchQuery, 'patientId' | 'actorId'>;

const invalid = (path: string, message: string) =>
  new ProblemError(400, 'invalid-request', undefined, [{ path, message }]);

function toEvent(row: AuditRow): AuditEvent {
  return {
    id: row.id,
    occurredAt: row.occurredAt.toISOString(),
    actorAccountId: row.actorAccountId,
    actorKind: row.actorKind,
    actorRoles: row.actorRoles,
    clinicId: row.clinicId,
    patientId: row.patientId,
    action: row.action,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    resourceIds: row.resourceIds,
    fieldGroups: row.fieldGroups,
    breakGlassGrantId: row.breakGlassGrantId,
    consentId: row.consentId,
    outcome: row.outcome,
    requestId: row.requestId,
    detail: row.detail as Record<string, string> | null,
  };
}

/**
 * Reading the audit log (ADR 4). Every search names one patient or one account and a period
 * of at most 92 days, so it reads one index and a few monthly partitions. Entries come back
 * with IDs and no names, for every reader. A search is itself recorded.
 */
@Injectable()
export class AuditSearchService {
  constructor(private readonly audit: AuditService) {}

  /**
   * Everything recorded about one patient, at any clinic of the group. Pass the answer of
   * `PatientAccess.require` for `audit-event:search`: an admin of one of the patient's
   * clinics, or a system admin.
   */
  async aboutPatient(
    ctx: TenantContext,
    db: Db,
    patient: CheckedPatient<'audit-event:search'>,
    filters: Filters,
  ): Promise<Page<AuditEvent>> {
    const found = await this.find(ctx, db, { patientId: patient.patientId }, filters);
    await this.audit.recordAlways(ctx, db, {
      action: 'audit-event:search',
      resourceType: 'patient',
      resourceId: patient.patientId,
      ...patient.audit,
    });
    return found;
  }

  /**
   * What one account did. A system admin sees all of it. A clinic admin sees what happened
   * at the clinics where they are admin, which leaves out entries that name no clinic.
   */
  async byActor(
    ctx: TenantContext,
    db: Db,
    actorAccountId: string,
    filters: Filters,
  ): Promise<Page<AuditEvent>> {
    const subject = subjectOf(ctx.actor);
    const reach = subject && grantFor(subject, 'audit-event:search');
    const where: Prisma.AuditEventWhereInput = {
      actorAccountId,
      ...(!reach?.group && { clinicId: { in: [...(reach?.clinicIds ?? [])] } }),
    };
    const found = await this.find(ctx, db, where, filters);
    await this.audit.recordAlways(ctx, db, {
      action: 'audit-event:search',
      resourceType: 'account',
      resourceId: actorAccountId,
    });
    return found;
  }

  private async find(
    ctx: TenantContext,
    db: Db,
    subject: Prisma.AuditEventWhereInput,
    { from, to, outcome, cursor, limit }: Filters,
  ): Promise<Page<AuditEvent>> {
    const until = to ? new Date(to) : new Date();
    const since = from
      ? new Date(from)
      : new Date(until.getTime() - AUDIT_SEARCH_DEFAULT_DAYS * DAY_MS);
    if (since >= until) throw invalid('from', '`from` has to be before `to`');
    if (until.getTime() - since.getTime() > AUDIT_SEARCH_MAX_DAYS * DAY_MS) {
      throw invalid('from', `A search covers at most ${AUDIT_SEARCH_MAX_DAYS} days`);
    }
    const before = cursor ? cursorShape.safeParse(decodeCursor(cursor, 2)) : null;
    if (before && !before.success) throw new ProblemError(400, 'invalid-cursor');
    const [beforeMoment, beforeId] = before?.data ?? [];

    const rows = await db.auditEvent.findMany({
      where: {
        // Written out, although the client of a request adds it too: `db` may belong to a job.
        clinicGroupId: ctx.clinicGroupId,
        ...subject,
        // The cursor's moment is a bound the index can use, so a deep page starts where the
        // page before it ended. The `OR` only sorts out the entries of that same millisecond.
        occurredAt: { gte: since, lt: until, ...(beforeMoment && { lte: beforeMoment }) },
        ...(outcome && { outcome }),
        ...(beforeMoment && {
          OR: [
            { occurredAt: { lt: beforeMoment } },
            { occurredAt: beforeMoment, id: { lt: beforeId } },
          ],
        }),
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = toPage(rows, limit, (row) => [row.occurredAt.toISOString(), row.id]);
    return { items: page.items.map(toEvent), nextCursor: page.nextCursor };
  }
}
