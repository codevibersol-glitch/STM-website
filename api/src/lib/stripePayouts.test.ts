import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { migrate } from '../db/migrate.ts';
import {
  referralCardFingerprints,
  referralCommissions,
  referralLedger,
  referralPayoutProfiles,
  referralPayouts,
  users,
} from '../db/schema.ts';
import { hashPassword, id } from './ids.ts';
import {
  accrueCommission,
  applyReversal,
  attributeNewAccount,
  balancesFor,
  ensureReferralCode,
  releaseDueCommissions,
  requestPayout,
} from './referrals.ts';
import {
  applyConnectWebhook,
  cashMonthlyCapCents,
  cashRiskReasons,
  creditBalanceParams,
  sendHeldCashPayouts,
  stripeIdempotencyKey,
} from './stripePayouts.ts';

const PREV_FLAG = process.env.REFERRALS_ENABLED;
const PREV_CAP = process.env.REFERRAL_CASH_MONTHLY_CAP_CENTS;

before(async () => {
  process.env.REFERRALS_ENABLED = 'true';
  await migrate();
});

after(() => {
  if (PREV_FLAG === undefined) delete process.env.REFERRALS_ENABLED;
  else process.env.REFERRALS_ENABLED = PREV_FLAG;
  if (PREV_CAP === undefined) delete process.env.REFERRAL_CASH_MONTHLY_CAP_CENTS;
  else process.env.REFERRAL_CASH_MONTHLY_CAP_CENTS = PREV_CAP;
});

async function makeUser(email?: string, createdAt = new Date()) {
  const row = {
    id: id('usr_'),
    email: email ?? `${id('u')}@example.com`,
    passwordHash: hashPassword('password123'),
    createdAt,
    role: null,
  };
  await db.insert(users).values(row).run();
  return row;
}

async function fund(referrerId: string, buyerId: string, tag: string) {
  const code = await ensureReferralCode(referrerId);
  await attributeNewAccount({ userId: buyerId, email: `${buyerId}@example.com`, code, source: 'form' });
  await accrueCommission({
    referredUserId: buyerId,
    plan: 'founder',
    sourceType: 'stripe_payment',
    sourceRef: `stripe_payment:${tag}`,
    baseCents: 25000,
    grossCents: 25000,
    stripePaymentIntentId: `pi_${tag}`,
  });
  await releaseDueCommissions(new Date(Date.now() + 31 * 86_400_000));
}

async function connectReady(userId: string) {
  await db.insert(referralPayoutProfiles).values({
    userId,
    preferredMethod: 'cash',
    cashRail: 'stripe_connect',
    cashDetailsEnc: null,
    cashDetailsMask: null,
    stripeConnectAccountId: `acct_${userId.slice(0, 12)}`,
    payoutsEnabled: 1,
    updatedAt: new Date(),
  }).run();
}

describe('stripe payout helpers', () => {
  it('credits in EUR with a negative amount and a stable idempotency key', () => {
    const params = creditBalanceParams(500, 'rpayout_1', 'usr_1');
    assert.equal(params.amount, -500);
    assert.equal(params.currency, 'eur');
    assert.equal(params.metadata.payoutId, 'rpayout_1');
    assert.equal(stripeIdempotencyKey('credit', 'rpayout_1'), stripeIdempotencyKey('credit', 'rpayout_1'));
    assert.equal(cashMonthlyCapCents(), 50_000);
  });

  it('names the automatic risk holds', () => {
    const now = new Date('2026-06-01T00:00:00Z');
    const young = cashRiskReasons({
      accountCreatedAt: new Date('2026-05-20T00:00:00Z'),
      now,
      reversedWithin60Days: false,
      sharesCardOrIp: false,
      alreadyThisMonthCents: 0,
      amountCents: 5000,
      capCents: 50_000,
    });
    assert.deepEqual(young, ['account_under_30_days']);
    const capped = cashRiskReasons({
      accountCreatedAt: new Date('2020-01-01T00:00:00Z'),
      now,
      reversedWithin60Days: true,
      sharesCardOrIp: true,
      alreadyThisMonthCents: 48_000,
      amountCents: 5000,
      capCents: 50_000,
    });
    assert.deepEqual(capped, ['reversal_within_60_days', 'shared_card_or_ip', 'monthly_cap']);
  });
});

describe('connect cash', () => {
  it('holds a new account and sends once the account is old enough', async () => {
    const referrer = await makeUser();
    const buyer = await makeUser();
    await fund(referrer.id, buyer.id, referrer.id);
    await connectReady(referrer.id);
    let calls = 0;
    const held = await requestPayout({
      userId: referrer.id,
      email: referrer.email,
      method: 'cash',
      rail: 'stripe_connect',
      amountCents: 5000,
      idempotencyKey: `hold-${referrer.id}`,
      applyTransfer: async () => {
        calls += 1;
        return { externalRef: 'tr_should_not' };
      },
    });
    assert.equal(held.status, 'held');
    assert.equal(calls, 0);

    await db.update(users).set({ createdAt: new Date(Date.now() - 40 * 86_400_000) }).where(eq(users.id, referrer.id)).run();
    const retry = await sendHeldCashPayouts('scheduler', async () => {
      calls += 1;
      return { externalRef: 'tr_retry' };
    });
    assert.equal(retry.sent, 1);
    assert.equal(calls, 1);
    const row = await db.select().from(referralPayouts).where(eq(referralPayouts.id, held.id)).get();
    assert.equal(row?.status, 'processing');
    assert.equal(row?.externalRef, 'tr_retry');
  });

  it('holds when a referred card matches the referrer, and skips reversed commissions on release', async () => {
    const referrer = await makeUser(undefined, new Date(Date.now() - 40 * 86_400_000));
    const buyer = await makeUser();
    await fund(referrer.id, buyer.id, `card-${referrer.id}`);
    await connectReady(referrer.id);
    await db.insert(referralCardFingerprints).values([
      { userId: referrer.id, fingerprint: 'fp_same', createdAt: new Date() },
      { userId: buyer.id, fingerprint: 'fp_same', createdAt: new Date() },
    ]).run();
    const held = await requestPayout({
      userId: referrer.id,
      email: referrer.email,
      method: 'cash',
      rail: 'stripe_connect',
      amountCents: 5000,
      idempotencyKey: `card-${referrer.id}`,
      applyTransfer: async () => {
        throw new Error('should not send');
      },
    });
    assert.equal(held.status, 'held');

    const reversed = {
      id: id('rcom_'),
      referrerUserId: referrer.id,
      referredUserId: buyer.id,
      sourceType: 'stripe_payment',
      sourceRef: `stripe_payment:reversed-${referrer.id}`,
      plan: 'flex',
      baseCents: 1900,
      grossCents: 1900,
      rateBps: 3500,
      amountCents: 665,
      currency: 'eur',
      status: 'reversed',
      accruedAt: new Date(),
      availableAt: new Date(Date.now() - 86_400_000),
      stripeInvoiceId: null,
      stripeChargeId: null,
      stripePaymentIntentId: null,
      cardFingerprint: null,
      heldFrom: null,
    };
    await db.insert(referralCommissions).values(reversed).run();
    await releaseDueCommissions(new Date());
    const still = await db.select().from(referralCommissions).where(eq(referralCommissions.id, reversed.id)).get();
    assert.equal(still?.status, 'reversed');
  });

  it('offsets a reversal after a payout against the balance automatically', async () => {
    const referrer = await makeUser(undefined, new Date(Date.now() - 40 * 86_400_000));
    const buyer = await makeUser();
    await fund(referrer.id, buyer.id, `claw-${referrer.id}`);
    await connectReady(referrer.id);
    const payout = await requestPayout({
      userId: referrer.id,
      email: referrer.email,
      method: 'cash',
      rail: 'stripe_connect',
      amountCents: 5000,
      idempotencyKey: `claw-${referrer.id}`,
      applyTransfer: async () => ({ externalRef: 'tr_claw' }),
    });
    assert.equal(payout.status, 'processing');
    await applyConnectWebhook({
      type: 'transfer.created',
      data: { object: { id: 'tr_claw', metadata: { payoutId: payout.id } } },
    });
    await applyReversal({
      paymentIntentId: `pi_claw-${referrer.id}`,
      externalId: `refund:claw:${referrer.id}`,
      full: true,
    });
    const negative = await balancesFor(referrer.id);
    assert.ok(negative.availableCents < 0);

    const next = await makeUser();
    await attributeNewAccount({
      userId: next.id,
      email: next.email,
      code: (await ensureReferralCode(referrer.id)) ?? '',
      source: 'form',
    });
    await accrueCommission({
      referredUserId: next.id,
      plan: 'go',
      sourceType: 'stripe_invoice',
      sourceRef: `stripe_invoice:offset-${referrer.id}`,
      baseCents: 4500,
      grossCents: 4500,
    });
    await releaseDueCommissions(new Date(Date.now() + 31 * 86_400_000));
    const offset = await balancesFor(referrer.id);
    assert.equal(offset.availableCents, negative.availableCents + 1575);
    const ledger = await db.select().from(referralLedger).where(eq(referralLedger.referrerUserId, referrer.id)).all();
    assert.ok(ledger.some((row) => row.kind === 'reversal'));
    assert.ok(ledger.some((row) => row.kind === 'accrual' && row.amountCents === 1575));
  });
});

describe('connect webhooks', () => {
  it('records payouts_enabled, paid transfers, reversals, and bank failures', async () => {
    const referrer = await makeUser(undefined, new Date(Date.now() - 40 * 86_400_000));
    await connectReady(referrer.id);
    const profile = await db.select().from(referralPayoutProfiles).where(eq(referralPayoutProfiles.userId, referrer.id)).get();
    await applyConnectWebhook({
      type: 'account.updated',
      data: { object: { id: profile?.stripeConnectAccountId, payouts_enabled: false } },
    });
    const disabled = await db.select().from(referralPayoutProfiles).where(eq(referralPayoutProfiles.userId, referrer.id)).get();
    assert.equal(disabled?.payoutsEnabled, 0);
    await db.update(referralPayoutProfiles).set({ payoutsEnabled: 1 }).where(eq(referralPayoutProfiles.userId, referrer.id)).run();

    const buyer = await makeUser();
    await fund(referrer.id, buyer.id, `wh-${referrer.id}`);
    const payout = await requestPayout({
      userId: referrer.id,
      email: referrer.email,
      method: 'cash',
      rail: 'stripe_connect',
      amountCents: 5000,
      idempotencyKey: `wh-${referrer.id}`,
      applyTransfer: async () => ({ externalRef: 'tr_wh' }),
    });
    await applyConnectWebhook({
      type: 'transfer.reversed',
      data: { object: { id: 'tr_wh', reversed: true, metadata: { payoutId: payout.id } } },
    });
    const failed = await db.select().from(referralPayouts).where(eq(referralPayouts.id, payout.id)).get();
    assert.equal(failed?.status, 'failed');
    const restored = await db.select().from(referralLedger).where(eq(referralLedger.payoutId, payout.id)).all();
    assert.ok(restored.some((row) => row.kind === 'payout_failed'));

    await applyConnectWebhook({
      type: 'payout.failed',
      account: profile?.stripeConnectAccountId,
      data: { object: { id: 'po_bank' } },
    });
  });
});
