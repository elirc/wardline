import type { Db } from '@wardline/db';

export interface LockedProvider {
  id: string;
  staffMemberId: string;
  version: number;
}

/**
 * Takes the provider's row lock until the transaction ends (ADR 5). Whatever changes what a
 * provider can be booked for takes it first: bookings, and changes to hours and exceptions.
 * So two of them never work from the same picture. Answers null for an unknown provider, or
 * one in another clinic group.
 */
export async function lockProvider(
  tx: Db,
  clinicGroupId: string,
  providerId: string,
): Promise<LockedProvider | null> {
  const rows = await tx.$queryRaw<LockedProvider[]>`
    SELECT id, staff_member_id AS "staffMemberId", version
    FROM providers
    WHERE clinic_group_id = ${clinicGroupId}::uuid AND id = ${providerId}::uuid
    FOR NO KEY UPDATE`;
  return rows[0] ?? null;
}
