import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { migrate } from '../db/migrate.ts';
import { client, db } from '../db/index.ts';
import { referralAlerts, referralCommissions, referralLedger, referralPayouts, users } from '../db/schema.ts';
import { app } from '../app.ts';
import { hashPassword, id } from './ids.ts';
import {
  CASH_MIN_CENTS,
  CREDIT_MIN_CENTS,
  REFERRAL_RATE_BPS,
  accrueCommission,
  applyReversal,
  attributeNewAccount,
  balancesFor,
  cashBaseExcludingTax,
  checkoutPaymentBaseCents,
  chooseReferralCode,
  clientIp,
  commissionCents,
  ensureReferralCode,
  holdCommissionForDispute,
  noteMissingCommission,
  recordClick,
  isDisposableEmail,
  normalizeEmail,
  referralsEnabled,
  releaseDueCommissions,
  rememberCardFingerprint,
  requestPayout,
  resolveDispute,
  savePayoutProfile,
} from './referrals.ts';

const PREV_FLAG = process.env.REFERRALS_ENABLED;
const PREV_KEY = process.env.REFERRAL_PAYOUT_KEY;

before(async () => {
  process.env.REFERRALS_ENABLED = 'true';
  process.env.REFERRAL_PAYOUT_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');
  await migrate();
});

after(() => {
  if (PREV_FLAG === undefined) delete process.env.REFERRALS_ENABLED;
  else process.env.REFERRALS_ENABLED = PREV_FLAG;
  if (PREV_KEY === undefined) delete process.env.REFERRAL_PAYOUT_KEY;
  else process.env.REFERRAL_PAYOUT_KEY = PREV_KEY;
});

async function makeUser(email?: string) {
  const userId = id('usr_');
  const row = {
    id: userId,
    email: email ?? `${userId}@example.com`,
    passwordHash: hashPassword('password123'),
    createdAt: new Date(),
  };
  await db.insert(users).values(row).run();
  return row;
}

describe('referral migration safety', () => {
  it('is additive and idempotent: create-if-not-exists, no drops or rewrites', () => {
    const sql = readFileSync(new URL('../db/migrate.ts', import.meta.url), 'utf8');
    const referral = sql.slice(sql.indexOf('CREATE TABLE IF NOT EXISTS referral_codes'));
    assert.equal(referral.includes('DROP'), false);
    assert.equal(referral.includes('DELETE FROM'), false);
    assert.equal(referral.includes('UPDATE '), false);
    assert.match(referral, /CREATE TABLE IF NOT EXISTS referral_codes/);
    assert.match(referral, /CREATE TABLE IF NOT EXISTS referral_ledger/);
    assert.match(referral, /CREATE TABLE IF NOT EXISTS billing_customers/);
    assert.match(referral, /CREATE UNIQUE INDEX IF NOT EXISTS referral_ledger_kind_external/);
  });
});

describe('commission math', () => {
  it('pays 35% of FLEX, GO and Founder with floor rounding', () => {
    assert.equal(REFERRAL_RATE_BPS, 3500);
    assert.equal(commissionCents(1900), 665);
    assert.equal(commissionCents(4500), 1575);
    assert.equal(commissionCents(25000), 8750);
    assert.equal(commissionCents(1), 0);
    assert.equal(commissionCents(3), 1);
  });

  it('excludes tax and ignores a balance-paid invoice', () => {
    assert.equal(cashBaseExcludingTax({ amountPaid: 2299, total: 2299, tax: 399 }), 1900);
    assert.equal(cashBaseExcludingTax({ amountPaid: 1400, total: 1900, tax: 0 }), 1400);
    assert.equal(cashBaseExcludingTax({ amountPaid: 0, total: 1900, tax: 0 }), 0);
    assert.equal(cashBaseExcludingTax({ amountPaid: 1000, total: 1000, totalExcludingTax: 1000 }), 1000);
    assert.equal(checkoutPaymentBaseCents(25000, 0), 25000);
    assert.equal(checkoutPaymentBaseCents(30250, 5250), 25000);
  });
});

describe('self-referral', () => {
  it('normalizes look-alike emails and blocks disposable domains', () => {
    assert.equal(normalizeEmail('Yonatan.Horn+tag@gmail.com'), 'yonatanhorn@gmail.com');
    assert.equal(normalizeEmail('a.b+c@googlemail.com'), 'ab@gmail.com');
    assert.equal(isDisposableEmail('buyer@mailinator.com'), true);
    assert.equal(isDisposableEmail('buyer@example.com'), false);
  });

  it('refuses the same person, a plus-tag of the referrer, and a disposable inbox', async () => {
    const tag = id('n');
    const referrer = await makeUser(`ref.${tag}+extra@gmail.com`);
    const code = await ensureReferralCode(referrer.id);
    assert.ok(code);

    const self = await attributeNewAccount({
      userId: referrer.id,
      email: referrer.email,
      code,
      source: 'form',
    });
    assert.equal(self.attributed, false);
    assert.equal(self.reason, 'self');

    const twin = await makeUser(`ref${tag}@gmail.com`);
    const twinResult = await attributeNewAccount({
      userId: twin.id,
      email: twin.email,
      code,
      source: 'form',
    });
    assert.equal(twinResult.attributed, false);
    assert.equal(twinResult.reason, 'self_email');

    const disposable = await makeUser('temp-box@mailinator.com');
    const disposableResult = await attributeNewAccount({
      userId: disposable.id,
      email: disposable.email,
      code,
      source: 'cookie',
    });
    assert.equal(disposableResult.attributed, false);
    assert.equal(disposableResult.reason, 'disposable_email');
  });

  it('voids a commission when the card fingerprint belongs to the referrer', async () => {
    const referrer = await makeUser();
    const buyer = await makeUser();
    const code = await ensureReferralCode(referrer.id);
    assert.equal((await attributeNewAccount({ userId: buyer.id, email: buyer.email, code, source: 'form' })).attributed, true);
    await rememberCardFingerprint(referrer.id, 'fp_same_card');
    const result = await accrueCommission({
      referredUserId: buyer.id,
      plan: 'flex',
      sourceType: 'stripe_invoice',
      sourceRef: `stripe_invoice:in_${buyer.id}`,
      baseCents: 1900,
      grossCents: 1900,
      cardFingerprint: 'fp_same_card',
    });
    assert.equal(result.commissionStatus, 'void');
    const balances = await balancesFor(referrer.id);
    assert.equal(balances.pendingCents, 0);
    assert.equal(balances.availableCents, 0);
  });
});

describe('accrual, reversal and payouts', () => {
  it('accrues once, releases after the hold, and ignores a replay', async () => {
    const referrer = await makeUser();
    const buyer = await makeUser();
    const code = await ensureReferralCode(referrer.id);
    await attributeNewAccount({ userId: buyer.id, email: buyer.email, code, source: 'cookie' });
    const locked = await attributeNewAccount({
      userId: buyer.id,
      email: buyer.email,
      code: (await ensureReferralCode((await makeUser()).id)) ?? '',
      source: 'form',
    });
    assert.equal(locked.reason, 'locked');

    const first = await accrueCommission({
      referredUserId: buyer.id,
      plan: 'go',
      sourceType: 'stripe_invoice',
      sourceRef: `stripe_invoice:in_go_${buyer.id}`,
      baseCents: 4500,
      grossCents: 4500,
      stripeInvoiceId: `in_go_${buyer.id}`,
      stripeChargeId: `ch_${buyer.id}`,
    });
    const replay = await accrueCommission({
      referredUserId: buyer.id,
      plan: 'go',
      sourceType: 'stripe_invoice',
      sourceRef: `stripe_invoice:in_go_${buyer.id}`,
      baseCents: 4500,
      grossCents: 4500,
    });
    assert.equal(first.status, 'created');
    assert.equal(replay.status, 'duplicate');
    assert.equal((await balancesFor(referrer.id)).pendingCents, 1575);
    assert.equal((await balancesFor(referrer.id)).availableCents, 0);

    const early = await releaseDueCommissions(new Date());
    assert.equal(early.released, 0);
    const later = await releaseDueCommissions(new Date(Date.now() + 31 * 86_400_000));
    assert.equal(later.released, 1);
    assert.equal((await balancesFor(referrer.id)).availableCents, 1575);
    assert.equal((await balancesFor(referrer.id)).pendingCents, 0);
  });

  it('reverses a full refund, a partial refund, and a payout that already left', async () => {
    const referrer = await makeUser();
    const buyer = await makeUser();
    const code = await ensureReferralCode(referrer.id);
    await attributeNewAccount({ userId: buyer.id, email: buyer.email, code, source: 'form' });
    await accrueCommission({
      referredUserId: buyer.id,
      plan: 'flex',
      sourceType: 'stripe_invoice',
      sourceRef: `stripe_invoice:in_flex_${buyer.id}`,
      baseCents: 1900,
      grossCents: 1900,
      stripeChargeId: `ch_flex_${buyer.id}`,
    });
    await releaseDueCommissions(new Date(Date.now() + 31 * 86_400_000));

    const partial = await applyReversal({
      chargeId: `ch_flex_${buyer.id}`,
      externalId: `refund:partial:${buyer.id}`,
      cumulativeRefundedCents: 1900 / 2,
    });
    assert.equal(partial.applied, true);
    const afterPartial = await balancesFor(referrer.id);
    assert.equal(afterPartial.availableCents, 665 - commissionCents(950));

    const again = await applyReversal({
      chargeId: `ch_flex_${buyer.id}`,
      externalId: `refund:partial:${buyer.id}`,
      cumulativeRefundedCents: 950,
    });
    assert.equal(again.applied, false);

    await savePayoutProfile({ userId: referrer.id, cashRail: 'paypal', cashDetail: 'pay@example.com' });
    const tooSmall = await requestPayout({
      userId: referrer.id,
      email: referrer.email,
      method: 'cash',
      rail: 'paypal',
      amountCents: CASH_MIN_CENTS - 1,
      idempotencyKey: `small-${referrer.id}`,
    }).catch((err: Error) => err);
    assert.equal((tooSmall as Error).message, 'below_cash_minimum');

    await accrueCommission({
      referredUserId: buyer.id,
      plan: 'founder',
      sourceType: 'stripe_payment',
      sourceRef: `stripe_payment:pi_${buyer.id}`,
      baseCents: 25000,
      grossCents: 25000,
      stripePaymentIntentId: `pi_${buyer.id}`,
    });
    await releaseDueCommissions(new Date(Date.now() + 31 * 86_400_000));
    const available = (await balancesFor(referrer.id)).availableCents;
    assert.ok(available >= CASH_MIN_CENTS);

    const key = `cash-${referrer.id}`;
    const payout = await requestPayout({
      userId: referrer.id,
      email: referrer.email,
      method: 'cash',
      rail: 'paypal',
      amountCents: CASH_MIN_CENTS,
      idempotencyKey: key,
    });
    const duplicate = await requestPayout({
      userId: referrer.id,
      email: referrer.email,
      method: 'cash',
      rail: 'paypal',
      amountCents: CASH_MIN_CENTS,
      idempotencyKey: key,
    });
    assert.equal(payout.duplicate, false);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.id, payout.id);
    const ledger = await db.select().from(referralLedger).where(eq(referralLedger.payoutId, payout.id)).all();
    assert.equal(ledger.filter((row) => row.kind === 'payout').length, 1);

    await applyReversal({
      paymentIntentId: `pi_${buyer.id}`,
      externalId: `refund:full:${buyer.id}`,
      full: true,
    });
    const afterClawback = await balancesFor(referrer.id);
    assert.ok(afterClawback.availableCents < CASH_MIN_CENTS);
    const blocked = await requestPayout({
      userId: referrer.id,
      email: referrer.email,
      method: 'cash',
      rail: 'paypal',
      amountCents: CASH_MIN_CENTS,
      idempotencyKey: `again-${referrer.id}`,
    }).catch((err: Error) => err);
    assert.equal((blocked as Error).message, 'insufficient_balance');
  });

  it('holds a dispute, restores a win, and reverses a loss', async () => {
    const referrer = await makeUser();
    const buyer = await makeUser();
    const code = await ensureReferralCode(referrer.id);
    await attributeNewAccount({ userId: buyer.id, email: buyer.email, code, source: 'form' });
    await accrueCommission({
      referredUserId: buyer.id,
      plan: 'go',
      sourceType: 'stripe_invoice',
      sourceRef: `stripe_invoice:in_disp_${buyer.id}`,
      baseCents: 4500,
      grossCents: 4500,
      stripeChargeId: `ch_disp_${buyer.id}`,
    });
    await releaseDueCommissions(new Date(Date.now() + 31 * 86_400_000));
    await holdCommissionForDispute({ chargeId: `ch_disp_${buyer.id}` });
    const held = await db.select().from(referralCommissions).where(eq(referralCommissions.stripeChargeId, `ch_disp_${buyer.id}`)).get();
    assert.equal(held?.status, 'held');
    const blocked = await requestPayout({
      userId: referrer.id,
      email: referrer.email,
      method: 'credit',
      rail: 'stripe_balance',
      amountCents: CREDIT_MIN_CENTS,
      idempotencyKey: `held-${referrer.id}`,
      applyCredit: async () => ({ externalRef: 'txn_test', stripeCustomerId: 'cus_test' }),
    }).catch((err: Error) => err);
    assert.equal((blocked as Error).message, 'held_balance');

    await resolveDispute({ chargeId: `ch_disp_${buyer.id}`, disputeId: `dp_${buyer.id}`, outcome: 'won' });
    const won = await db.select().from(referralCommissions).where(eq(referralCommissions.stripeChargeId, `ch_disp_${buyer.id}`)).get();
    assert.equal(won?.status, 'available');

    await holdCommissionForDispute({ chargeId: `ch_disp_${buyer.id}` });
    await resolveDispute({ chargeId: `ch_disp_${buyer.id}`, disputeId: `dp_${buyer.id}`, outcome: 'lost' });
    const lost = await db.select().from(referralCommissions).where(eq(referralCommissions.stripeChargeId, `ch_disp_${buyer.id}`)).get();
    assert.equal(lost?.status, 'reversed');
    assert.equal((await balancesFor(referrer.id)).availableCents, 0);
  });

  it('rejects credit under €5 and does not call Stripe when the flag is off', async () => {
    const referrer = await makeUser();
    process.env.REFERRALS_ENABLED = 'false';
    assert.equal(referralsEnabled(), false);
    const res = await app.request('http://localhost/referrals/me');
    assert.equal(res.status, 404);
    process.env.REFERRALS_ENABLED = 'true';
    const missing = await requestPayout({
      userId: referrer.id,
      email: referrer.email,
      method: 'credit',
      rail: 'stripe_balance',
      amountCents: CREDIT_MIN_CENTS - 1,
      idempotencyKey: `dust-${referrer.id}`,
      applyCredit: async () => {
        throw new Error('stripe should not be called');
      },
    }).catch((err: Error) => err);
    assert.equal((missing as Error).message, 'below_credit_minimum');
  });

  it('holds a Founder commission that only has a payment intent', async () => {
    const referrer = await makeUser();
    const buyer = await makeUser();
    const code = await ensureReferralCode(referrer.id);
    await attributeNewAccount({ userId: buyer.id, email: buyer.email, code, source: 'form' });
    await accrueCommission({
      referredUserId: buyer.id,
      plan: 'founder',
      sourceType: 'stripe_payment',
      sourceRef: `stripe_payment:pi_${buyer.id}`,
      baseCents: 25000,
      grossCents: 25000,
      stripePaymentIntentId: `pi_${buyer.id}`,
    });
    await holdCommissionForDispute({ paymentIntentId: `pi_${buyer.id}` });
    const held = await db.select().from(referralCommissions).where(eq(referralCommissions.stripePaymentIntentId, `pi_${buyer.id}`)).get();
    assert.equal(held?.status, 'held');
    await resolveDispute({ paymentIntentId: `pi_${buyer.id}`, disputeId: `dp_pi_${buyer.id}`, outcome: 'lost' });
    const lost = await db.select().from(referralCommissions).where(eq(referralCommissions.stripePaymentIntentId, `pi_${buyer.id}`)).get();
    assert.equal(lost?.status, 'reversed');
  });

  it('does not write a payout when live Stripe is blocked', async () => {
    const referrer = await makeUser();
    const buyer = await makeUser();
    const code = await ensureReferralCode(referrer.id);
    await attributeNewAccount({ userId: buyer.id, email: buyer.email, code, source: 'form' });
    await accrueCommission({
      referredUserId: buyer.id,
      plan: 'go',
      sourceType: 'stripe_invoice',
      sourceRef: `stripe_invoice:in_live_${buyer.id}`,
      baseCents: 4500,
      grossCents: 4500,
    });
    await releaseDueCommissions(new Date(Date.now() + 31 * 86_400_000));
    const prevKey = process.env.STRIPE_SECRET_KEY;
    const prevAllow = process.env.REFERRALS_ALLOW_LIVE_STRIPE;
    const prevContext = process.env.CONTEXT;
    process.env.STRIPE_SECRET_KEY = 'sk_live_blocked_example';
    process.env.REFERRALS_ALLOW_LIVE_STRIPE = 'true';
    process.env.CONTEXT = 'deploy-preview';
    const blocked = await requestPayout({
      userId: referrer.id,
      email: referrer.email,
      method: 'credit',
      rail: 'stripe_balance',
      amountCents: CREDIT_MIN_CENTS,
      idempotencyKey: `live-${referrer.id}`,
    }).catch((err: Error) => err);
    if (prevKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = prevKey;
    if (prevAllow === undefined) delete process.env.REFERRALS_ALLOW_LIVE_STRIPE;
    else process.env.REFERRALS_ALLOW_LIVE_STRIPE = prevAllow;
    if (prevContext === undefined) delete process.env.CONTEXT;
    else process.env.CONTEXT = prevContext;
    assert.equal((blocked as Error).message, 'stripe_live_blocked');
    const rows = await db.select().from(referralPayouts).where(eq(referralPayouts.referrerUserId, referrer.id)).all();
    assert.equal(rows.length, 0);
  });

  it('counts a click without relying on ON CONFLICT', async () => {
    const referrer = await makeUser();
    const code = await ensureReferralCode(referrer.id);
    assert.equal(await recordClick(code), true);
    assert.equal(await recordClick(code), true);
    const found = await client.execute({ sql: 'SELECT clicks FROM referral_daily_stats WHERE code = ?', args: [code] });
    assert.equal(Number(found.rows[0]?.clicks ?? 0), 2);
  });

  it('records an alert when a paid invoice cannot become a commission', async () => {
    const buyer = await makeUser();
    await noteMissingCommission(`stripe_invoice:in_usd_${buyer.id}`, buyer.id, 'non_eur');
    const row = await db.select().from(referralAlerts).where(eq(referralAlerts.sourceRef, `stripe_invoice:in_usd_${buyer.id}`)).get();
    assert.equal(row?.kind, 'missing_commission');
    await noteMissingCommission(`stripe_invoice:in_usd_${buyer.id}`, buyer.id, 'non_eur');
    const rows = await db.select().from(referralAlerts).where(eq(referralAlerts.sourceRef, `stripe_invoice:in_usd_${buyer.id}`)).all();
    assert.equal(rows.length, 1);
  });
});

describe('referral input rules', () => {
  it('lets an active cookie win over a typed code', () => {
    assert.deepEqual(chooseReferralCode('COOKIE', 'TYPED', true), { code: 'COOKIE', source: 'cookie' });
    assert.deepEqual(chooseReferralCode('COOKIE', 'TYPED', false), { code: 'TYPED', source: 'form' });
    assert.deepEqual(chooseReferralCode(undefined, 'TYPED', false), { code: 'TYPED', source: 'form' });
  });

  it('reads only the Netlify client IP header', () => {
    const headers = { get: (name: string) => (name === 'x-forwarded-for' ? '1.2.3.4' : name === 'x-nf-client-connection-ip' ? '9.9.9.9' : null) };
    assert.equal(clientIp(headers), '9.9.9.9');
    assert.equal(clientIp({ get: () => null }), '');
  });
});
