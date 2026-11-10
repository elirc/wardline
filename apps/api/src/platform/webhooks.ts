import { createHmac, timingSafeEqual } from 'node:crypto';
import { applyDecorators, Inject, Injectable, Logger, SetMetadata } from '@nestjs/common';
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
 * What a domain writes to receive one partner's messages. Messages can arrive twice, late and
 * in any order. The inbox takes care of "twice"; the other two are the domain's state machine.
 */
export interface WebhookProcessor {
  /**
   * The clinic group that the message is about, found from a reference we gave the partner.
   * Null when nothing matches yet: the answer can overtake our own record of the request, so
   * the inbox tries again later.
   */
  groupOf(message: PartnerMessage): Promise<string | null>;
  /**
   * Does the work, in a transaction that also marks the message as processed. Do all database
   * work through `tx`. If this throws, nothing is kept and the inbox tries again later.
   */
  process(ctx: TenantContext, tx: Db, message: PartnerMessage): Promise<void>;
}

const PROCESSOR = 'wardline:webhook-processor';

/** Registers a class as the processor of one partner's messages. Each partner has one. */
export const WebhookProcessor = (partner: Partner) =>
  applyDecorators(Injectable(), SetMetadata(PROCESSOR, partner));

/** Finds every webhook processor among the application's providers. */
@Injectable()
export class WebhookRegistry {
  readonly processors = new Map<Partner, WebhookProcessor>();
  private scanned = false;

  constructor(private readonly discovery: DiscoveryService) {}

  scan(): this {
    if (this.scanned) return this;
    this.scanned = true;
    for (const { instance, metatype } of this.discovery.getProviders()) {
      if (!instance || typeof instance !== 'object' || !metatype) continue;
      const partner = Reflect.getMetadata(PROCESSOR, metatype) as Partner | undefined;
      if (!partner) continue;
      const processor = instance as Partial<WebhookProcessor>;
      if (typeof processor.groupOf !== 'function' || typeof processor.process !== 'function') {
        throw new Error(`${metatype.name} needs groupOf and process to be a webhook processor`);
      }
      if (this.processors.has(partner)) throw new Error(`Two processors handle ${partner}`);
      this.processors.set(partner, processor as WebhookProcessor);
    }
    return this;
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

/** No group matched. Its message is fixed, so it is safe wherever it ends up. */
class NothingMatches extends Error {
  constructor() {
    super('The message refers to nothing we know yet');
    this.name = 'NothingMatches';
  }
}

interface StoredDelivery {
  id: string;
  partner: string;
  deliveryId: string;
  body: string;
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
  private readonly secrets: string[];

  constructor(
    @Inject(ENV) env: Env,
    private readonly db: Database,
    private readonly registry: WebhookRegistry,
  ) {
    const { PARTNER_WEBHOOK_SECRET: current, PARTNER_WEBHOOK_SECRET_PREVIOUS: previous } = env;
    this.secrets = previous ? [current, previous] : [current];
  }

  /**
   * Checks and stores one message. Returns false when it was already here. Throws unless the
   * signature covers this time, this delivery ID and exactly these bytes.
   */
  async receive(
    partner: string,
    { timestamp = '', deliveryId = '', signature = '' }: SignedHeaders,
    rawBody: Buffer,
    now = Date.now(),
  ): Promise<boolean> {
    const readable =
      TIMESTAMP.test(timestamp) && DELIVERY_ID.test(deliveryId) && SIGNATURE.test(signature);
    if (!readable || !this.signedBy(signature, `${timestamp}.${deliveryId}.`, rawBody)) {
      throw refused('webhook-signature-invalid');
    }
    // Only after the signature, so that a stranger learns nothing about our clock or partners.
    // A time from the future is refused too: it would stay replayable for longer than agreed.
    if (Math.abs(now / 1000 - Number(timestamp)) > MAX_AGE_SECONDS) {
      throw refused('webhook-timestamp-out-of-range');
    }
    if (!PARTNERS.includes(partner as Partner)) throw new ProblemError(404, 'route-not-found');
    if (rawBody.length === 0) throw new ProblemError(400, 'webhook-body-empty');

    // ON CONFLICT DO NOTHING: of two copies that arrive together, one waits and stores nothing.
    const { count } = await this.db.unscoped.webhookDelivery.createMany({
      data: [{ partner, deliveryId, body: rawBody.toString('utf8') }],
      skipDuplicates: true,
    });
    this.logger.log({ msg: 'webhook received', partner, deliveryId, repeat: count === 0 });
    return count === 1;
  }

  /** Compares against every secret in constant time, without stopping at the first match. */
  private signedBy(signature: string, prefix: string, rawBody: Buffer): boolean {
    const given = Buffer.from(signature, 'hex');
    const matches = this.secrets.map((secret) =>
      timingSafeEqual(given, createHmac('sha256', secret).update(prefix).update(rawBody).digest()),
    );
    return matches.includes(true);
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
    const { processors } = this.registry.scan();
    if (processors.size === 0) return 0;
    const due = await this.db.unscoped.webhookDelivery.findMany({
      where: {
        partner: { in: [...processors.keys()] },
        processedAt: null,
        failedAt: null,
        nextAttemptAt: { lte: now },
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
    for (const delivery of due) {
      const processor = processors.get(delivery.partner as Partner);
      if (processor) await this.attempt(delivery, processor, now);
    }
    return due.length;
  }

  private async attempt(delivery: StoredDelivery, processor: WebhookProcessor, now: Date) {
    const { id, partner } = delivery;
    try {
      const message: PartnerMessage = {
        id,
        partner: partner as Partner,
        deliveryId: delivery.deliveryId,
        receivedAt: delivery.receivedAt,
        payload: JSON.parse(delivery.body),
      };
      const clinicGroupId = await processor.groupOf(message);
      if (!clinicGroupId) throw new NothingMatches();
      const ctx = systemContext(clinicGroupId, `webhook.${partner}`);
      await this.db.transaction(ctx, async (tx) => {
        // A second worker with the same message waits here until this commits, then finds
        // nothing to mark and leaves.
        const { count } = await tx.webhookDelivery.updateMany({
          where: { id, processedAt: null },
          data: { processedAt: new Date() },
        });
        if (count === 1) await processor.process(ctx, tx, message);
      });
    } catch (error) {
      const attempt = delivery.attempts + 1;
      const gaveUp = attempt >= MAX_ATTEMPTS;
      await this.db.unscoped.webhookDelivery.updateMany({
        where: { id, processedAt: null },
        data: {
          attempts: attempt,
          nextAttemptAt: new Date(now.getTime() + FIRST_RETRY_MS * 2 ** (attempt - 1)),
          failedAt: gaveUp ? new Date() : null,
        },
      });
      // A processor's error can quote the message it could not handle, so its text stays out.
      this.logger.error({
        msg: gaveUp ? 'webhook failed for the last time' : 'webhook failed, will try again',
        delivery: id,
        partner,
        attempt,
        fault: locateError(error),
      });
    }
  }
}
