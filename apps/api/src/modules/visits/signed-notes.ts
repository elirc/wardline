import type { Db } from '@wardline/db';

/**
 * Whether the visit has a signed note, which completing it needs. A draft does not count,
 * and neither does an amendment that is not signed yet. A signed note never becomes a draft
 * again, so a yes stays a yes without a lock.
 *
 * This is where visit notes meet the visit. WL-31 brings the routes that write and sign
 * notes, and the notes service takes this question over. Until then no request can make a
 * signed note, so the answer is no for every visit that was not arranged by a test.
 */
export async function hasSignedNote(
  tx: Db,
  clinicGroupId: string,
  visitId: string,
): Promise<boolean> {
  const note = await tx.visitNote.findFirst({
    where: { clinicGroupId, visitId, status: 'signed' },
    select: { id: true },
  });
  return note !== null;
}
