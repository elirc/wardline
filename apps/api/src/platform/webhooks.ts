import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  applyDecorators,
  Inject,
  Injectable,
  Logger,
  SetMetadata,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import type { Db } from '@wardline/db';
import { systemContext, type TenantContext } from './context';
import { Database } from './database';
import { ENV, type Env } from './env';
import { Scheduled } from './events';
import { locateError } from './logging';
import { ProblemError } from './problem';

export const PARTNERS = ['pharmacy', 'lab', 'clearinghouse'] as const;
export type Partner = (typeof PARTNERS)[number];

/** One stored message from a partner, as a processor sees it. */
export interface PartnerMessage {
  /** Our own ID for the stored message. The one to write to a log. */
  id: string;
  partner: Partner;
  /** The partner's ID for the message. */
  deliveryId: string;
  receivedAt: Date;
  /** The body, parsed and not checked. It can hold patient data, so it never goes to a log. */
  payload: unknown;
}

/**
 * What `prepare` found out about a message.
 * - A group and the checked data: process it there.
 * - `later`: it refers to nothing we know yet. The answer to a request can overtake our own
 *   record of it, so the inbox tries again.
 * - `ignore`: it is not for us and never will be, such as a test ping, a kind of message we
 *   do not handle, or a body that does not fit the schema. It is closed without a retry.
 */
export type Prepared<T> = { clinicGroupId: string; data: T } | 'later' | 'ignore';

/**
 * What a domain writes to receive one partner's messages. Messages can arrive twice, late and
 * in any order. The inbox takes care of "twice"; the other two are the domain's state machine.
 */
export interface WebhookProcessor<T = unknown> {
  /**
   * Checks the payload against the domain's schema and finds out which clinic group it is
   * about. The group comes from our own row, found through a reference that we gave the
   * partner, and never from an ID in the payload: a partner must not be able to choose whose
   * records it changes. This is the one place that reads across groups, and it writes nothing.
   */
  prepare(message: PartnerMessage): Promise<Prepared<T>>;
  /**
   * Does the work with the data that `prepare` returned, in a transaction that also marks
   * the message as processed. Do all database work through `tx`. If this throws, nothing is
   * kept and the inbox tries again later.
   */
  process(ctx: TenantContext, tx: Db, message: PartnerMessage, data: T): Promise<void>;
}

const PROCESSOR = 'wardline:webhook-processor';

/** Registers a class as the processor of one partner's messages. Each partner has one. */
export const WebhookProcessor = (partner: Partner) =>
  applyDecorators(Injectable(), SetMetadata(PROCESSOR, partner));

/**
 * Finds every webhook processor among the application's providers, once, at start-up. Two
 * processors for one partner, or a class without both methods, stop the API and the worker
 * from starting.
 */
@Injectable()
export class WebhookRegistry implements OnApplicationBootstrap {
  private found?: ReadonlyMap<Partner, WebhookProcessor>;

  constructor(private readonly discovery: DiscoveryService) {}

  onApplicationBootstrap() {
    this.found = this.scan();
  }

  /** Kept only when the whole scan succeeded, so a faulty set-up is never half in use. */
  get processors(): ReadonlyMap<Partner, WebhookProcessor> {
    return (this.found ??= this.scan());
  }

  private scan(): Map<Partner, WebhookProcessor> {
    const processors = new Map<Partner, WebhookProcessor>();
    for (const { instance, metatype } of this.discovery.getProviders()) {
      if (!instance || typeof instance !== 'object' || !metatype) continue;
      const partner = Reflect.getMetadata(PROCESSOR, metatype) as Partner | undefined;
      if (!partner) continue;
      const processor = instance as Partial<WebhookProcessor>;
      if (typeof processor.prepare !== 'function' || typeof processor.process !== 'function') {
        throw new Error(`${metatype.name} needs prepare and process to be a webhook processor`);
      }
      if (processors.has(partner)) throw new Error(`Two processors handle ${partner}`);
      processors.set(partner, processor as WebhookProcessor);
    }
    return processors;
  }
}

/** What the partner sends beside the body. */
export interface SignedHeaders {
  timestamp?: string;
  deliveryId?: string;
  signature?: string;
}

const MAX_AGE_SECONDS = 5 * 60;
const MAX_ATTEMPTS = 8;
const FIRST_RETRY_MS = 1_000;
const POLL_MS = 1_000;
const BATCH = 50;

const TIMESTAMP = /^\d{1,12}$/;
const DELIVERY_ID = /^[\w.:-]{1,128}$/;
const SIGNATURE = /^[0-9a-f]{64}$/;

const refused = (code: string) => new ProblemError(403, code);
const unreadable = () => new ProblemError(400, 'webhook-body-invalid');

/** Strict: bytes that are not UTF-8 are an error, and a byte order mark is not dropped. */
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * The text of a body that the worker will be able to read: UTF-8, and a JSON object or list.
 * It is checked on the very string that is stored, so a 202 never covers a body that only
 * the request's parser could make sense of.
 */
function readableText(rawBody: Buffer): string {
  try {
    const text = utf8.decode(rawBody);
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null) return text;
  } catch {
    // Falls through: the reason is the same for the caller.
  }
  throw unreadable();
}

interface DueDelivery {
  id: string;
  partner: string;
  deliveryId: string;
  body: string | null;
  receivedAt: Date;
  attempts: number;
}

/**
 * Receives signed messages from partners (ADR 6). The API stores each one once and answers at
 * once. The worker hands it to the partner's processor, and retries when that fails.
 *
 * Bodies hold patient data. Everything logged here is an ID, a partner name or a count.
 */
@Injectable()
export class WebhookInbox {
  private readonly logger = new Logger(WebhookInbox.name);
  /** Each partner's current secret, and the one before it while the partner changes over. */
  private readonly secrets: Record<Partner, string[]>;

  constructor(
    @Inject(ENV) env: Env,
    private readonly db: Database,
    private readonly registry: WebhookRegistry,
  ) {
    const known = (...secrets: (string | undefined)[]) =>
      secrets.filter((secret): secret is string => Boolean(secret));
    this.secrets = {
      pharmacy: known(
        env.PARTNER_WEBHOOK_SECRET_PHARMACY,
        env.PARTNER_WEBHOOK_SECRET_PHARMACY_PREVIOUS,
      ),
      lab: known(env.PARTNER_WEBHOOK_SECRET_LAB, env.PARTNER_WEBHOOK_SECRET_LAB_PREVIOUS),
      clearinghouse: known(
        env.PARTNER_WEBHOOK_SECRET_CLEARINGHOUSE,
        env.PARTNER_WEBHOOK_SECRET_CLEARINGHOUSE_PREVIOUS,
      ),
    };
  }

  /**
   * Checks and stores one message. Returns false when it was already here. Throws unless the
   * partner in the path signed this time, its own name, this delivery ID and exactly these
   * bytes with its own secret.
   */
  async receive(
    partner: string,
    { timestamp = '', deliveryId = '', signature = '' }: SignedHeaders,
    rawBody: Buffer,
    now = Date.now(),
  ): Promise<boolean> {
    const readable =
      TIMESTAMP.test(timestamp) && DELIVERY_ID.test(deliveryId) && SIGNATURE.test(signature);
    // A name that is not a partner has no secret, and so no signature that fits.
    const secrets = PARTNERS.includes(partner as Partner) ? this.secrets[partner as Partner] : [];
    const signed = `${timestamp}.${partner}.${deliveryId}.`;
    if (!readable || !signedBy(secrets, signature, signed, rawBody)) {
      throw refused('webhook-signature-invalid');
    }
    // Only after the signature, so that a stranger learns nothing about our clock.
    // A time from the future is refused too: it would stay replayable for longer than agreed.
    if (Math.abs(now / 1000 - Number(timestamp)) > MAX_AGE_SECONDS) {
      throw refused('webhook-timestamp-out-of-range');
    }
    const body = readableText(rawBody);

    // ON CONFLICT DO NOTHING: of two copies that arrive together, one waits and stores nothing.
    const { count } = await this.db.unscoped.webhookDelivery.createMany({
      data: [{ partner, deliveryId, body }],
      skipDuplicates: true,
    });
    this.logger.log({ msg: 'webhook received', partner, deliveryId, repeat: count === 0 });
    return count === 1;
  }

  @Scheduled('webhook-inbox', POLL_MS)
  async poll(): Promise<void> {
    // A full batch means there is probably more waiting.
    while ((await this.processWaiting()) === BATCH);
  }

  /**
   * Hands every message that is due to its processor, oldest first. Returns how many it tried.
   * Messages for a partner without a processor stay where they are until one is registered.
   */
  async processWaiting(now = new Date()): Promise<number> {
    const { processors } = this.registry;
    if (processors.size === 0) return 0;
    const due = await this.db.unscoped.webhookDelivery.findMany({
      where: {
        partner: { in: [...processors.keys()] },
        processedAt: null,
        failedAt: null,
        nextAttemptAt: { lte: now },
        body: { not: null },
      },
      orderBy: { receivedAt: 'asc' },
      take: BATCH,
      select: {
        id: true,
        partner: true,
        deliveryId: true,
        body: true,
        receivedAt: true,
        attempts: true,
      },
    });
    let tried = 0;
    for (const delivery of due) {
      const processor = processors.get(delivery.partner as Partner);
      if (processor && (await this.attempt(delivery, processor, now))) tried += 1;
    }
    return tried;
  }

  /** Returns false when another worker had taken the message first. */
  private async attempt(delivery: DueDelivery, processor: WebhookProcessor, now: Date) {
    const { id, partner } = delivery;
    const attempt = delivery.attempts + 1;
    const last = attempt >= MAX_ATTEMPTS;
    // Counted and committed before the processor runs. A message that kills the worker then
    // uses up its attempts like any other, and does not come back first for ever. It also
    // settles which of two workers has this attempt.
    const { count } = await this.db.unscoped.webhookDelivery.updateMany({
      where: { id, processedAt: null, attempts: delivery.attempts },
      data: {
        attempts: attempt,
        nextAttemptAt: new Date(now.getTime() + FIRST_RETRY_MS * 2 ** (attempt - 1)),
        failedAt: last ? new Date() : null,
      },
    });
    if (count === 0) return false;

    const outcome = last ? 'for the last time' : 'will try again';
    const about = { delivery: id, partner, attempt };
    try {
      const message: PartnerMessage = {
        id,
        partner: partner as Partner,
        deliveryId: delivery.deliveryId,
        receivedAt: delivery.receivedAt,
        payload: JSON.parse(delivery.body ?? ''),
      };
      const prepared = await processor.prepare(message);
      if (prepared === 'later') {
        // Expected now and then, so it is not reported as a fault.
        this.logger.warn({ msg: `webhook matches nothing yet, ${outcome}`, ...about });
      } else if (prepared === 'ignore') {
        await this.db.unscoped.webhookDelivery.updateMany({
          where: { id, processedAt: null },
          data: { processedAt: new Date(), outcome: 'ignored', failedAt: null },
        });
        this.logger.log({ msg: 'webhook ignored by its processor', ...about });
      } else {
        const { clinicGroupId, data } = prepared;
        const ctx = systemContext(clinicGroupId, `webhook.${partner}`);
        await this.db.transaction(ctx, async (tx) => {
          // A second worker with the same message waits here until this commits, then finds
          // nothing to mark and leaves.
          const marked = await tx.webhookDelivery.updateMany({
            where: { id, processedAt: null },
            data: { processedAt: new Date(), outcome: 'processed', clinicGroupId, failedAt: null },
          });
          if (marked.count === 1) await processor.process(ctx, tx, message, data);
        });
      }
    } catch (error) {
      // A processor's error can quote the message it could not handle, so its text stays out.
      this.logger.error({ msg: `webhook failed, ${outcome}`, ...about, fault: locateError(error) });
    }
    return true;
  }
}

/** Compares against every secret in constant time, without stopping at the first match. */
function signedBy(secrets: string[], signature: string, signed: string, rawBody: Buffer) {
  const given = Buffer.from(signature, 'hex');
  const matches = secrets.map((secret) =>
    timingSafeEqual(given, createHmac('sha256', secret).update(signed).update(rawBody).digest()),
  );
  return matches.includes(true);
}
