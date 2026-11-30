import { z } from 'zod';
import { id, instant, page, pageQuery } from './common';

/**
 * Messages between a patient and the care team of a clinic, under /api/v1. The patient uses
 * `/portal/threads`, which works on whoever is signed in and takes no patient ID. Physicians
 * and nurses use `/threads`.
 */

/**
 * The one thing the product says about messages, shown wherever somebody writes or reads
 * them. Screens add nothing medical to it: no advice, no urgency and no suggestion.
 */
export const MESSAGES_NOTICE = 'Messages are not for emergencies.';

/** Codes that screens act on. */
export const messagesProblem = {
  /** 409: the thread is closed and takes no more messages. The patient starts a new one. */
  threadClosed: 'thread-closed',
  /** 409: the thread holds as many messages as one thread may. The patient starts a new one. */
  threadFull: 'thread-full',
  /** 422: the patient is not registered at the clinic the thread is for. */
  patientNotAtClinic: 'patient-not-at-clinic',
} as const;

/** A thread is read whole, so it holds at most this many messages. */
export const MAX_THREAD_MESSAGES = 200;

export const threadStatus = z.enum(['open', 'closed']);
export type ThreadStatus = z.infer<typeof threadStatus>;

/** Who wrote a message. The care team answers as one, whoever of them is writing. */
export const messageSender = z.enum(['patient', 'care_team']);
export type MessageSender = z.infer<typeof messageSender>;

const subject = z.string().trim().min(1).max(120);
const body = z.string().trim().min(1).max(2000);

export const message = z.object({
  id,
  from: messageSender,
  body: z.string(),
  sentAt: instant,
});
export type Message = z.infer<typeof message>;

export const thread = z.object({
  id,
  patientId: id,
  /** The clinic whose care team the patient writes to. */
  clinicId: id,
  subject: z.string(),
  status: threadStatus,
  startedAt: instant,
  lastMessageAt: instant,
  closedAt: instant.nullable(),
  messageCount: z.number().int(),
  /** Messages from the other side that the reader's side has not opened yet. */
  unread: z.number().int(),
});
export type Thread = z.infer<typeof thread>;

/** A thread with all its messages, oldest first. Opening it marks them as read. */
export const threadWithMessages = thread.extend({ messages: z.array(message) });
export type ThreadWithMessages = z.infer<typeof threadWithMessages>;

/** Newest activity first. `unread` counts every thread of the list, not only this page. */
export const threadList = page(thread).extend({ unread: z.number().int() });
export type ThreadList = z.infer<typeof threadList>;

// GET /portal/threads takes `pageQuery`.

// GET /threads

export const clinicThreadsQuery = pageQuery.extend({
  clinicId: id,
  status: threadStatus.optional(),
});
export type ClinicThreadsQuery = z.infer<typeof clinicThreadsQuery>;

// POST /portal/threads

export const startThreadRequest = z.object({
  /** A clinic where the patient is registered. */
  clinicId: id,
  subject,
  body,
});
export type StartThreadRequest = z.infer<typeof startThreadRequest>;

// POST /portal/threads/:id/messages and POST /threads/:id/messages

export const sendMessageRequest = z.object({ body });
export type SendMessageRequest = z.infer<typeof sendMessageRequest>;
