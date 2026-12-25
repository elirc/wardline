import { Controller, Get } from '@nestjs/common';
import { auditEventSearchQuery, type AuditEventSearchQuery } from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { ZodQuery } from '../../platform/validation';
import { AuditSearchService } from '../privacy';
import { PatientAccess } from './patient-access';

/**
 * Searches the audit log. The log belongs to Privacy, which may not call this module
 * (docs/domain-map.md, rule 5), and a search about a patient has to check the patient first.
 * So the route lives here, like the consent routes.
 */
@Controller('audit-events')
export class AuditEventsController {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly search: AuditSearchService,
  ) {}

  @RequirePermission('audit-event:search')
  @Get()
  async find(
    @Ctx() ctx: TenantContext,
    @ZodQuery(auditEventSearchQuery) { patientId, actorId, ...filters }: AuditEventSearchQuery,
  ) {
    const db = this.db.for(ctx);
    if (patientId) {
      const patient = await this.access.require(ctx, db, patientId, 'audit-event:search');
      return this.search.aboutPatient(ctx, db, patient, filters);
    }
    // The contract makes sure that one of the two is there.
    return this.search.byActor(ctx, db, actorId!, filters);
  }
}
