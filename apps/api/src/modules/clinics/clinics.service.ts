import { Injectable } from '@nestjs/common';
import type { Clinic, ClinicListQuery, ClinicUpdate, Page } from '@wardline/contracts';
import type { Clinic as ClinicRow, Db } from '@wardline/db';
import { isTimeZone } from '@wardline/time';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { conflict, notFound, ProblemError } from '../../platform/problem';
import { isUniqueViolation, reaches, reachOf, recordingRefusals, Refused } from './refusal';

function toClinic(row: ClinicRow): Clinic {
  const { id, name, timeZone, phone, addressLine, city, region, postalCode, status, version } = row;
  return { id, name, timeZone, phone, addressLine, city, region, postalCode, status, version };
}

/** A clinic and the IANA zone its dates and times of day are read in. */
export interface ClinicZone {
  id: string;
  timeZone: string;
}

@Injectable()
export class ClinicsService {
  constructor(
    private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  /** Every clinic in the group, by name. Anyone in the group may see where its clinics are. */
  async list(ctx: TenantContext, query: ClinicListQuery): Promise<Page<Clinic>> {
    const [after] = query.cursor ? decodeCursor(query.cursor, 1) : [];
    const rows = await this.db.for(ctx).clinic.findMany({
      where: after === undefined ? {} : { name: { gt: after } },
      // Names are unique in a group, so the name alone is a stable order.
      orderBy: { name: 'asc' },
      take: query.limit + 1,
    });
    return toPage(rows.map(toClinic), query.limit, (clinic) => [clinic.name]);
  }

  async get(ctx: TenantContext, id: string): Promise<Clinic> {
    const row = await this.db.for(ctx).clinic.findUnique({ where: { id } });
    if (!row) throw notFound('clinic');
    return toClinic(row);
  }

  /**
   * The zones of these clinics, for other modules that work with local times. Clinics that
   * are unknown in the caller's group are left out. Takes the caller's client, so that it can run inside their transaction.
   */
  zonesOf(ctx: TenantContext, db: Db, clinicIds: readonly string[]): Promise<ClinicZone[]> {
    return db.clinic.findMany({
      where: { clinicGroupId: ctx.clinicGroupId, id: { in: [...clinicIds] } },
      select: { id: true, timeZone: true },
      orderBy: { id: 'asc' },
    });
  }

  async update(ctx: TenantContext, id: string, input: ClinicUpdate): Promise<Clinic> {
    const { version, ...changes } = input;
    if (changes.timeZone !== undefined && !isTimeZone(changes.timeZone)) {
      const fields = [{ path: 'timeZone', message: 'Use an IANA time zone name' }];
      throw new ProblemError(400, 'invalid-request', undefined, fields);
    }
    const about = { action: 'clinic:update', resourceType: 'clinic', resourceId: id } as const;
    try {
      return await recordingRefusals(ctx, this.db, this.audit, () =>
        this.db.transaction(ctx, async (tx) => {
          const current = await tx.clinic.findUnique({
            where: { id },
            select: { timeZone: true },
          });
          if (!current) throw notFound('clinic');
          if (!reaches(reachOf(ctx, 'clinic:update'), id)) {
            throw new Refused({ ...about, clinicId: id });
          }
          // Dates at a clinic are read in its zone. Moving it west makes today yesterday again,
          // and a role that ended yesterday would count once more. So this is not for the
          // people whose roles are held there.
          const moves = changes.timeZone !== undefined && changes.timeZone !== current.timeZone;
          if (moves && !reachOf(ctx, 'clinic.time-zone:update').group) {
            throw new Refused({ ...about, action: 'clinic.time-zone:update', clinicId: id });
          }
          const { count } = await tx.clinic.updateMany({
            where: { id, version },
            data: { ...changes, version: { increment: 1 } },
          });
          if (count === 0) throw conflict('outdated-version');
          await this.audit.record(ctx, tx, { ...about, clinicId: id });
          return toClinic(await tx.clinic.findUniqueOrThrow({ where: { id } }));
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('clinic-name-taken');
      throw error;
    }
  }
}
