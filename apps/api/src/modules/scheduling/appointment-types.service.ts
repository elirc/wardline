import { Injectable } from '@nestjs/common';
import {
  schedulingProblem,
  type AppointmentType,
  type CreateAppointmentType,
  type UpdateAppointmentType,
} from '@wardline/contracts';
import { Prisma } from '@wardline/db';
import type { TenantContext } from '../../platform/context';
import { Database } from '../../platform/database';
import { conflict, notFound } from '../../platform/problem';

const fields = { id: true, name: true, minutes: true, patientBookable: true, version: true };

/** The database keeps names unique among a group's types, whatever the case. */
async function unlessNameTaken<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw conflict(schedulingProblem.nameTaken);
    }
    throw error;
  }
}

/** What an appointment can be for. One list per clinic group, kept by its clinic admins. */
@Injectable()
export class AppointmentTypesService {
  constructor(private readonly db: Database) {}

  /** By name. Patients get only the types they can book themselves. */
  list(ctx: TenantContext): Promise<AppointmentType[]> {
    return this.db.for(ctx).appointmentType.findMany({
      where: { deletedAt: null, ...(ctx.actor.kind === 'patient' && { patientBookable: true }) },
      select: fields,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  create(ctx: TenantContext, input: CreateAppointmentType): Promise<AppointmentType> {
    return unlessNameTaken(
      this.db.for(ctx).appointmentType.create({
        data: { ...input, clinicGroupId: ctx.clinicGroupId },
        select: fields,
      }),
    );
  }

  async update(
    ctx: TenantContext,
    id: string,
    { version, ...changes }: UpdateAppointmentType,
  ): Promise<AppointmentType> {
    const db = this.db.for(ctx);
    const { count } = await unlessNameTaken(
      db.appointmentType.updateMany({
        where: { id, version, deletedAt: null },
        data: { ...changes, version: { increment: 1 } },
      }),
    );
    const current = await db.appointmentType.findFirst({
      where: { id, deletedAt: null },
      select: fields,
    });
    if (!current) throw notFound('appointment-type');
    if (count === 0) throw conflict(schedulingProblem.versionConflict);
    return current;
  }

  /** Takes the type off the list. Appointments that were booked with it keep it. */
  async remove(ctx: TenantContext, id: string): Promise<void> {
    const { count } = await this.db.for(ctx).appointmentType.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date(), version: { increment: 1 } },
    });
    if (count === 0) throw notFound('appointment-type');
  }
}
