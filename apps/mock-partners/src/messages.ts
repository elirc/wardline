import { randomUUID } from 'node:crypto';
import { z } from 'zod';

export const messageInput = z.object({
  channel: z.enum(['email', 'sms']),
  to: z.string().min(3),
  subject: z.string().optional(),
  body: z.string().min(1),
});

export interface Message extends z.infer<typeof messageInput> {
  id: string;
  sentAt: string;
}

const KEEP = 500;

/** Stands in for the email and SMS providers. Nothing leaves this machine. */
export class Outbox {
  private readonly messages: Message[] = [];

  add(input: z.infer<typeof messageInput>): Message {
    const message = { ...input, id: randomUUID(), sentAt: new Date().toISOString() };
    this.messages.unshift(message);
    this.messages.length = Math.min(this.messages.length, KEEP);
    return message;
  }

  list(to?: string): Message[] {
    return to ? this.messages.filter((message) => message.to === to) : [...this.messages];
  }
}

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/** The page developers open to read what the application "sent". */
export function renderOutbox(messages: Message[]): string {
  const rows = messages.map(
    ({ channel, to, subject, body, sentAt }) => `<article>
<p><strong>${escape(to)}</strong> by ${channel}, <time>${sentAt}</time></p>
${subject ? `<h2>${escape(subject)}</h2>` : ''}<pre>${escape(body)}</pre>
</article>`,
  );
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Wardline mock messages</title>
<style>
body { font: 16px/1.5 system-ui, sans-serif; max-width: 44rem; margin: 2rem auto; padding: 0 1rem }
article { border-top: 1px solid #ccc; padding: 1rem 0 }
h2 { font-size: 1rem; margin: 0 }
pre { font: inherit; white-space: pre-wrap; margin: 0.25rem 0 }
</style>
<h1>Mock email and SMS</h1>
${rows.join('\n') || '<p>Nothing has been sent since this service started.</p>'}
</html>`;
}
