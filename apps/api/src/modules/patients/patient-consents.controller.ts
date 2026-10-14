import { Controller, Get, Post } from '@nestjs/common';
import {
  consentListQuery,
  recordConsentRequest,
  type ConsentListQuery,
  type RecordConsentRequest,
} from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { IdParam, ZodBody, ZodQuery } from '../../platform/validation';
import { ConsentService } from '../privacy';
import { PatientAccess } from './patient-access';

/**
 * The consent routes of a patient. The records and their rules belong to Privacy, which may
 * not call this module (docs/domain-map.md, rule 5). So the routes live here: they check the
 * patient and hand the answer to `ConsentService`.
 */
@Controller('patients/:id/consents')
export class PatientConsentsController {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly consents: ConsentService,
  ) {}

  @RequirePermission('consent:read')
  @Get()
  async list(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodQuery(consentListQuery) query: ConsentListQuery,
  ) {
    const db = this.db.for(ctx);
    const patient = await this.access.require(ctx, db, id, 'consent:read');
    return this.consents.list(ctx, db, patient, query);
  }

  @RequirePermission('consent:record')
  @Post()
  record(
    @Ctx() ctx: TenantContext,
    @IdParam() id: string,
    @ZodBody(recordConsentRequest) body: RecordConsentRequest,
  ) {
    return this.db.transaction(ctx, async (tx) => {
      const patient = await this.access.require(ctx, tx, id, 'consent:record');
      return this.consents.record(ctx, tx, patient, body);
    });
  }
}
