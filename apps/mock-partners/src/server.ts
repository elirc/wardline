import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { messageInput, Outbox, renderOutbox } from './messages';
import { webhook, type Behaviour, type WebhookSender } from './webhooks';

export type Route = (body: unknown, key: string) => { status: number; body: unknown };

const MAX_BODY = 256 * 1024;

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || 'null');
}

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

/** Adds a path for one partner, such as "POST /pharmacy/orders". */
export type Routes = Record<string, Route>;

/**
 * One small server with several personalities. A request that repeats an Idempotency-Key gets
 * the first answer again, so a retry never creates a second order or claim.
 */
export function createPartnerServer(options: {
  routes?: Routes;
  behaviour: Behaviour;
  outbox?: Outbox;
  random?: () => number;
  /** Where webhooks go. Without one, this server only answers. */
  sender?: Pick<WebhookSender, 'schedule'>;
}): Server {
  const { routes = {}, behaviour, outbox = new Outbox(), random = Math.random, sender } = options;
  const answers = new Map<string, ReturnType<Route>>();

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const name = `${request.method} ${url.pathname}`;
    if (name === 'GET /health') return json(response, 200, { status: 'ok' });
    if (name === 'GET /') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return response.end(renderOutbox(outbox.list()));
    }
    if (name === 'GET /messages') {
      return json(response, 200, outbox.list(url.searchParams.get('to') ?? undefined));
    }
    if (name === 'POST /messages') {
      const message = messageInput.safeParse(await readJson(request));
      if (!message.success) return json(response, 422, { error: 'invalid message' });
      return json(response, 202, { id: outbox.add(message.data).id });
    }

    // For a developer: POST /send/lab with any JSON sends it on as that partner's webhook.
    const sendAs = /^POST \/send\/(pharmacy|lab|clearinghouse)$/.exec(name)?.[1];
    if (sendAs && sender) {
      const hook = webhook(sendAs, await readJson(request));
      sender.schedule(hook);
      return json(response, 202, { deliveryId: hook.deliveryId });
    }

    const route = routes[name];
    if (!route) return json(response, 404, { error: 'no such route' });
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string') return json(response, 400, { error: 'missing idempotency-key' });
    const body = await readJson(request);
    const luck = random();
    const failed = () => json(response, 503, { error: 'try again later' });
    if (luck < behaviour.failureRate / 2) return failed();
    const scoped = `${name} ${key}`;
    const answer = answers.get(scoped) ?? route(body, key);
    answers.set(scoped, answer);
    if (luck < behaviour.failureRate) return failed();
    return json(response, answer.status, answer.body);
  }

  return createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) json(response, 400, { error: 'unreadable request' });
    });
  });
}
