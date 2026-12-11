import type { Db } from '@wardline/db';

/** Where the buckets of one clinic begin: the first moment of the day 30, 60 and 90 days ago. */
export interface AgeLimits {
  clinicId: string;
  from30: string;
  from60: string;
  from90: string;
}

export interface OpenClaimsRow {
  clinicId: string;
  payerCode: string;
  payerName: string;
  claims: number;
  days0to30: bigint;
  days31to60: bigint;
  days61to90: bigint;
  over90: bigint;
}

/**
 * What is billed on open claims, by clinic, payer and age, for the clinics that have limits.
 *
 * It stays quick without a table or an index of its own. The statuses are written out so
 * that the worklist's index (clinic group, clinic, status, id) leads straight to the open
 * claims of each clinic, which are few beside those that were paid. A rejected claim is open
 * until its correction has been sent, and the index on `replaces_claim_id` answers that.
 */
export function openClaimsByAge(
  db: Db,
  clinicGroupId: string,
  limits: readonly AgeLimits[],
): Promise<OpenClaimsRow[]> {
  return db.$queryRaw<OpenClaimsRow[]>`
    SELECT c.clinic_id AS "clinicId",
           c.payer_code AS "payerCode",
           (array_agg(c.payer_name ORDER BY c.submitted_at DESC, c.id DESC))[1] AS "payerName",
           count(*)::int AS claims,
           COALESCE(sum(c.billed_cents) FILTER (WHERE c.submitted_at >= k.from30), 0)::bigint
             AS "days0to30",
           COALESCE(sum(c.billed_cents) FILTER (
             WHERE c.submitted_at < k.from30 AND c.submitted_at >= k.from60), 0)::bigint
             AS "days31to60",
           COALESCE(sum(c.billed_cents) FILTER (
             WHERE c.submitted_at < k.from60 AND c.submitted_at >= k.from90), 0)::bigint
             AS "days61to90",
           COALESCE(sum(c.billed_cents) FILTER (WHERE c.submitted_at < k.from90), 0)::bigint
             AS "over90"
    FROM jsonb_to_recordset(${JSON.stringify(limits)}::jsonb)
           AS k("clinicId" uuid, from30 timestamptz, from60 timestamptz, from90 timestamptz)
    JOIN claims c ON c.clinic_group_id = ${clinicGroupId}::uuid AND c.clinic_id = k."clinicId"
    WHERE c.status IN ('submitted', 'accepted', 'rejected')
      AND NOT EXISTS (
        SELECT 1 FROM claims sent
        WHERE sent.clinic_group_id = c.clinic_group_id
          AND sent.replaces_claim_id = c.id
          AND sent.status <> 'draft')
    GROUP BY c.clinic_id, c.payer_code
    ORDER BY c.clinic_id, c.payer_code`;
}
