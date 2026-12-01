import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { app } from '../app.ts';
import { migrate } from '../db/migrate.ts';
import { db } from '../db/index.ts';
import { payments, users } from '../db/schema.ts';
import { hashPassword, id } from '../lib/ids.ts';
import { PLANS } from '../lib/plans.ts';

const SECRET = 'ipn-test-secret';
const PREV = process.env.NOWPAYMENTS_IPN_SECRET;

function sign(raw: string, secret = SECRET): string {
  return createHmac('sha512', secret).update(raw).digest('hex');
}

async function post(raw: string, signature?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (signature !== undefined) headers['x-nowpayments-sig'] = signature;
  return app.request('/webhooks/nowpayments', { method: 'POST', headers, body: raw });
}

before(async () => {
  await migrate();
});

after(() => {
  if (PREV === undefined) delete process.env.NOWPAYMENTS_IPN_SECRET;
  else process.env.NOWPAYMENTS_IPN_SECRET = PREV;
});

describe('NOWPayments IPN', () => {
  it('rejects every request when the secret is unset or the signature is wrong', async () => {
    delete process.env.NOWPAYMENTS_IPN_SECRET;
    const raw = JSON.stringify({ payment_status: 'finished', order_id: 'usr_x:flex:ord_1', price_amount: 19, price_currency: 'eur' });
    const before = (await db.select().from(payments).all()).length;
    const missing = await post(raw, sign(raw));
    assert.equal(missing.status, 401);
    process.env.NOWPAYMENTS_IPN_SECRET = SECRET;
    const unsigned = await post(raw);
    const forged = await post(raw, sign(raw, 'other-secret'));
    assert.equal(unsigned.status, 401);
    assert.equal(forged.status, 401);
    assert.equal((await db.select().from(payments).all()).length, before);
  });

  it('refuses a mismatched amount, plan or currency before any entitlement', async () => {
    process.env.NOWPAYMENTS_IPN_SECRET = SECRET;
    const user = {
      id: id('usr_'),
      email: `${id('n')}@example.com`,
      passwordHash: hashPassword('password123'),
      createdAt: new Date(),
    };
    await db.insert(users).values(user).run();
    const cases = [
      { order_id: `${user.id}:flex:ord_a`, price_amount: 1, price_currency: 'eur' },
      { order_id: `${user.id}:nope:ord_b`, price_amount: 19, price_currency: 'eur' },
      { order_id: `${user.id}:flex:ord_c`, price_amount: 19, price_currency: 'usd' },
    ];
    for (const body of cases) {
      const raw = JSON.stringify({ payment_status: 'finished', payment_id: body.order_id, ...body });
      const res = await post(raw, sign(raw));
      assert.equal(res.status, 400, body.order_id);
    }
    const rows = await db.select().from(payments).where(eq(payments.userId, user.id)).all();
    assert.equal(rows.length, 0);
  });

  it('entitles only a signed notice for the published EUR price', async () => {
    process.env.NOWPAYMENTS_IPN_SECRET = SECRET;
    const user = {
      id: id('usr_'),
      email: `${id('n')}@example.com`,
      passwordHash: hashPassword('password123'),
      createdAt: new Date(),
    };
    await db.insert(users).values(user).run();
    const raw = JSON.stringify({
      payment_status: 'finished',
      payment_id: `pay_${user.id}`,
      order_id: `${user.id}:flex:ord_ok`,
      price_amount: PLANS.flex.amountCents / 100,
      price_currency: 'EUR',
    });
    const res = await post(raw, sign(raw));
    assert.equal(res.status, 200);
    const rows = await db.select().from(payments).where(eq(payments.userId, user.id)).all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.amountCents, PLANS.flex.amountCents);
    assert.equal(rows[0]?.currency, 'eur');
    assert.equal(rows[0]?.plan, 'flex');
  });
});
