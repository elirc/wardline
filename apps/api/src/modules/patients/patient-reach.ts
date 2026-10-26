import { Injectable } from '@nestjs/common';
import type { Db } from '@wardline/db';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';

/**
 * Where a message for a patient goes. For Notifications, which sends it and shows it to
 * nobody.
 */
@Injectable()
export class PatientReach {
  constructor(private readonly audit: AuditService) {}

  /**
   * The email address or the phone number of an active patient, or null when the record has
   * none. The caller has its own rule to apply first, such as consent. Handing out an address
   * is recorded as a read of the patient's contact details, whatever becomes of the caller's
   * transaction.
   */
  async addressOf(
    ctx: TenantContext,
    tx: Db,
    patientId: string,
    channel: 'email' | 'sms',
  ): Promise<string | null> {
    const contact = await tx.patientContact.findFirst({
      where: {
        // The group is named here and not left to `tx`, which a job may have opened for
        // every group.
        clinicGroupId: ctx.clinicGroupId,
        patientId,
        kind: channel === 'sms' ? 'phone' : 'email',
        deletedAt: null,
        patient: { status: 'active' },
      },
      select: { email: true, phone: true },
    });
    const address = channel === 'sms' ? contact?.phone : contact?.email;
    if (!address) return null;
    await this.audit.recordAlways(ctx, tx, {
      action: 'patient.contact:read',
      resourceType: 'patient',
      resourceId: patientId,
      patientId,
      fieldGroups: ['contact'],
    });
    return address;
  }
}
