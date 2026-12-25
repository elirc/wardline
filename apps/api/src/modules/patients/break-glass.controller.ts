import { Controller, Post } from '@nestjs/common';
import { openBreakGlassRequest, type OpenBreakGlassRequest } from '@wardline/contracts';
import { Ctx, RequirePermission } from '../../platform/access';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { conflict } from '../../platform/problem';
import { ZodBody } from '../../platform/validation';
import { BreakGlassService } from '../privacy';
import { PatientAccess } from './patient-access';

/**
 * Opens break-glass access. Grants and their rules belong to Privacy, which may not call this
 * module (docs/domain-map.md, rule 5). So the route lives here, like the consent routes: it
 * checks the patient and hands the answer to `BreakGlassService`.
 */
@Controller('break-glass')
export class BreakGlassController {
  constructor(
    private readonly db: Database,
    private readonly access: PatientAccess,
    private readonly breakGlass: BreakGlassService,
  ) {}

  @RequirePermission('break-glass:open')
  @Post()
  open(@Ctx() ctx: TenantContext, @ZodBody(openBreakGlassRequest) body: OpenBreakGlassRequest) {
    return this.db.transaction(ctx, async (tx) => {
      const patient = await this.access.require(ctx, tx, body.patientId, 'break-glass:open');
      // Notes are among the narrowest things a grant opens. Whoever reads them without one
      // gains nothing from it, and the admins would be asked to review a grant for nothing.
      const notes = patient.basisFor('visit-note:read');
      if (notes && notes !== 'break-glass') throw conflict('break-glass-not-needed');
      return this.breakGlass.open(ctx, tx, patient, body);
    });
  }
}
