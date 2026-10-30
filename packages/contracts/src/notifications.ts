import { z } from 'zod';
import { id, instant, page, pageQuery } from './common';

/** What happened. The app has the words for each kind. A new consumer adds its kind here. */
export const notificationKind = z.enum(['break-glass.opened']);
export type NotificationKind = z.infer<typeof notificationKind>;

/** The kinds of record a notification can point to. */
export const notificationResource = z.enum(['break-glass-grant']);
export type NotificationResource = z.infer<typeof notificationResource>;

/**
 * One thing the signed-in person was told. It says that something happened and where to look.
 * It never names a patient: opening the record is a read of its own, checked and audited.
 */
export const notification = z.object({
  id,
  kind: notificationKind,
  resource: z.object({ type: notificationResource, id }),
  /** The clinic it concerns, when there is one. */
  clinicId: id.nullable(),
  createdAt: instant,
  readAt: instant.nullable(),
});
export type Notification = z.infer<typeof notification>;

/** GET /notifications: the caller's own, newest first. The web apps ask once a minute. */
export const notificationListQuery = pageQuery;
export type NotificationListQuery = z.infer<typeof notificationListQuery>;

export const notificationList = page(notification).extend({
  /** How many the caller has not read, on every page and not only this one. */
  unread: z.number().int(),
});
export type NotificationList = z.infer<typeof notificationList>;

/**
 * POST /notifications/read. Either the ones named, or every one up to and including `upTo`,
 * which is the newest the person was shown: one that arrived since then stays unread. IDs that
 * are not the caller's change nothing. Answers 200 with the count that is left.
 */
export const markNotificationsRead = z.union([
  z.strictObject({ ids: z.array(id).min(1).max(100) }),
  z.strictObject({ upTo: id }),
]);
export type MarkNotificationsRead = z.infer<typeof markNotificationsRead>;

export const notificationsRead = z.object({ unread: z.number().int() });
export type NotificationsRead = z.infer<typeof notificationsRead>;
