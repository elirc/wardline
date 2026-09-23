import { z } from 'zod';
import { createPartnerServer } from './server';

const rate = z.coerce.number().min(0).max(1);

const env = z
  .object({
    PARTNERS_PORT: z.coerce.number().int().default(3181),
    PARTNER_MAX_DELAY_MS: z.coerce.number().int().min(0).default(4_000),
    PARTNER_REPEAT_RATE: rate.default(0.1),
    PARTNER_FAILURE_RATE: rate.default(0.05),
  })
  .parse(process.env);

const server = createPartnerServer({
  behaviour: {
    maxDelayMs: env.PARTNER_MAX_DELAY_MS,
    repeatRate: env.PARTNER_REPEAT_RATE,
    failureRate: env.PARTNER_FAILURE_RATE,
  },
});

server.listen(env.PARTNERS_PORT, () => {
  process.stdout.write(`mock partners listening on ${env.PARTNERS_PORT}\n`);
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
