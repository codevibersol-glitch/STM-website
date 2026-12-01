import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { app } from '../app.ts';
import { db } from '../db/index.ts';
import { migrate } from '../db/migrate.ts';
import { referralCommissions, users } from '../db/schema.ts';
import { createSession } from './auth.ts';
import { hashPassword, id } from './ids.ts';
import { accrueCommission, attributeNewAccount, ensureReferralCode, setReferralsHeldOff } from './referrals.ts';
import { releaseMaturedAndLog } from './superOps.ts';
import { SUPER_ROOT_EMAIL } from './superRoot.ts';

const PREV_FLAG = process.env.REFERRALS_ENABLED;
const PREV_TOKEN = process.env.ADMIN_ATTENTION_TOKEN;

before(async () => {
  process.env.REFERRALS_ENABLED = 'true';
  setReferralsHeldOff(false);
  await migrate();
});

after(() => {
  setReferralsHeldOff(false);
  if (PREV_FLAG === undefined) delete process.env.REFERRALS_ENABLED;
  else process.env.REFERRALS_ENABLED = PREV_FLAG;
  if (PREV_TOKEN === undefined) delete process.env.ADMIN_ATTENTION_TOKEN;
  else process.env.ADMIN_ATTENTION_TOKEN = PREV_TOKEN;
});

async function makeUser(email: string) {
  const row = {
    id: id('usr_'),
    email,
    passwordHash: hashPassword('password123'),
    createdAt: new Date(),
  };
  await db.insert(users).values(row).run();
  return row;
}

async function asUser(email: string) {
  const existing = await db.select().from(users).where(eq(users.email, email)).get();
  const user = existing ?? (await makeUser(email));
  const session = await createSession(user.id);
  return { user, cookie: `stm_session=${session}` };
}

describe('super root access', () => {
  it('answers 404 for everyone except the super root', async () => {
    const stranger = await asUser(`buyer-${id('n')}@example.com`);
    const root = await asUser(SUPER_ROOT_EMAIL);
    const hidden = await app.request('/super', { headers: { cookie: stranger.cookie } });
    const missing = await app.request('/super');
    const open = await app.request('/super', { headers: { cookie: root.cookie } });
    assert.equal(hidden.status, 404);
    assert.equal(missing.status, 404);
    assert.equal(open.status, 200);
    const body = (await open.json()) as { customers: Array<Record<string, unknown>> };
    assert.equal(JSON.stringify(body).includes(SUPER_ROOT_EMAIL), false);
    assert.equal(body.customers.every((row) => !('email' in row) && !JSON.stringify(row).includes('@')), true);
  });

  it('requires a confirm step before a change', async () => {
    const root = await asUser(SUPER_ROOT_EMAIL);
    const denied = await app.request('/super/release', {
      method: 'POST',
      headers: { cookie: root.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: false }),
    });
    assert.equal(denied.status, 400);
  });
});

describe('attention token', () => {
  it('stays hidden until the token is set, then returns counts only', async () => {
    delete process.env.ADMIN_ATTENTION_TOKEN;
    const closed = await app.request('/admin/attention', { headers: { authorization: 'Bearer secret-token' } });
    assert.equal(closed.status, 404);

    process.env.ADMIN_ATTENTION_TOKEN = 'secret-token';
    const wrong = await app.request('/admin/attention', { headers: { authorization: 'Bearer other-token' } });
    const right = await app.request('/admin/attention', { headers: { authorization: 'Bearer secret-token' } });
    assert.equal(wrong.status, 404);
    assert.equal(right.status, 200);
    const counts = await right.json();
    assert.deepEqual(Object.keys(counts).sort(), ['cashHolds', 'commissionsReleasedToday', 'missingCommissions', 'payoutsAwaitingApproval', 'reversalsToday']);
    assert.equal(JSON.stringify(counts).includes('@'), false);
  });
});

describe('matured commission release', () => {
  it('releases only pending commissions past the hold, and a second run changes nothing', async () => {
    const referrer = await makeUser(`ref-${id('n')}@example.com`);
    const buyer = await makeUser(`buy-${id('n')}@example.com`);
    const code = await ensureReferralCode(referrer.id);
    await attributeNewAccount({ userId: buyer.id, email: buyer.email, code, source: 'form' });
    await accrueCommission({
      referredUserId: buyer.id,
      plan: 'go',
      sourceType: 'stripe_invoice',
      sourceRef: `stripe_invoice:super_${buyer.id}`,
      baseCents: 4500,
      grossCents: 4500,
    });
    const held = {
      id: id('rcom_'),
      referrerUserId: referrer.id,
      referredUserId: buyer.id,
      sourceType: 'stripe_invoice',
      sourceRef: `stripe_invoice:held_${buyer.id}`,
      plan: 'flex',
      baseCents: 1900,
      grossCents: 1900,
      rateBps: 3500,
      amountCents: 665,
      currency: 'eur',
      status: 'held',
      accruedAt: new Date(),
      availableAt: new Date(Date.now() - 86_400_000),
      stripeInvoiceId: null,
      stripeChargeId: null,
      stripePaymentIntentId: null,
      cardFingerprint: null,
      heldFrom: 'dispute',
    };
    await db.insert(referralCommissions).values(held).run();

    const early = await releaseMaturedAndLog('scheduler', new Date());
    assert.equal(early.released, 0);
    const later = await releaseMaturedAndLog('scheduler', new Date(Date.now() + 31 * 86_400_000));
    assert.equal(later.released, 1);
    const again = await releaseMaturedAndLog('scheduler', new Date(Date.now() + 31 * 86_400_000));
    assert.equal(again.released, 0);
    const stillHeld = await db.select().from(referralCommissions).where(eq(referralCommissions.id, held.id)).get();
    assert.equal(stillHeld?.status, 'held');

    process.env.REFERRALS_ENABLED = 'false';
    const skipped = await releaseMaturedAndLog('scheduler', new Date(Date.now() + 40 * 86_400_000));
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.released, 0);
    process.env.REFERRALS_ENABLED = 'true';
  });
});
