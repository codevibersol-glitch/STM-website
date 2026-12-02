import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isUniqueViolation } from './dbErrors.ts';
import { liveStripeContextAllowed, referralLiveStripeEnabled, remoteDatabaseAllowed } from './deployGuard.ts';
import { readInvoice } from './stripeInvoice.ts';

describe('deploy guards', () => {
  it('allows a file database anywhere and a remote database only in production', () => {
    assert.equal(remoteDatabaseAllowed('file:./data/local.sqlite', { CONTEXT: 'dev' }), true);
    assert.equal(remoteDatabaseAllowed('libsql://stm.turso.io', { CONTEXT: 'deploy-preview' }), false);
    assert.equal(remoteDatabaseAllowed('libsql://stm.turso.io', { CONTEXT: 'branch-deploy' }), false);
    assert.equal(remoteDatabaseAllowed('libsql://stm.turso.io', { CONTEXT: 'dev' }), false);
    assert.equal(remoteDatabaseAllowed('libsql://stm.turso.io', {}), true);
    assert.equal(remoteDatabaseAllowed('libsql://stm.turso.io', { CONTEXT: 'production' }), true);
  });

  it('blocks a live Stripe key outside production', () => {
    assert.equal(liveStripeContextAllowed('sk_test_123', { CONTEXT: 'dev' }), true);
    assert.equal(liveStripeContextAllowed('sk_live_123', { CONTEXT: 'deploy-preview' }), false);
    assert.equal(liveStripeContextAllowed('sk_live_123', { CONTEXT: 'branch-deploy' }), false);
    assert.equal(liveStripeContextAllowed('sk_live_123', { CONTEXT: 'dev' }), false);
    assert.equal(liveStripeContextAllowed('sk_live_123', {}), true);
    assert.equal(liveStripeContextAllowed('sk_live_123', { CONTEXT: 'production' }), true);
    assert.equal(referralLiveStripeEnabled({ REFERRALS_ALLOW_LIVE_STRIPE: 'true' }), true);
    assert.equal(referralLiveStripeEnabled({}), false);
  });
});

describe('unique violations', () => {
  it('sees the constraint on a wrapped cause', () => {
    const err = new Error('insert failed');
    (err as Error & { cause?: unknown }).cause = new Error('UNIQUE constraint failed: referral_ledger.kind');
    assert.equal(isUniqueViolation(err), true);
    assert.equal(isUniqueViolation(new Error('network down')), false);
  });
});

describe('stripe invoice shapes', () => {
  it('reads the legacy invoice fields', () => {
    const read = readInvoice({
      currency: 'eur',
      amount_paid: 4500,
      total: 5445,
      tax: 945,
      subscription: 'sub_legacy',
      charge: 'ch_legacy',
      payment_intent: 'pi_legacy',
      subscription_details: { metadata: { userId: 'usr_1', plan: 'go' } },
    });
    assert.equal(read.currency, 'eur');
    assert.equal(read.tax, 945);
    assert.equal(read.subscriptionId, 'sub_legacy');
    assert.equal(read.chargeId, 'ch_legacy');
    assert.equal(read.paymentIntentId, 'pi_legacy');
    assert.equal(read.userId, 'usr_1');
    assert.equal(read.plan, 'go');
  });

  it('reads the 2026-01-28.clover invoice fields', () => {
    const read = readInvoice({
      currency: 'usd',
      amount_paid: 4500,
      total: 4500,
      total_taxes: [{ amount: 200 }, { amount: 50 }],
      parent: { subscription_details: { subscription: 'sub_clover', metadata: { userId: 'usr_2', plan: 'flex' } } },
      payments: { data: [{ payment: { charge: 'ch_clover', payment_intent: 'pi_clover' } }] },
    });
    assert.equal(read.currency, 'usd');
    assert.equal(read.tax, 250);
    assert.equal(read.subscriptionId, 'sub_clover');
    assert.equal(read.chargeId, 'ch_clover');
    assert.equal(read.paymentIntentId, 'pi_clover');
    assert.equal(read.userId, 'usr_2');
    assert.equal(read.plan, 'flex');
  });
});
