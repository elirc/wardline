import { Injectable } from '@nestjs/common';
import type { ClinicDayNumbers, ClinicDaysQuery, ClinicDaysReport } from '@wardline/contracts';
import { canAtClinic } from '@wardline/permissions';
import { ClinicsService } from '../clinics';
import { AuditService } from '../../platform/audit';
import { subjectOf, type TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { forbidden } from '../../platform/problem';

const PERMISSION = 'report.operations:read';

interface Sums {
  availableMinutes: number;
  bookedMinutes: number;
  appointmentCount: number;
  openCount: number;
  completedCount: number;
  cancelledCount: number;
  noShowCount: number;
}

const NOTHING: Sums = {
  availableMinutes: 0,
  bookedMinutes: 0,
  appointmentCount: 0,
  openCount: 0,
  completedCount: 0,
  cancelledCount: 0,
  noShowCount: 0,
};

/** Null when there is nothing to divide by. Four decimals, so 0.0625 is 6.25%. */
const rate = (part: number, whole: number) =>
  whole === 0 ? null : Math.round((part / whole) * 10_000) / 10_000;

function toNumbers(sums: Sums): ClinicDayNumbers {
  // Whoever is neither open nor missed came: checked in, and perhaps completed since.
  const attended = sums.appointmentCount - sums.openCount - sums.noShowCount;
  return {
    availableMinutes: sums.availableMinutes,
    bookedMinutes: sums.bookedMinutes,
    utilisation: rate(sums.bookedMinutes, sums.availableMinutes),
    appointments: sums.appointmentCount,
    attended,
    completed: sums.completedCount,
    noShows: sums.noShowCount,
    open: sums.openCount,
    cancelled: sums.cancelledCount,
    // Only appointments with an outcome: a cancelled one held no place, and for an open one
    // nobody has said yet whether the patient came.
    noShowRate: rate(sums.noShowCount, sums.noShowCount + attended),
  };
}

/** Reads the clinic day report. The route never works anything out from Scheduling's tables. */
@Injectable()
export class ClinicDaysService {
  constructor(
    private readonly db: Database,
    private readonly audit: AuditService,
    private readonly clinics: ClinicsService,
  ) {}

  /**
   * The days of one clinic that the job has built, with their rates. The report holds no
   * patient data, so reading it leaves no audit entry. A refusal does.
   */
  async read(
    ctx: TenantContext,
    { clinicId, from, to }: ClinicDaysQuery,
  ): Promise<ClinicDaysReport> {
    const db = this.db.for(ctx);
    const subject = subjectOf(ctx.actor);
    if (subject && !canAtClinic(subject, PERMISSION, clinicId)) {
      await this.audit.recordAlways(ctx, db, {
        action: PERMISSION,
        resourceType: 'report',
        clinicId,
        outcome: 'denied',
      });
      throw forbidden();
    }
    const { timeZone } = await this.clinics.get(ctx, clinicId);
    const rows = await db.reportClinicDay.findMany({
      where: {
        clinicId,
        localDate: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) },
      },
      orderBy: { localDate: 'asc' },
    });
    const totals = rows.reduce<Sums>(
      (sum, row) => ({
        availableMinutes: sum.availableMinutes + row.availableMinutes,
        bookedMinutes: sum.bookedMinutes + row.bookedMinutes,
        appointmentCount: sum.appointmentCount + row.appointmentCount,
        openCount: sum.openCount + row.openCount,
        completedCount: sum.completedCount + row.completedCount,
        cancelledCount: sum.cancelledCount + row.cancelledCount,
        noShowCount: sum.noShowCount + row.noShowCount,
      }),
      NOTHING,
    );
    return {
      clinicId,
      timeZone,
      days: rows.length,
      items: rows.map((row) => ({
        localDate: row.localDate.toISOString().slice(0, 10),
        ...toNumbers(row),
      })),
      totals: toNumbers(totals),
    };
  }
}
