import { and, eq, gte } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  referralAttributions,
  referralCardFingerprints,
  referralLedger,
  referralLoginIps,
  referralPayoutProfiles,
  referralPayouts,
  users,
} from '../db/schema.ts';
import { recordAudit } from './audit.ts';
import { isUniqueViolation } from './dbErrors.ts';
import { liveStripeContextAllowed } from './deployGuard.ts';
import { env } from './env.ts';
import { id } from './ids.ts';

const DAY_MS = 86_400_000;

/** EUR 500 in a calendar month, unless REFERRAL_CASH_MONTHLY_CAP_CENTS overrides it. */
export function cashMonthlyCapCents(): number {
  const raw = Number(process.env.REFERRAL_CASH_MONTHLY_CAP_CENTS ?? 50_000);
  if (!Number.isFinite(raw) || raw <= 0) return 50_000;
  return Math.floor(raw);
}

export function stripeIdempotencyKey(kind: 'credit' | 'transfer' | 'customer' | 'connect', stableId: string): string {
  return `stm-referral-${kind}-${stableId}`.slice(0, 255);
}

/** Negative amount is a credit on the customer's next invoice. Currency is always EUR. */
export function creditBalanceParams(amountCents: number, payoutId: string, userId: string) {
  return {
    amount: -Math.abs(Math.floor(amountCents)),
    currency: 'eur' as const,
    description: 'STM referral credit',
    metadata: { payoutId, userId },
  };
}

export function transferParams(amountCents: number, destination: string, payoutId: string) {
  return {
    amount: Math.abs(Math.floor(amountCents)),
    currency: 'eur' as const,
    destination,
    metadata: { payoutId },
  };
}

export function cashRiskReasons(input: {
  accountCreatedAt: Date;
  now: Date;
  reversedWithin60Days: boolean;
  sharesCardOrIp: boolean;
  alreadyThisMonthCents: number;
  amountCents: number;
  capCents: number;
}): string[] {
  const reasons: string[] = [];
  if (input.now.getTime() - input.accountCreatedAt.getTime() < 30 * DAY_MS) reasons.push('account_under_30_days');
  if (input.reversedWithin60Days) reasons.push('reversal_within_60_days');
  if (input.sharesCardOrIp) reasons.push('shared_card_or_ip');
  if (input.alreadyThisMonthCents + input.amountCents > input.capCents) reasons.push('monthly_cap');
  return reasons;
}

async function sharesCardOrIp(referrerId: string): Promise<boolean> {
  const referred = await db
    .select()
    .from(referralAttributions)
    .where(eq(referralAttributions.referrerUserId, referrerId))
    .all();
  const ids = new Set([referrerId, ...referred.map((row) => row.referredUserId)]);
  const cards = await db.select().from(referralCardFingerprints).all();
  const mine = new Set(cards.filter((row) => row.userId === referrerId).map((row) => row.fingerprint));
  if (cards.some((row) => row.userId !== referrerId && ids.has(row.userId) && mine.has(row.fingerprint))) return true;
  const ips = await db.select().from(referralLoginIps).all();
  const myIp = ips.find((row) => row.userId === referrerId)?.ipHash;
  return Boolean(myIp && ips.some((row) => row.userId !== referrerId && ids.has(row.userId) && row.ipHash === myIp));
}

/** Reasons to delay a cash transfer. Empty means it can be sent. */
export async function cashRiskForUser(userId: string, amountCents: number, now = new Date()): Promise<string[]> {
  const user = await db.select().from(users).where(eq(users.id, userId)).get();
  if (!user) return ['missing_account'];
  const since = new Date(now.getTime() - 60 * DAY_MS);
  const reversals = await db
    .select()
    .from(referralLedger)
    .where(and(eq(referralLedger.referrerUserId, userId), eq(referralLedger.kind, 'reversal'), gte(referralLedger.createdAt, since)))
    .all();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const payouts = await db.select().from(referralPayouts).where(eq(referralPayouts.referrerUserId, userId)).all();
  const alreadyThisMonthCents = payouts
    .filter((row) => row.method === 'cash' && row.requestedAt >= monthStart && row.status !== 'failed' && row.status !== 'cancelled')
    .reduce((sum, row) => sum + row.amountCents, 0);
  return cashRiskReasons({
    accountCreatedAt: user.createdAt,
    now,
    reversedWithin60Days: reversals.length > 0,
    sharesCardOrIp: await sharesCardOrIp(userId),
    alreadyThisMonthCents,
    amountCents,
    capCents: cashMonthlyCapCents(),
  });
}

export async function markCashHeld(payoutId: string, reasons: string[], actorEmail: string): Promise<void> {
  const reason = reasons.join(',');
  await db
    .update(referralPayouts)
    .set({ status: 'held', failureReason: reason.slice(0, 200), processedBy: actorEmail })
    .where(eq(referralPayouts.id, payoutId))
    .run();
  const row = await db.select().from(referralPayouts).where(eq(referralPayouts.id, payoutId)).get();
  await recordAudit({
    actorEmail,
    action: 'referral.cash_held',
    entityType: 'referral_payout',
    entityId: payoutId,
    userId: row?.referrerUserId,
    newValue: { reasons, amountCents: row?.amountCents ?? 0 },
  });
}

export type TransferApplier = (input: {
  userId: string;
  payoutId: string;
  amountCents: number;
  destination: string;
}) => Promise<{ externalRef: string }>;

export async function sendHeldCashPayouts(actorEmail: string, applyTransfer: TransferApplier, now = new Date()): Promise<{ sent: number; stillHeld: number }> {
  const held = await db.select().from(referralPayouts).all();
  let sent = 0;
  let stillHeld = 0;
  for (const row of held) {
    if (row.method !== 'cash' || row.rail !== 'stripe_connect' || row.status !== 'held') continue;
    const profile = await db.select().from(referralPayoutProfiles).where(eq(referralPayoutProfiles.userId, row.referrerUserId)).get();
    const reasons = await cashRiskForUser(row.referrerUserId, 0, now);
    if (reasons.length || !profile?.stripeConnectAccountId || profile.payoutsEnabled !== 1) {
      stillHeld += 1;
      if (reasons.length) await markCashHeld(row.id, reasons, actorEmail);
      continue;
    }
    try {
      const applied = await applyTransfer({
        userId: row.referrerUserId,
        payoutId: row.id,
        amountCents: row.amountCents,
        destination: profile.stripeConnectAccountId,
      });
      await db
        .update(referralPayouts)
        .set({ status: 'processing', externalRef: applied.externalRef, failureReason: null, processedBy: actorEmail })
        .where(eq(referralPayouts.id, row.id))
        .run();
      sent += 1;
    } catch {
      stillHeld += 1;
    }
  }
  await recordAudit({
    actorEmail,
    action: 'referral.cash_retry',
    entityType: 'referral_payout',
    newValue: { sent, stillHeld },
  });
  return { sent, stillHeld };
}

type ConnectEvent = {
  type: string;
  account?: string | null;
  data: { object: Record<string, unknown> };
};

export function referralStripeWritesAllowed(secret = env.stripeSecret): boolean {
  const key = secret.trim();
  if (key.startsWith('sk_test_') || key.startsWith('rk_test_')) return true;
  if (key.startsWith('sk_live_') || key.startsWith('rk_live_')) {
    return liveStripeContextAllowed(key) && (process.env.REFERRALS_ALLOW_LIVE_STRIPE ?? '').trim().toLowerCase() === 'true';
  }
  return false;
}

/** Creates the Connect transfer. Refuses a live key unless REFERRALS_ALLOW_LIVE_STRIPE is on. */
export async function executeStripeTransfer(input: {
  userId: string;
  payoutId: string;
  amountCents: number;
  destination: string;
}): Promise<{ externalRef: string }> {
  if (!referralStripeWritesAllowed()) throw new Error('stripe_live_blocked');
  const { default: Stripe } = await import('stripe');
  const stripe = new Stripe(env.stripeSecret);
  const transfer = await stripe.transfers.create(transferParams(input.amountCents, input.destination, input.payoutId), {
    idempotencyKey: stripeIdempotencyKey('transfer', input.payoutId),
  });
  return { externalRef: transfer.id };
}

export async function applyConnectWebhook(event: ConnectEvent): Promise<void> {
  if (event.type === 'account.updated') {
    const accountId = String(event.data.object.id ?? '');
    const enabled = event.data.object.payouts_enabled === true ? 1 : 0;
    if (!accountId) return;
    await db
      .update(referralPayoutProfiles)
      .set({ payoutsEnabled: enabled, updatedAt: new Date() })
      .where(eq(referralPayoutProfiles.stripeConnectAccountId, accountId))
      .run();
    return;
  }

  if (event.type === 'transfer.created' || event.type === 'transfer.reversed') {
    const meta = (event.data.object.metadata ?? {}) as { payoutId?: string };
    const payoutId = meta.payoutId;
    if (!payoutId) return;
    const row = await db.select().from(referralPayouts).where(eq(referralPayouts.id, payoutId)).get();
    if (!row) return;
    if (event.type === 'transfer.created' && event.data.object.reversed !== true) {
      await db
        .update(referralPayouts)
        .set({
          status: 'paid',
          externalRef: String(event.data.object.id ?? row.externalRef ?? ''),
          processedAt: new Date(),
          processedBy: 'stripe',
          failureReason: null,
        })
        .where(eq(referralPayouts.id, payoutId))
        .run();
      return;
    }
    if (row.status === 'failed') return;
    await db
      .update(referralPayouts)
      .set({ status: 'failed', failureReason: 'transfer_reversed', processedAt: new Date(), processedBy: 'stripe' })
      .where(eq(referralPayouts.id, payoutId))
      .run();
    try {
      await db.insert(referralLedger).values({
        id: id('rled_'),
        referrerUserId: row.referrerUserId,
        kind: 'payout_failed',
        amountCents: row.amountCents,
        commissionId: null,
        payoutId: row.id,
        externalId: `payout_failed:${row.id}`,
        note: 'transfer_reversed',
        createdAt: new Date(),
        createdBy: 'stripe',
      }).run();
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
    await recordAudit({
      actorEmail: 'stripe',
      action: 'referral.transfer_reversed',
      entityType: 'referral_payout',
      entityId: row.id,
      userId: row.referrerUserId,
      newValue: { amountCents: row.amountCents },
    });
    return;
  }

  if (event.type === 'payout.failed') {
    await recordAudit({
      actorEmail: 'stripe',
      action: 'referral.payout_bank_failed',
      entityType: 'stripe_account',
      entityId: event.account ?? null,
      newValue: { stripePayoutId: String(event.data.object.id ?? '') },
    });
  }
}

