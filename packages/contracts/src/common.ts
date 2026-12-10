import { z } from 'zod';

export const id = z.uuid();
export const localDate = z.iso.date();
export const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
export const instant = z.iso.datetime();
export const cents = z.number().int().safe();

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY_MS;

/** Checks a range of local dates, both included, of at most `days` days. */
export const atMostDays =
  (days: number) => (range: { from: string; to: string }, issues: z.RefinementCtx) => {
    const length = daysBetween(range.from, range.to) + 1;
    if (length < 1) {
      issues.addIssue({ code: 'custom', path: ['to'], message: 'Ends before it starts' });
    }
    if (length > days) {
      issues.addIssue({ code: 'custom', path: ['to'], message: `Ask for at most ${days} days` });
    }
  };

/** Lists use cursors, so rows added while someone is paging do not shift the pages. */
export const pageQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type PageQuery = z.infer<typeof pageQuery>;

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

/** The body of every error response (RFC 9457). */
export const problem = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  /** Stable, for programs. `title` is for people and may change. */
  code: z.string(),
  detail: z.string().optional(),
  requestId: z.string().optional(),
  /** Which fields were wrong. Never what was sent. */
  fields: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});
export type Problem = z.infer<typeof problem>;
