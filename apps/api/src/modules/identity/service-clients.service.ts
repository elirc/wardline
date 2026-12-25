import { Injectable } from '@nestjs/common';
import type {
  IssuedServiceKey,
  Page,
  PageQuery,
  ServiceClient,
  ServiceClientCreate,
  ServiceKeyCreate,
} from '@wardline/contracts';
import type { Db, ServiceClient as ClientRow, ServiceClientKey as KeyRow } from '@wardline/db';
import { SERVICE_CLIENT_PERMISSIONS, type ServiceClientPermission } from '@wardline/permissions';
import type { Refused } from '../../platform/access';
import { AuditService } from '../../platform/audit';
import type { TenantContext } from '../../platform/context';
import { decodeCursor, toPage } from '../../platform/cursor';
import { Database } from '../../platform/database';
import { conflict, notFound, ProblemError } from '../../platform/problem';
import { hashToken, newServiceKey } from './secrets';

const HOUR_MS = 3_600_000;
/** `last_used_at` is written at most this often, so a busy client is not a write per request. */
const TOUCH_MS = 60_000;
/** "wl_" and four characters: 24 of the key's 256 random bits. */
const PREFIX_LENGTH = 7;

/** One answer for a key that is unknown, revoked or past its end. */
export const invalidKey = () => new ProblemError(401, 'invalid-api-key');

type ClientWithKeys = ClientRow & { keys: KeyRow[] };

const NEWEST_FIRST = { orderBy: { id: 'desc' } } as const;
const isForKeys = (name: string): name is ServiceClientPermission =>
  (SERVICE_CLIENT_PERMISSIONS as readonly string[]).includes(name);

/** Internal services that call the API with a key, and the keys they hold. */
@Injectable()
export class ServiceClientService {
  constructor(
    private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  /** The group's clients, newest first, revoked ones included. Never a key or its hash. */
  async list(ctx: TenantContext, { cursor, limit }: PageQuery): Promise<Page<ServiceClient>> {
    const [before] = cursor ? decodeCursor(cursor, 1) : [];
    const rows = await this.db.for(ctx).serviceClient.findMany({
      where: before ? { id: { lt: before } } : {},
      include: { keys: NEWEST_FIRST },
      ...NEWEST_FIRST,
      take: limit + 1,
    });
    return toPage(rows.map(toClient), limit, ({ id }) => [id]);
  }

  /** Makes a client with its first key. This answer is the only place the key ever appears. */
  async create(ctx: TenantContext, input: ServiceClientCreate): Promise<IssuedServiceKey> {
    const key = newServiceKey();
    try {
      return await this.db.transaction(ctx, async (tx) => {
        const { id } = await tx.serviceClient.create({
          data: { clinicGroupId: ctx.clinicGroupId, ...input },
        });
        return this.issue(ctx, tx, id, key);
      });
    } catch (error) {
      // The name is unique in the group, revoked clients included.
      if ((error as { code?: unknown } | null)?.code === 'P2002') {
        throw conflict('service-client-name-taken');
      }
      throw error;
    }
  }

  /**
   * Replaces a client's key without a gap: the new key works at once, and the keys it had keep
   * working for `overlapHours`, then end by themselves. Nobody has to remember to revoke them.
   * A key that already ends sooner keeps its own end.
   */
  async issueKey(
    ctx: TenantContext,
    clientId: string,
    { overlapHours }: ServiceKeyCreate,
  ): Promise<IssuedServiceKey> {
    const key = newServiceKey();
    return this.db.transaction(ctx, async (tx) => {
      const client = await tx.serviceClient.findFirst({ where: { id: clientId } });
      if (!client) throw notFound('service-client');
      if (client.revokedAt) throw conflict('service-client-revoked');
      const end = new Date(Date.now() + overlapHours * HOUR_MS);
      await tx.serviceClientKey.updateMany({
        where: {
          serviceClientId: clientId,
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: end } }],
        },
        data: { expiresAt: end },
      });
      return this.issue(ctx, tx, clientId, key);
    });
  }

  /** Ends one key now. The client's other keys go on working. Safe to repeat. */
  async revokeKey(ctx: TenantContext, clientId: string, keyId: string): Promise<void> {
    await this.db.transaction(ctx, async (tx) => {
      const key = await tx.serviceClientKey.findFirst({
        where: { id: keyId, serviceClientId: clientId },
      });
      if (!key) throw notFound('service-key');
      await tx.serviceClientKey.updateMany({
        where: { id: keyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.recordChange(ctx, tx, clientId);
    });
  }

  /** Ends a client and every key it holds, now and for good. Safe to repeat. */
  async revoke(ctx: TenantContext, clientId: string): Promise<void> {
    await this.db.transaction(ctx, async (tx) => {
      const client = await tx.serviceClient.findFirst({ where: { id: clientId } });
      if (!client) throw notFound('service-client');
      const revokedAt = new Date();
      await tx.serviceClient.updateMany({
        where: { id: clientId, revokedAt: null },
        data: { revokedAt },
      });
      await tx.serviceClientKey.updateMany({
        where: { serviceClientId: clientId, revokedAt: null },
        data: { revokedAt },
      });
      await this.recordChange(ctx, tx, clientId);
    });
  }

  /**
   * Who a key belongs to. Null for a key nobody ever made. A key we know and no longer accept
   * comes back as refused, so that the audit log can name the client that still uses it. This
   * runs before there is a TenantContext, on the unscoped client: the key says which group.
   */
  async authenticate(
    key: string,
    requestId?: string,
    now = new Date(),
  ): Promise<TenantContext | Refused | null> {
    const keys = this.db.unscoped.serviceClientKey;
    const found = await keys.findUnique({
      where: { keyHash: hashToken(key) },
      include: { client: true },
    });
    if (!found) return null;
    const { client } = found;
    const as = (permissions: ServiceClientPermission[]): TenantContext => ({
      clinicGroupId: client.clinicGroupId,
      actor: { kind: 'service', clientId: client.id, permissions },
      requestId,
    });
    // The client is looked at too, so a key made while its client was being revoked is no use.
    const ended = found.revokedAt ?? client.revokedAt ?? found.expiresAt;
    if (ended && ended <= now) return { refused: as([]), problem: invalidKey() };
    if (!found.lastUsedAt || now.getTime() - found.lastUsedAt.getTime() > TOUCH_MS) {
      await keys.update({ where: { id: found.id }, data: { lastUsedAt: now } });
    }
    return as(client.permissions.filter(isForKeys));
  }

  private async issue(
    ctx: TenantContext,
    tx: Db,
    clientId: string,
    key: string,
  ): Promise<IssuedServiceKey> {
    await tx.serviceClientKey.create({
      data: {
        clinicGroupId: ctx.clinicGroupId,
        serviceClientId: clientId,
        keyHash: hashToken(key),
        prefix: key.slice(0, PREFIX_LENGTH),
      },
    });
    await this.recordChange(ctx, tx, clientId);
    const client = await tx.serviceClient.findFirstOrThrow({
      where: { id: clientId },
      include: { keys: NEWEST_FIRST },
    });
    return { client: toClient(client), key };
  }

  /** Not patient data, and still worth a trace: these rows decide what a machine may read. */
  private recordChange(ctx: TenantContext, tx: Db, clientId: string): Promise<void> {
    return this.audit.record(ctx, tx, {
      action: 'service-client:manage',
      resourceType: 'service-client',
      resourceId: clientId,
    });
  }
}

const iso = (date: Date | null) => date?.toISOString() ?? null;

function toClient({ id, name, permissions, createdAt, revokedAt, keys }: ClientWithKeys) {
  return {
    id,
    name,
    permissions: permissions.filter(isForKeys),
    createdAt: createdAt.toISOString(),
    revokedAt: iso(revokedAt),
    keys: keys.map((key) => ({
      id: key.id,
      prefix: key.prefix,
      createdAt: key.createdAt.toISOString(),
      expiresAt: iso(key.expiresAt),
      revokedAt: iso(key.revokedAt),
      lastUsedAt: iso(key.lastUsedAt),
    })),
  } satisfies ServiceClient;
}
