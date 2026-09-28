import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Env } from '../../src/platform/env';
import { MessageGateway } from '../../src/platform/messages';

describe('MessageGateway', () => {
  let server: Server;
  let status = 202;
  const received: { url?: string; key?: string | string[]; body: unknown }[] = [];
  let gateway: MessageGateway;

  beforeAll(async () => {
    server = createServer((request, response) => {
      let text = '';
      request.on('data', (chunk) => (text += chunk));
      request.on('end', () => {
        const key = request.headers['idempotency-key'];
        received.push({ url: request.url, key, body: JSON.parse(text) });
        response.writeHead(status).end('{"error":"no thanks, nurse@example.com"}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    gateway = new MessageGateway({ PARTNERS_URL: `http://127.0.0.1:${port}` } as Env);
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  const message = { channel: 'email' as const, to: 'nurse@example.com', body: 'Hello' };

  it('posts the message with a key that a retry repeats', async () => {
    await gateway.send(message, 'event-1');
    expect(received).toEqual([{ url: '/messages', key: 'event-1', body: message }]);
  });

  it('fails when the provider refuses, without repeating what the provider said', async () => {
    status = 503;
    const failure = gateway.send(message, 'event-2');
    await expect(failure).rejects.toThrow('The message provider answered 503');
    await expect(failure).rejects.not.toThrow(/example\.com/);
  });
});
