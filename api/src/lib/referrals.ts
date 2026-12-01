import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { client, db } from '../db/index.ts';
import {
  billingCustomers,
  licenses,
  referralAlerts,
  referralAttributions,
  referralCardFingerprints,
  referralCodes,
  referralCommissions,
  referralLedger,
  referralLoginIps,
  referralPayoutProfiles,
  referralPayouts,
  subscriptions,
  users,
} from '../db/schema.ts';
import { recordAudit } from './audit.ts';
import { isUniqueViolation } from './dbErrors.ts';
import { liveStripeContextAllowed } from './deployGuard.ts';
import { cashRiskForUser, markCashHeld } from './stripePayouts.ts';
import { id } from './ids.ts';
import { isPlanId, PLANS, type PlanId } from './plans.ts';
import { recordSubscriptionEvent } from './subscriptionEvents.ts';

/** 35% stored per row so a later rate change does not rewrite history. */
export const REFERRAL_RATE_BPS = 3500;
export const HOLD_MS = 30 * 86_400_000;
export const COOKIE_SECONDS = 60 * 86_400;
export const CREDIT_MIN_CENTS = 500;
export const CASH_MIN_CENTS = 5000;
export const REF_COOKIE = 'stm_ref';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const DAY_MS = 86_400_000;

const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  'guerrillamail.net',
  'tempmail.com',
  'temp-mail.org',
  '10minutemail.com',
  'yopmail.com',
  'trashmail.com',
  'getnada.com',
  'sharklasers.com',
  'discard.email',
  'maildrop.cc',
  'guerrillamailblock.com',
]);

export class ReferralError extends Error {
  constructor(
    readonly code: string,
    readonly status = 400,
  ) {
    super(code);
  }
}

let referralsHeldOff = false;

/** DB kill switch. The host env still has to be on before this can leave the program running. */
export function setReferralsHeldOff(heldOff: boolean): void {
  referralsHeldOff = heldOff;
}

export function referralsEnabled(): boolean {
  if ((process.env.REFERRALS_ENABLED ?? '').trim().toLowerCase() !== 'true') return false;
  return !referralsHeldOff;
}

/** Live Stripe writes stay off unless production explicitly allows them. Test keys are allowed. */
export function stripeLiveWritesAllowed(secret: string): boolean {
  const key = secret.trim();
  if (!key) return false;
  if (key.startsWith('sk_test_') || key.startsWith('rk_test_')) return true;
  if (key.startsWith('sk_live_') || key.startsWith('rk_live_')) {
    return liveStripeContextAllowed(key) && (process.env.REFERRALS_ALLOW_LIVE_STRIPE ?? '').trim().toLowerCase() === 'true';
  }
  return false;
}

export function commissionCents(baseCents: number, rateBps = REFERRAL_RATE_BPS): number {
  if (!Number.isFinite(baseCents) || baseCents <= 0) return 0;
  return Math.floor((Math.floor(baseCents) * rateBps) / 10_000);
}

/**
 * Cash collected, excluding tax. `amountPaid` is Stripe's amount_paid, which is already
 * net of customer-balance credit. A zero cash amount earns nothing, so credit cannot
 * mint a new commission.
 */
export function cashBaseExcludingTax(input: {
  amountPaid: number;
  total?: number | null;
  tax?: number | null;
  totalExcludingTax?: number | null;
}): number {
  const paid = Math.max(0, Math.floor(input.amountPaid ?? 0));
  if (paid <= 0) return 0;
  const total = Math.floor(input.total ?? 0);
  let tax = Math.max(0, Math.floor(input.tax ?? 0));
  if (tax === 0 && input.totalExcludingTax != null && total > 0) {
    tax = Math.max(0, total - Math.floor(input.totalExcludingTax));
  }
  if (total <= 0 || tax <= 0) return paid;
  const excl = Math.max(0, total - tax);
  return Math.floor((paid * excl) / total);
}

export function checkoutPaymentBaseCents(amountTotal: number, amountTax = 0): number {
  return Math.max(0, Math.floor(amountTotal) - Math.max(0, Math.floor(amountTax)));
}

/** Lowercase, strip +tags, and ignore dots on Gmail. */
export function normalizeEmail(email: string): string {
  const lower = email.trim().toLowerCase();
  const at = lower.lastIndexOf('@');
  if (at <= 0) return lower;
  let local = lower.slice(0, at);
  let domain = lower.slice(at + 1);
  const plus = local.indexOf('+');
  if (plus >= 0) local = local.slice(0, plus);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}

export function isDisposableEmail(email: string): boolean {
  const domain = normalizeEmail(email).split('@')[1] ?? '';
  return DISPOSABLE_DOMAINS.has(domain);
}

export function hashIp(ip: string, salt = process.env.REFERRAL_IP_SALT || process.env.SESSION_SECRET || 'stm-ref'): string {
  return createHash('sha256').update(`${salt}:${ip.trim()}`).digest('hex');
}

/** Netlify sets this and the client cannot spoof it. X-Forwarded-For is ignored. */
export function clientIp(headers: { get(name: string): string | null | undefined }): string {
  return (headers.get('x-nf-client-connection-ip') ?? '').trim();
}

/** A remembered referral link wins when its code is still active. Otherwise the typed code is used. */
export function chooseReferralCode(cookieCode: string | undefined, typedCode: string | undefined, cookieActive: boolean): { code?: string; source: 'cookie' | 'form' } {
  const cookie = cookieCode?.trim();
  const typed = typedCode?.trim();
  if (cookie && cookieActive) return { code: cookie, source: 'cookie' };
  if (typed) return { code: typed, source: 'form' };
  return { source: 'form' };
}

export function referralCodeFromBytes(bytes: Buffer): string {
  let out = '';
  for (let i = 0; i < 8; i++) out += CROCKFORD[bytes[i]! % CROCKFORD.length];
  return out;
}

export function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^0-9A-Z]/g, '');
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return 'hidden';
  const head = local.slice(0, 1);
  return `${head}***@${domain}`;
}

export function maskPayoutDetail(rail: string, value: string): string {
  const trimmed = value.trim();
  if (rail === 'paypal') {
    const at = trimmed.indexOf('@');
    if (at > 0) return `${trimmed.slice(0, 1)}***${trimmed.slice(at)}`;
  }
  if (trimmed.length <= 8) return '••••';
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

function payoutKey(): Buffer | null {
  const raw = process.env.REFERRAL_PAYOUT_KEY?.trim() ?? '';
  if (!raw) return null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  try {
    const buf = Buffer.from(raw, 'base64');
    if (buf.length === 32) return buf;
  } catch {
    return null;
  }
  return null;
}

export function encryptPayoutDetail(plain: string): string {
  const key = payoutKey();
  if (!key) throw new ReferralError('payout_key_missing', 503);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

export function decryptPayoutDetail(packed: string): string {
  const key = payoutKey();
  if (!key) throw new ReferralError('payout_key_missing', 503);
  const [ivB, tagB, dataB] = packed.split('.');
  if (!ivB || !tagB || !dataB) throw new ReferralError('payout_detail_corrupt', 500);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(dataB, 'base64url')), decipher.final()]).toString('utf8');
}

export async function safeReferral(label: string, fn: () => Promise<unknown>): Promise<void> {
  if (!referralsEnabled()) return;
  try {
    await fn();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'error';
    console.error(`referral ${label} failed: ${message}`);
  }
}

async function insertCode(userId: string, now = new Date()): Promise<string> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = referralCodeFromBytes(randomBytes(8));
    try {
      await db
        .insert(referralCodes)
        .values({ userId, code, createdAt: now, disabledAt: null, vanity: 0 })
        .run();
      return code;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new Error('referral_code_collision');
}

export async function ensureReferralCode(userId: string): Promise<string | null> {
  if (!referralsEnabled()) return null;
  const existing = await db.select().from(referralCodes).where(eq(referralCodes.userId, userId)).get();
  if (existing) return existing.code;
  return insertCode(userId);
}

export async function backfillReferralCodes(opts: { dryRun?: boolean; batchSize?: number } = {}): Promise<{
  missing: number;
  created: number;
}> {
  const batchSize = opts.batchSize ?? 100;
  const missingRows = await db
    .select({ id: users.id })
    .from(users)
    .leftJoin(referralCodes, eq(referralCodes.userId, users.id))
    .where(sql`${referralCodes.userId} IS NULL`)
    .all();
  const missing = missingRows.length;
  if (opts.dryRun !== false && opts.dryRun !== true) {
    /* default apply when dryRun is omitted is false only for the admin button; the script defaults dry */
  }
  if (opts.dryRun) return { missing, created: 0 };
  let created = 0;
  for (let i = 0; i < missingRows.length; i += batchSize) {
    const slice = missingRows.slice(i, i + batchSize);
    for (const row of slice) {
      const already = await db.select().from(referralCodes).where(eq(referralCodes.userId, row.id)).get();
      if (already) continue;
      await insertCode(row.id);
      created += 1;
    }
  }
  return { missing, created };
}

async function codeRow(code: string) {
  const normalized = normalizeCode(code);
  if (normalized.length < 3 || normalized.length > 16) return null;
  return db.select().from(referralCodes).where(eq(referralCodes.code, normalized)).get();
}

export async function codeIsActive(code: string): Promise<boolean> {
  const row = await codeRow(code);
  return Boolean(row && !row.disabledAt);
}

export async function recordClick(code: string, now = new Date()): Promise<boolean> {
  const row = await codeRow(code);
  if (!row || row.disabledAt) return false;
  const day = now.toISOString().slice(0, 10);
  const updated = await client.execute({
    sql: `UPDATE referral_daily_stats SET clicks = clicks + 1 WHERE code = ? AND day = ?`,
    args: [row.code, day],
  });
  if (Number(updated.rowsAffected ?? 0) > 0) return true;
  try {
    await client.execute({
      sql: `INSERT INTO referral_daily_stats (code, day, clicks) VALUES (?, ?, 1)`,
      args: [row.code, day],
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    await client.execute({
      sql: `UPDATE referral_daily_stats SET clicks = clicks + 1 WHERE code = ? AND day = ?`,
      args: [row.code, day],
    });
  }
  return true;
}

export async function attributeNewAccount(input: {
  userId: string;
  email: string;
  code: string | null | undefined;
  source: 'cookie' | 'form' | 'admin';
  ip?: string;
  now?: Date;
}): Promise<{ attributed: boolean; reason?: string }> {
  if (!referralsEnabled()) return { attributed: false, reason: 'disabled' };
  const code = input.code?.trim();
  if (!code) return { attributed: false, reason: 'no_code' };
  const existing = await db
    .select()
    .from(referralAttributions)
    .where(eq(referralAttributions.referredUserId, input.userId))
    .get();
  if (existing) return { attributed: false, reason: 'locked' };

  const emailNorm = normalizeEmail(input.email);
  if (isDisposableEmail(input.email)) return { attributed: false, reason: 'disposable_email' };

  const owner = await codeRow(code);
  if (!owner || owner.disabledAt) return { attributed: false, reason: 'invalid_code' };
  if (owner.userId === input.userId) return { attributed: false, reason: 'self' };

  const referrer = await db.select().from(users).where(eq(users.id, owner.userId)).get();
  if (!referrer) return { attributed: false, reason: 'invalid_code' };
  if (normalizeEmail(referrer.email) === emailNorm) return { attributed: false, reason: 'self_email' };

  const now = input.now ?? new Date();
  const ipHash = input.ip ? hashIp(input.ip) : null;
  const reasons: string[] = [];
  if (ipHash) {
    const since = new Date(now.getTime() - DAY_MS);
    const sameIp = await db
      .select()
      .from(referralAttributions)
      .where(and(eq(referralAttributions.signupIpHash, ipHash), gte(referralAttributions.attributedAt, since)))
      .all();
    if (sameIp.length >= 3) reasons.push('ip_burst');
    const referrerLogin = await db.select().from(referralLoginIps).where(eq(referralLoginIps.userId, owner.userId)).get();
    if (referrerLogin && referrerLogin.ipHash === ipHash) reasons.push('shared_ip');
  }
  const since = new Date(now.getTime() - DAY_MS);
  const burst = await db
    .select()
    .from(referralAttributions)
    .where(and(eq(referralAttributions.referrerUserId, owner.userId), gte(referralAttributions.attributedAt, since)))
    .all();
  if (burst.length >= 20) reasons.push('referrer_burst');

  const status = reasons.length > 0 ? 'flagged' : 'active';
  await db
    .insert(referralAttributions)
    .values({
      referredUserId: input.userId,
      referrerUserId: owner.userId,
      code: owner.code,
      source: input.source,
      attributedAt: now,
      status,
      flagReason: reasons.length ? reasons.join(',') : null,
      signupIpHash: ipHash,
      signupEmailNorm: emailNorm,
    })
    .run();
  return { attributed: true, reason: status === 'flagged' ? reasons.join(',') : undefined };
}

export async function recordLoginIp(userId: string, ip: string | undefined): Promise<void> {
  if (!referralsEnabled() || !ip) return;
  const ipHash = hashIp(ip);
  const now = new Date();
  const existing = await db.select().from(referralLoginIps).where(eq(referralLoginIps.userId, userId)).get();
  if (existing) {
    await db
      .update(referralLoginIps)
      .set({ ipHash, updatedAt: now })
      .where(eq(referralLoginIps.userId, userId))
      .run();
    return;
  }
  await db.insert(referralLoginIps).values({ userId, ipHash, updatedAt: now }).run();
}

export async function rememberStripeCustomer(userId: string, customer: string | { id: string } | null | undefined) {
  if (!referralsEnabled() || !userId) return;
  const stripeCustomerId = typeof customer === 'string' ? customer : customer?.id;
  if (!stripeCustomerId) return;
  const existing = await db.select().from(billingCustomers).where(eq(billingCustomers.userId, userId)).get();
  if (existing) return;
  try {
    await db
      .insert(billingCustomers)
      .values({ userId, stripeCustomerId, createdAt: new Date() })
      .run();
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
}

export async function rememberCardFingerprint(userId: string, fingerprint: string | null | undefined) {
  if (!referralsEnabled() || !userId || !fingerprint) return;
  const existing = await db
    .select()
    .from(referralCardFingerprints)
    .where(and(eq(referralCardFingerprints.userId, userId), eq(referralCardFingerprints.fingerprint, fingerprint)))
    .get();
  if (existing) return;
  await db
    .insert(referralCardFingerprints)
    .values({ userId, fingerprint, createdAt: new Date() })
    .run();
}

async function fingerprintBelongsToReferrer(referrerUserId: string, fingerprint: string): Promise<boolean> {
  const row = await db
    .select()
    .from(referralCardFingerprints)
    .where(and(eq(referralCardFingerprints.userId, referrerUserId), eq(referralCardFingerprints.fingerprint, fingerprint)))
    .get();
  return Boolean(row);
}

async function sameMachine(referrerUserId: string, referredUserId: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    db.select().from(licenses).where(eq(licenses.userId, referrerUserId)).all(),
    db.select().from(licenses).where(eq(licenses.userId, referredUserId)).all(),
  ]);
  const left = new Set(a.map((row) => row.machineFingerprint).filter(Boolean));
  return b.some((row) => row.machineFingerprint && left.has(row.machineFingerprint));
}

export async function accrueCommission(input: {
  referredUserId: string;
  plan: string;
  sourceType: 'stripe_invoice' | 'stripe_payment' | 'crypto' | 'manual';
  sourceRef: string;
  baseCents: number;
  grossCents?: number;
  stripeInvoiceId?: string | null;
  stripeChargeId?: string | null;
  stripePaymentIntentId?: string | null;
  cardFingerprint?: string | null;
  now?: Date;
}): Promise<{ status: 'created' | 'duplicate' | 'skipped'; id?: string; commissionStatus?: string; reason?: string }> {
  if (!referralsEnabled()) return { status: 'skipped', reason: 'disabled' };
  if (!isPlanId(input.plan)) return { status: 'skipped', reason: 'not_plan' };
  const dup = await db
    .select()
    .from(referralCommissions)
    .where(and(eq(referralCommissions.sourceType, input.sourceType), eq(referralCommissions.sourceRef, input.sourceRef)))
    .get();
  if (dup) return { status: 'duplicate', id: dup.id, commissionStatus: dup.status };

  const attribution = await db
    .select()
    .from(referralAttributions)
    .where(eq(referralAttributions.referredUserId, input.referredUserId))
    .get();
  if (!attribution || attribution.status === 'void') return { status: 'skipped', reason: 'no_attribution' };
  if (attribution.referrerUserId === input.referredUserId) return { status: 'skipped', reason: 'self' };

  if (input.cardFingerprint) {
    await rememberCardFingerprint(input.referredUserId, input.cardFingerprint);
  }

  const now = input.now ?? new Date();
  const base = Math.max(0, Math.floor(input.baseCents));
  const amount = commissionCents(base);
  let status: string = attribution.status === 'flagged' ? 'held' : 'pending';
  let heldFrom: string | null = status === 'held' ? 'pending' : null;
  if (input.cardFingerprint && (await fingerprintBelongsToReferrer(attribution.referrerUserId, input.cardFingerprint))) {
    status = 'void';
    heldFrom = 'self_card';
  } else if (await sameMachine(attribution.referrerUserId, input.referredUserId)) {
    status = 'held';
    heldFrom = 'pending';
  }
  if (amount <= 0 && status !== 'void') return { status: 'skipped', reason: 'zero' };

  const rowId = id('rcom_');
  await db
    .insert(referralCommissions)
    .values({
      id: rowId,
      referrerUserId: attribution.referrerUserId,
      referredUserId: input.referredUserId,
      sourceType: input.sourceType,
      sourceRef: input.sourceRef,
      plan: input.plan,
      baseCents: base,
      grossCents: Math.max(base, Math.floor(input.grossCents ?? base)),
      rateBps: REFERRAL_RATE_BPS,
      amountCents: amount,
      currency: 'eur',
      status,
      accruedAt: now,
      availableAt: new Date(now.getTime() + HOLD_MS),
      stripeInvoiceId: input.stripeInvoiceId ?? null,
      stripeChargeId: input.stripeChargeId ?? null,
      stripePaymentIntentId: input.stripePaymentIntentId ?? null,
      cardFingerprint: input.cardFingerprint ?? null,
      heldFrom,
    })
    .run();
  return { status: 'created', id: rowId, commissionStatus: status };
}

export async function noteMissingCommission(sourceRef: string, referredUserId: string, reason: string): Promise<void> {
  try {
    await db.insert(referralAlerts).values({
      id: id('ral_'),
      kind: 'missing_commission',
      sourceRef,
      detail: `${referredUserId}:${reason}`.slice(0, 200),
      createdAt: new Date(),
    }).run();
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
}

async function findCommission(ids: {
  chargeId?: string | null;
  invoiceId?: string | null;
  paymentIntentId?: string | null;
  commissionId?: string | null;
}) {
  if (ids.commissionId) {
    const row = await db.select().from(referralCommissions).where(eq(referralCommissions.id, ids.commissionId)).get();
    if (row) return row;
  }
  if (ids.chargeId) {
    const row = await db.select().from(referralCommissions).where(eq(referralCommissions.stripeChargeId, ids.chargeId)).get();
    if (row) return row;
  }
  if (ids.invoiceId) {
    const row = await db.select().from(referralCommissions).where(eq(referralCommissions.stripeInvoiceId, ids.invoiceId)).get();
    if (row) return row;
  }
  if (ids.paymentIntentId) {
    return db
      .select()
      .from(referralCommissions)
      .where(eq(referralCommissions.stripePaymentIntentId, ids.paymentIntentId))
      .get();
  }
  return undefined;
}

async function reversalSum(commissionId: string): Promise<number> {
  const rows = await db
    .select()
    .from(referralLedger)
    .where(and(eq(referralLedger.commissionId, commissionId), eq(referralLedger.kind, 'reversal')))
    .all();
  return rows.reduce((sum, row) => sum + row.amountCents, 0);
}

async function hasAccrual(commissionId: string): Promise<boolean> {
  const row = await db
    .select()
    .from(referralLedger)
    .where(and(eq(referralLedger.commissionId, commissionId), eq(referralLedger.kind, 'accrual')))
    .get();
  return Boolean(row);
}

export async function applyReversal(input: {
  chargeId?: string | null;
  invoiceId?: string | null;
  paymentIntentId?: string | null;
  commissionId?: string | null;
  externalId: string;
  /** Cash refunded so far on this charge, in cents. Cumulative. */
  cumulativeRefundedCents?: number;
  /** One refund or credit note, gross cents, not a running total. */
  deltaGrossCents?: number;
  /** When set, reverse exactly this many commission cents (already capped by the caller). */
  reversalCents?: number;
  full?: boolean;
  note?: string;
  createdBy?: string;
}): Promise<{ applied: boolean; reason?: string }> {
  if (!referralsEnabled()) return { applied: false, reason: 'disabled' };
  const commission = await findCommission(input);
  if (!commission || commission.status === 'void') return { applied: false, reason: 'no_commission' };

  const already = -((await reversalSum(commission.id)));
  const remaining = commission.amountCents - already;
  if (remaining <= 0) return { applied: false, reason: 'already_reversed' };

  let target = remaining;
  if (!input.full) {
    if (input.reversalCents != null) {
      target = Math.min(remaining, Math.max(0, Math.floor(input.reversalCents)));
    } else if (input.deltaGrossCents != null) {
      const gross = Math.max(commission.grossCents, 1);
      const excl = Math.floor((input.deltaGrossCents * commission.baseCents) / gross);
      target = Math.min(remaining, commissionCents(excl, commission.rateBps));
    } else if (input.cumulativeRefundedCents != null) {
      const gross = Math.max(commission.grossCents, 1);
      const excl = Math.floor((input.cumulativeRefundedCents * commission.baseCents) / gross);
      const wanted = commissionCents(excl, commission.rateBps);
      target = Math.min(remaining, Math.max(0, wanted - already));
    }
  }
  if (target <= 0) return { applied: false, reason: 'zero' };

  try {
    await db
      .insert(referralLedger)
      .values({
        id: id('rled_'),
        referrerUserId: commission.referrerUserId,
        kind: 'reversal',
        amountCents: -target,
        commissionId: commission.id,
        payoutId: null,
        externalId: input.externalId,
        note: input.note ?? input.externalId,
        createdAt: new Date(),
        createdBy: input.createdBy ?? 'system',
      })
      .run();
  } catch (err) {
    if (isUniqueViolation(err)) return { applied: false, reason: 'duplicate' };
    throw err;
  }

  const nextRemaining = remaining - target;
  if (nextRemaining <= 0) {
    await db
      .update(referralCommissions)
      .set({ status: 'reversed' })
      .where(eq(referralCommissions.id, commission.id))
      .run();
  }
  return { applied: true };
}

export async function holdCommissionForDispute(input: {
  chargeId?: string | null;
  invoiceId?: string | null;
  paymentIntentId?: string | null;
}): Promise<void> {
  if (!referralsEnabled()) return;
  const commission = await findCommission(input);
  if (!commission) return;
  if (commission.status === 'held' || commission.status === 'reversed' || commission.status === 'void') return;
  await db
    .update(referralCommissions)
    .set({ status: 'held', heldFrom: commission.status })
    .where(eq(referralCommissions.id, commission.id))
    .run();
}

export async function resolveDispute(input: {
  chargeId?: string | null;
  invoiceId?: string | null;
  paymentIntentId?: string | null;
  disputeId: string;
  outcome: 'won' | 'lost';
}): Promise<void> {
  if (!referralsEnabled()) return;
  const commission = await findCommission(input);
  if (!commission) return;
  if (input.outcome === 'won') {
    if (commission.status !== 'held') return;
    const restore = commission.heldFrom && commission.heldFrom !== 'self_card' ? commission.heldFrom : 'pending';
    await db
      .update(referralCommissions)
      .set({ status: restore, heldFrom: null })
      .where(eq(referralCommissions.id, commission.id))
      .run();
    if (restore === 'available' && !(await hasAccrual(commission.id))) {
      await insertAccrual(commission, new Date());
    }
    return;
  }
  await applyReversal({
    commissionId: commission.id,
    externalId: `dispute:${input.disputeId}`,
    full: true,
    note: `dispute ${input.disputeId} lost`,
  });
}

async function insertAccrual(
  commission: { id: string; referrerUserId: string; amountCents: number },
  now: Date,
): Promise<void> {
  const reversed = -((await reversalSum(commission.id)));
  if (commission.amountCents - reversed <= 0) {
    await db.update(referralCommissions).set({ status: 'reversed' }).where(eq(referralCommissions.id, commission.id)).run();
    return;
  }
  await db
    .insert(referralLedger)
    .values({
      id: id('rled_'),
      referrerUserId: commission.referrerUserId,
      kind: 'accrual',
      amountCents: commission.amountCents,
      commissionId: commission.id,
      payoutId: null,
      externalId: `accrual:${commission.id}`,
      note: 'hold released',
      createdAt: now,
      createdBy: 'system',
    })
    .run();
  await db.update(referralCommissions).set({ status: 'available' }).where(eq(referralCommissions.id, commission.id)).run();
}

export async function releaseDueCommissions(now = new Date()): Promise<{ released: number }> {
  if (!referralsEnabled()) return { released: 0 };
  const pending = await db.select().from(referralCommissions).where(eq(referralCommissions.status, 'pending')).all();
  const due = pending.filter((row) => row.availableAt.getTime() <= now.getTime());
  let released = 0;
  for (const row of due) {
    if (await hasAccrual(row.id)) {
      await db.update(referralCommissions).set({ status: 'available' }).where(eq(referralCommissions.id, row.id)).run();
      continue;
    }
    await insertAccrual(row, now);
    released += 1;
  }
  return { released };
}

export async function balancesFor(referrerUserId: string): Promise<{
  pendingCents: number;
  heldCents: number;
  availableCents: number;
  lifetimeCents: number;
  paidCents: number;
}> {
  const commissions = await db
    .select()
    .from(referralCommissions)
    .where(eq(referralCommissions.referrerUserId, referrerUserId))
    .all();
  const ledger = await db.select().from(referralLedger).where(eq(referralLedger.referrerUserId, referrerUserId)).all();
  const reversalByCommission = new Map<string, number>();
  for (const row of ledger) {
    if (row.kind === 'reversal' && row.commissionId) {
      reversalByCommission.set(row.commissionId, (reversalByCommission.get(row.commissionId) ?? 0) + row.amountCents);
    }
  }
  let pendingCents = 0;
  let heldCents = 0;
  let lifetimeCents = 0;
  for (const row of commissions) {
    if (row.status === 'void') continue;
    const net = row.amountCents + (reversalByCommission.get(row.id) ?? 0);
    if (net <= 0) continue;
    lifetimeCents += net;
    if (row.status === 'pending') pendingCents += net;
    if (row.status === 'held') heldCents += net;
  }
  const accrualIds = new Set(ledger.filter((row) => row.kind === 'accrual' && row.commissionId).map((row) => row.commissionId as string));
  let availableCents = 0;
  let paidCents = 0;
  for (const row of ledger) {
    if (row.kind === 'payout') paidCents += -row.amountCents;
    if (row.kind === 'payout_failed') paidCents -= row.amountCents;
    if (row.kind === 'reversal' && row.commissionId && !accrualIds.has(row.commissionId)) continue;
    if (row.kind === 'accrual' || row.kind === 'reversal' || row.kind === 'payout' || row.kind === 'payout_failed' || row.kind === 'adjustment') {
      availableCents += row.amountCents;
    }
  }
  return { pendingCents, heldCents, availableCents, lifetimeCents, paidCents };
}

async function hasHeld(referrerUserId: string): Promise<boolean> {
  const row = await db
    .select()
    .from(referralCommissions)
    .where(and(eq(referralCommissions.referrerUserId, referrerUserId), eq(referralCommissions.status, 'held')))
    .get();
  return Boolean(row);
}

export async function savePayoutProfile(input: {
  userId: string;
  preferredMethod?: 'credit' | 'cash' | null;
  cashRail?: 'bank' | 'paypal' | 'crypto' | null;
  cashDetail?: string | null;
}): Promise<{ mask: string | null }> {
  if (!referralsEnabled()) throw new ReferralError('not_found', 404);
  let enc: string | null = null;
  let mask: string | null = null;
  if (input.cashDetail && input.cashDetail.trim()) {
    if (!input.cashRail) throw new ReferralError('cash_rail_required');
    enc = encryptPayoutDetail(input.cashDetail.trim());
    mask = maskPayoutDetail(input.cashRail, input.cashDetail.trim());
  }
  const now = new Date();
  const existing = await db.select().from(referralPayoutProfiles).where(eq(referralPayoutProfiles.userId, input.userId)).get();
  if (existing) {
    await db
      .update(referralPayoutProfiles)
      .set({
        preferredMethod: input.preferredMethod ?? existing.preferredMethod,
        cashRail: input.cashRail ?? existing.cashRail,
        ...(enc ? { cashDetailsEnc: enc, cashDetailsMask: mask } : {}),
        updatedAt: now,
      })
      .where(eq(referralPayoutProfiles.userId, input.userId))
      .run();
  } else {
    await db
      .insert(referralPayoutProfiles)
      .values({
        userId: input.userId,
        preferredMethod: input.preferredMethod ?? null,
        cashRail: input.cashRail ?? null,
        cashDetailsEnc: enc,
        cashDetailsMask: mask,
        stripeConnectAccountId: null,
        updatedAt: now,
      })
      .run();
  }
  return { mask };
}

async function activePlan(userId: string): Promise<{ plan: string; id: string; periodEnd: Date | null } | null> {
  const row = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.userId, userId))
    .orderBy(desc(subscriptions.updatedAt))
    .get();
  if (!row || row.status !== 'active') return null;
  return { plan: row.plan, id: row.id, periodEnd: row.currentPeriodEnd };
}

export type CreditApplier = (input: {
  userId: string;
  email: string;
  stripeCustomerId: string | null;
  amountCents: number;
  payoutId: string;
}) => Promise<{ externalRef: string; stripeCustomerId: string }>;

export async function requestPayout(input: {
  userId: string;
  email: string;
  method: 'credit' | 'cash';
  rail?: string;
  amountCents: number;
  idempotencyKey: string;
  applyCredit?: CreditApplier;
  applyTransfer?: (input: { userId: string; payoutId: string; amountCents: number; destination: string }) => Promise<{ externalRef: string }>;
  now?: Date;
}): Promise<{ id: string; status: string; duplicate: boolean }> {
  if (!referralsEnabled()) throw new ReferralError('not_found', 404);
  const amount = Math.floor(input.amountCents);
  if (!input.idempotencyKey || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 80) {
    throw new ReferralError('idempotency_key');
  }
  const existing = await db
    .select()
    .from(referralPayouts)
    .where(and(eq(referralPayouts.referrerUserId, input.userId), eq(referralPayouts.idempotencyKey, input.idempotencyKey)))
    .get();
  if (existing) return { id: existing.id, status: existing.status, duplicate: true };

  const min = input.method === 'cash' ? CASH_MIN_CENTS : CREDIT_MIN_CENTS;
  if (amount < min) throw new ReferralError(input.method === 'cash' ? 'below_cash_minimum' : 'below_credit_minimum');

  if (await hasHeld(input.userId)) throw new ReferralError('held_balance');
  const balances = await balancesFor(input.userId);
  if (balances.availableCents < 0 || balances.availableCents < amount) throw new ReferralError('insufficient_balance');

  const plan = await activePlan(input.userId);
  let rail = input.rail ?? (input.method === 'cash' ? '' : 'stripe_balance');
  const stripeRail = (input.method === 'credit' && rail === 'stripe_balance') || (input.method === 'cash' && rail === 'stripe_connect');
  const injected =
    (input.method === 'credit' && Boolean(input.applyCredit)) || (input.method === 'cash' && Boolean(input.applyTransfer));
  if (stripeRail && !injected && !stripeLiveWritesAllowed(process.env.STRIPE_SECRET_KEY ?? '')) {
    throw new ReferralError('stripe_live_blocked', 503);
  }
  if (input.method === 'credit' && plan?.plan === 'founder') throw new ReferralError('founder_cash_only');
  if (input.method === 'credit' && rail === 'days') {
    if (!plan || !isPlanId(plan.plan) || PLANS[plan.plan].billing !== 'month') throw new ReferralError('no_plan_to_extend');
  }
  if (input.method === 'cash') {
    const open = await db
      .select()
      .from(referralPayouts)
      .where(eq(referralPayouts.referrerUserId, input.userId))
      .all();
    if (open.some((row) => row.method === 'cash' && (row.status === 'requested' || row.status === 'processing' || row.status === 'held'))) {
      throw new ReferralError('cash_already_open');
    }
    const profile = await db.select().from(referralPayoutProfiles).where(eq(referralPayoutProfiles.userId, input.userId)).get();
    if (rail === 'stripe_connect') {
      if (!profile?.stripeConnectAccountId || profile.payoutsEnabled !== 1) throw new ReferralError('connect_not_ready');
    } else if (rail !== 'bank' && rail !== 'paypal' && rail !== 'crypto') {
      throw new ReferralError('cash_rail_required');
    } else if (!profile?.cashDetailsEnc || profile.cashRail !== rail) {
      throw new ReferralError('payout_details_missing');
    }
  }

  const now = input.now ?? new Date();
  const payoutId = id('rpayout_');
  const priorPaid = await db
    .select()
    .from(referralPayouts)
    .where(and(eq(referralPayouts.referrerUserId, input.userId), eq(referralPayouts.method, 'cash'), eq(referralPayouts.status, 'paid')))
    .get();
  const firstCash = input.method === 'cash' && !priorPaid ? 1 : 0;
  const initialStatus = input.method === 'cash' ? 'requested' : 'processing';

  await db.transaction(async (tx) => {
    const again = await tx
      .select()
      .from(referralPayouts)
      .where(and(eq(referralPayouts.referrerUserId, input.userId), eq(referralPayouts.idempotencyKey, input.idempotencyKey)))
      .get();
    if (again) return;
    const ledger = await tx.select().from(referralLedger).where(eq(referralLedger.referrerUserId, input.userId)).all();
    const accrualIds = new Set(ledger.filter((row) => row.kind === 'accrual' && row.commissionId).map((row) => row.commissionId));
    let available = 0;
    for (const row of ledger) {
      if (row.kind === 'reversal' && row.commissionId && !accrualIds.has(row.commissionId)) continue;
      if (row.kind === 'accrual' || row.kind === 'reversal' || row.kind === 'payout' || row.kind === 'payout_failed' || row.kind === 'adjustment') {
        available += row.amountCents;
      }
    }
    if (available < amount) throw new ReferralError('insufficient_balance');
    await tx
      .insert(referralPayouts)
      .values({
        id: payoutId,
        referrerUserId: input.userId,
        method: input.method,
        rail,
        amountCents: amount,
        currency: 'eur',
        status: initialStatus,
        externalRef: null,
        idempotencyKey: input.idempotencyKey,
        requestedAt: now,
        processedAt: null,
        processedBy: null,
        failureReason: null,
        firstCash,
      })
      .run();
    await tx
      .insert(referralLedger)
      .values({
        id: id('rled_'),
        referrerUserId: input.userId,
        kind: 'payout',
        amountCents: -amount,
        commissionId: null,
        payoutId,
        externalId: `payout:${payoutId}`,
        note: input.method,
        createdAt: now,
        createdBy: 'system',
      })
      .run();
  });

  const stored = await db.select().from(referralPayouts).where(eq(referralPayouts.id, payoutId)).get();
  if (!stored) {
    const raced = await db
      .select()
      .from(referralPayouts)
      .where(and(eq(referralPayouts.referrerUserId, input.userId), eq(referralPayouts.idempotencyKey, input.idempotencyKey)))
      .get();
    if (raced) return { id: raced.id, status: raced.status, duplicate: true };
    throw new ReferralError('payout_failed', 500);
  }

  if (input.method === 'cash' && rail === 'stripe_connect') {
    const profile = await db.select().from(referralPayoutProfiles).where(eq(referralPayoutProfiles.userId, input.userId)).get();
    const reasons = await cashRiskForUser(input.userId, 0, now);
    if (reasons.length) {
      await markCashHeld(payoutId, reasons, 'system');
      return { id: payoutId, status: 'held', duplicate: false };
    }
    if (!input.applyTransfer || !profile?.stripeConnectAccountId) {
      await db
        .update(referralPayouts)
        .set({ status: 'failed', failureReason: 'stripe_not_configured', processedAt: new Date() })
        .where(eq(referralPayouts.id, payoutId))
        .run();
      await db.insert(referralLedger).values({
        id: id('rled_'),
        referrerUserId: input.userId,
        kind: 'payout_failed',
        amountCents: amount,
        commissionId: null,
        payoutId,
        externalId: `payout_failed:${payoutId}`,
        note: 'stripe_not_configured',
        createdAt: new Date(),
        createdBy: 'system',
      }).run();
      throw new ReferralError('stripe_not_configured', 503);
    }
    try {
      const applied = await input.applyTransfer({
        userId: input.userId,
        payoutId,
        amountCents: amount,
        destination: profile.stripeConnectAccountId,
      });
      await db
        .update(referralPayouts)
        .set({ status: 'processing', externalRef: applied.externalRef, processedBy: 'system', failureReason: null })
        .where(eq(referralPayouts.id, payoutId))
        .run();
      return { id: payoutId, status: 'processing', duplicate: false };
    } catch (err) {
      const message = err instanceof ReferralError ? err.code : 'transfer_failed';
      await db
        .update(referralPayouts)
        .set({ status: 'failed', failureReason: message, processedAt: new Date() })
        .where(eq(referralPayouts.id, payoutId))
        .run();
      await db.insert(referralLedger).values({
        id: id('rled_'),
        referrerUserId: input.userId,
        kind: 'payout_failed',
        amountCents: amount,
        commissionId: null,
        payoutId,
        externalId: `payout_failed:${payoutId}`,
        note: message,
        createdAt: new Date(),
        createdBy: 'system',
      }).run();
      if (err instanceof ReferralError) throw err;
      throw new ReferralError(message, 502);
    }
  }

  if (input.method === 'credit' && rail === 'days' && plan && isPlanId(plan.plan)) {
    const daily = PLANS[plan.plan].amountCents / 30;
    const days = Math.max(1, Math.floor(amount / daily));
    const base = plan.periodEnd && plan.periodEnd.getTime() > now.getTime() ? plan.periodEnd : now;
    const nextEnd = new Date(base.getTime() + days * DAY_MS);
    await db
      .update(subscriptions)
      .set({ currentPeriodEnd: nextEnd, updatedAt: now })
      .where(eq(subscriptions.id, plan.id))
      .run();
    await recordSubscriptionEvent({
      userId: input.userId,
      subscriptionId: plan.id,
      plan: plan.plan,
      status: 'active',
      provider: 'manual',
      source: 'extend',
      createdAt: now,
    });
    await db
      .update(referralPayouts)
      .set({ status: 'paid', processedAt: now, processedBy: 'system', externalRef: `days:${days}` })
      .where(eq(referralPayouts.id, payoutId))
      .run();
    return { id: payoutId, status: 'paid', duplicate: false };
  }

  if (input.method === 'credit' && rail === 'stripe_balance') {
    if (!input.applyCredit) {
      await db
        .update(referralPayouts)
        .set({ status: 'failed', failureReason: 'stripe_not_configured', processedAt: new Date() })
        .where(eq(referralPayouts.id, payoutId))
        .run();
      await db
        .insert(referralLedger)
        .values({
          id: id('rled_'),
          referrerUserId: input.userId,
          kind: 'payout_failed',
          amountCents: amount,
          commissionId: null,
          payoutId,
          externalId: `payout_failed:${payoutId}`,
          note: 'stripe_not_configured',
          createdAt: new Date(),
          createdBy: 'system',
        })
        .run();
      throw new ReferralError('stripe_not_configured', 503);
    }
    const billing = await db.select().from(billingCustomers).where(eq(billingCustomers.userId, input.userId)).get();
    try {
      const applied = await input.applyCredit({
        userId: input.userId,
        email: input.email,
        stripeCustomerId: billing?.stripeCustomerId ?? null,
        amountCents: amount,
        payoutId,
      });
      if (applied.stripeCustomerId && !billing) {
        await rememberStripeCustomer(input.userId, applied.stripeCustomerId);
      }
      await db
        .update(referralPayouts)
        .set({ status: 'paid', processedAt: new Date(), processedBy: 'system', externalRef: applied.externalRef })
        .where(eq(referralPayouts.id, payoutId))
        .run();
      return { id: payoutId, status: 'paid', duplicate: false };
    } catch (err) {
      const message = err instanceof ReferralError ? err.code : 'stripe_credit_failed';
      await db
        .update(referralPayouts)
        .set({ status: 'failed', failureReason: message, processedAt: new Date() })
        .where(eq(referralPayouts.id, payoutId))
        .run();
      await db
        .insert(referralLedger)
        .values({
          id: id('rled_'),
          referrerUserId: input.userId,
          kind: 'payout_failed',
          amountCents: amount,
          commissionId: null,
          payoutId,
          externalId: `payout_failed:${payoutId}`,
          note: message,
          createdAt: new Date(),
          createdBy: 'system',
        })
        .run();
      if (err instanceof ReferralError) throw err;
      throw new ReferralError(message, 502);
    }
  }

  return { id: payoutId, status: stored.status, duplicate: false };
}

export async function approvePayout(payoutId: string, actorEmail: string) {
  const row = await db.select().from(referralPayouts).where(eq(referralPayouts.id, payoutId)).get();
  if (!row) throw new ReferralError('not_found', 404);
  if (row.status === 'processing' || row.status === 'paid') return row;
  if (row.status !== 'requested') throw new ReferralError('not_payable', 409);
  await db
    .update(referralPayouts)
    .set({ status: 'processing', processedBy: actorEmail })
    .where(eq(referralPayouts.id, payoutId))
    .run();
  await recordAudit({
    actorEmail,
    action: 'referral.payout_approved',
    entityType: 'referral_payout',
    entityId: payoutId,
    userId: row.referrerUserId,
    oldValue: { status: row.status },
    newValue: { status: 'processing', amountCents: row.amountCents, firstCash: row.firstCash === 1 },
  });
  return { ...row, status: 'processing' };
}

export async function markPayoutPaid(payoutId: string, actorEmail: string, externalRef: string) {
  const row = await db.select().from(referralPayouts).where(eq(referralPayouts.id, payoutId)).get();
  if (!row) throw new ReferralError('not_found', 404);
  if (row.status === 'paid') return row;
  if (row.status !== 'requested' && row.status !== 'processing') throw new ReferralError('not_payable', 409);
  const now = new Date();
  await db
    .update(referralPayouts)
    .set({ status: 'paid', processedAt: now, processedBy: actorEmail, externalRef: externalRef.slice(0, 120) })
    .where(eq(referralPayouts.id, payoutId))
    .run();
  await recordAudit({
    actorEmail,
    action: 'referral.payout_paid',
    entityType: 'referral_payout',
    entityId: payoutId,
    userId: row.referrerUserId,
    oldValue: { status: row.status },
    newValue: { status: 'paid', amountCents: row.amountCents, rail: row.rail, externalRef: externalRef.slice(0, 120) },
  });
  return { ...row, status: 'paid' };
}

export async function failPayout(payoutId: string, actorEmail: string, reason: string) {
  const row = await db.select().from(referralPayouts).where(eq(referralPayouts.id, payoutId)).get();
  if (!row) throw new ReferralError('not_found', 404);
  if (row.status === 'failed' || row.status === 'cancelled') return row;
  if (row.status === 'paid') throw new ReferralError('already_paid', 409);
  await db
    .update(referralPayouts)
    .set({ status: 'failed', failureReason: reason.slice(0, 200), processedAt: new Date(), processedBy: actorEmail })
    .where(eq(referralPayouts.id, payoutId))
    .run();
  try {
    await db
      .insert(referralLedger)
      .values({
        id: id('rled_'),
        referrerUserId: row.referrerUserId,
        kind: 'payout_failed',
        amountCents: row.amountCents,
        commissionId: null,
        payoutId,
        externalId: `payout_failed:${payoutId}`,
        note: reason.slice(0, 200),
        createdAt: new Date(),
        createdBy: actorEmail,
      })
      .run();
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
  await recordAudit({
    actorEmail,
    action: 'referral.payout_failed',
    entityType: 'referral_payout',
    entityId: payoutId,
    userId: row.referrerUserId,
    newValue: { status: 'failed', amountCents: row.amountCents },
  });
  return row;
}

export async function adjustBalance(input: { userId: string; amountCents: number; note: string; actorEmail: string }) {
  const note = input.note.trim();
  if (note.length < 3) throw new ReferralError('note_required');
  await db
    .insert(referralLedger)
    .values({
      id: id('rled_'),
      referrerUserId: input.userId,
      kind: 'adjustment',
      amountCents: Math.trunc(input.amountCents),
      commissionId: null,
      payoutId: null,
      externalId: null,
      note,
      createdAt: new Date(),
      createdBy: input.actorEmail,
    })
    .run();
  await recordAudit({
    actorEmail: input.actorEmail,
    action: 'referral.adjust',
    entityType: 'user',
    entityId: input.userId,
    userId: input.userId,
    newValue: { amountCents: Math.trunc(input.amountCents), note },
  });
}

export async function voidAttribution(referredUserId: string, actorEmail: string, note: string) {
  const row = await db.select().from(referralAttributions).where(eq(referralAttributions.referredUserId, referredUserId)).get();
  if (!row) throw new ReferralError('not_found', 404);
  await db
    .update(referralAttributions)
    .set({ status: 'void', flagReason: note.slice(0, 200) })
    .where(eq(referralAttributions.referredUserId, referredUserId))
    .run();
  await recordAudit({
    actorEmail,
    action: 'referral.void_attribution',
    entityType: 'referral_attribution',
    entityId: referredUserId,
    userId: referredUserId,
    oldValue: { status: row.status },
    newValue: { status: 'void', note: note.slice(0, 200) },
  });
}

export async function adminAttribute(input: { referredUserId: string; code: string; actorEmail: string; note: string }) {
  const existing = await db
    .select()
    .from(referralAttributions)
    .where(eq(referralAttributions.referredUserId, input.referredUserId))
    .get();
  if (existing && existing.status !== 'void') throw new ReferralError('already_attributed', 409);
  if (existing) {
    await db.delete(referralAttributions).where(eq(referralAttributions.referredUserId, input.referredUserId)).run();
  }
  const user = await db.select().from(users).where(eq(users.id, input.referredUserId)).get();
  if (!user) throw new ReferralError('not_found', 404);
  const result = await attributeNewAccount({
    userId: user.id,
    email: user.email,
    code: input.code,
    source: 'admin',
  });
  if (!result.attributed) throw new ReferralError(result.reason ?? 'invalid_code');
  await recordAudit({
    actorEmail: input.actorEmail,
    action: 'referral.attribute',
    entityType: 'referral_attribution',
    entityId: input.referredUserId,
    userId: input.referredUserId,
    newValue: { code: normalizeCode(input.code), note: input.note.slice(0, 200) },
  });
}

export async function disableCode(userId: string, actorEmail: string) {
  await db.update(referralCodes).set({ disabledAt: new Date() }).where(eq(referralCodes.userId, userId)).run();
  await recordAudit({
    actorEmail,
    action: 'referral.disable_code',
    entityType: 'referral_code',
    entityId: userId,
    userId,
    newValue: { disabled: true },
  });
}

export async function dashboardFor(userId: string) {
  const code = await ensureReferralCode(userId);
  const codeRow = code ? await db.select().from(referralCodes).where(eq(referralCodes.userId, userId)).get() : null;
  const balances = await balancesFor(userId);
  const since = new Date(Date.now() - 30 * DAY_MS).toISOString().slice(0, 10);
  let clicks = 0;
  if (code) {
    const result = await client.execute({
      sql: `SELECT COALESCE(SUM(clicks), 0) AS clicks FROM referral_daily_stats WHERE code = ? AND day >= ?`,
      args: [code, since],
    });
    clicks = Number(result.rows[0]?.clicks ?? 0);
  }
  const referred = await db
    .select()
    .from(referralAttributions)
    .where(eq(referralAttributions.referrerUserId, userId))
    .orderBy(desc(referralAttributions.attributedAt))
    .all();
  const paying = new Set<string>();
  const commissions = await db
    .select()
    .from(referralCommissions)
    .where(eq(referralCommissions.referrerUserId, userId))
    .orderBy(desc(referralCommissions.accruedAt))
    .all();
  for (const row of commissions) {
    if (row.status !== 'void' && row.status !== 'reversed') paying.add(row.referredUserId);
  }
  const activeSubs = await Promise.all(
    referred.map(async (row) => {
      const sub = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.userId, row.referredUserId))
        .orderBy(desc(subscriptions.updatedAt))
        .get();
      return sub?.status === 'active' ? 1 : 0;
    }),
  );
  const next = commissions
    .filter((row) => row.status === 'pending')
    .map((row) => row.availableAt.getTime())
    .sort((a, b) => a - b)[0];
  const profile = await db.select().from(referralPayoutProfiles).where(eq(referralPayoutProfiles.userId, userId)).get();
  return {
    code,
    disabled: Boolean(codeRow?.disabledAt),
    linkPath: code ? `/r/${code}` : null,
    clicks30d: clicks,
    signups: referred.length,
    paying: paying.size,
    activeSubscriptions: activeSubs.reduce<number>((sum, n) => sum + n, 0),
    pendingCents: balances.pendingCents,
    heldCents: balances.heldCents,
    availableCents: balances.availableCents,
    paidCents: balances.paidCents,
    lifetimeCents: balances.lifetimeCents,
    nextReleaseAt: next ? new Date(next).toISOString() : null,
    profile: profile
      ? {
          preferredMethod: profile.preferredMethod,
          cashRail: profile.cashRail,
          cashMask: profile.cashDetailsMask,
        }
      : null,
    connect: {
      payoutsEnabled: profile?.payoutsEnabled === 1,
    },
    minimums: { creditCents: CREDIT_MIN_CENTS, cashCents: CASH_MIN_CENTS },
  };
}

export async function referredList(userId: string) {
  const rows = await db
    .select()
    .from(referralAttributions)
    .where(eq(referralAttributions.referrerUserId, userId))
    .orderBy(desc(referralAttributions.attributedAt))
    .all();
  const commissions = await db.select().from(referralCommissions).where(eq(referralCommissions.referrerUserId, userId)).all();
  return Promise.all(
    rows.map(async (row) => {
      const user = await db.select().from(users).where(eq(users.id, row.referredUserId)).get();
      const sub = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.userId, row.referredUserId))
        .orderBy(desc(subscriptions.updatedAt))
        .get();
      const earned = commissions
        .filter((item) => item.referredUserId === row.referredUserId && item.status !== 'void')
        .reduce((sum, item) => sum + item.amountCents, 0);
      const refunded = commissions.some((item) => item.referredUserId === row.referredUserId && item.status === 'reversed');
      let state = 'signed_up';
      if (refunded) state = 'refunded';
      else if (sub?.status === 'active') state = 'active';
      else if (sub) state = 'lapsed';
      return {
        emailMask: user ? maskEmail(user.email) : 'hidden',
        signedUpAt: row.attributedAt.toISOString(),
        plan: sub && isPlanId(sub.plan) ? sub.plan : null,
        status: state,
        earnedCents: earned,
      };
    }),
  );
}

export async function commissionPage(userId: string, cursor?: string) {
  const rows = await db
    .select()
    .from(referralCommissions)
    .where(eq(referralCommissions.referrerUserId, userId))
    .orderBy(desc(referralCommissions.accruedAt))
    .all();
  const start = cursor ? rows.findIndex((row) => row.id === cursor) + 1 : 0;
  const slice = rows.slice(Math.max(0, start), Math.max(0, start) + 20);
  const next = slice.length === 20 ? slice[slice.length - 1]?.id : null;
  return {
    commissions: slice.map((row) => ({
      id: row.id,
      plan: row.plan,
      baseCents: row.baseCents,
      amountCents: row.amountCents,
      rateBps: row.rateBps,
      status: row.status,
      accruedAt: row.accruedAt.toISOString(),
      availableAt: row.availableAt.toISOString(),
    })),
    nextCursor: next,
  };
}

export async function payoutHistory(userId: string) {
  const rows = await db
    .select()
    .from(referralPayouts)
    .where(eq(referralPayouts.referrerUserId, userId))
    .orderBy(desc(referralPayouts.requestedAt))
    .all();
  return rows.map((row) => ({
    id: row.id,
    method: row.method,
    rail: row.rail,
    amountCents: row.amountCents,
    status: row.status,
    requestedAt: row.requestedAt.toISOString(),
    processedAt: row.processedAt?.toISOString() ?? null,
    firstCash: row.firstCash === 1,
    failureReason: row.failureReason,
  }));
}

export function newIdempotencyKey(): string {
  return randomBytes(18).toString('hex');
}
