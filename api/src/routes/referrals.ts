import { getCookie, setCookie } from 'hono/cookie';
import { Hono } from 'hono';
import Stripe from 'stripe';
import { z } from 'zod';
import { readSessionId, requireUser, userFromSession } from '../lib/auth.ts';
import { env, publicErrorMessage } from '../lib/env.ts';
import {
  COOKIE_SECONDS,
  REF_COOKIE,
  ReferralError,
  clientIp,
  codeIsActive,
  commissionPage,
  dashboardFor,
  payoutHistory,
  recordClick,
  referralsEnabled,
  referredList,
  rememberStripeCustomer,
  requestPayout,
  savePayoutProfile,
  stripeLiveWritesAllowed,
} from '../lib/referrals.ts';
import { hitRateLimit } from '../lib/rateLimit.ts';
import { creditBalanceParams, stripeIdempotencyKey, transferParams } from '../lib/stripePayouts.ts';
import { db } from '../db/index.ts';
import { referralPayoutProfiles } from '../db/schema.ts';
import { eq } from 'drizzle-orm';

function disabled(c: { json: (b: unknown, s: number) => Response }) {
  return c.json({ error: 'not_found' }, 404);
}

export const referralRoutes = new Hono();

referralRoutes.use('*', async (c, next) => {
  if (!referralsEnabled()) return c.json({ error: 'not_found' }, 404);
  await next();
});

referralRoutes.post('/visit', async (c) => {
  if (!referralsEnabled()) return disabled(c);
  const ip = clientIp(c.req.raw.headers);
  if (await hitRateLimit(`visit:${ip || 'none'}`, 30, 60_000)) return c.json({ error: 'rate_limited' }, 429);
  const body = z
    .object({ code: z.string().min(3).max(32), countClick: z.boolean().optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'invalid_body' }, 400);

  const sessionUser = await userFromSession(readSessionId(c));
  if (sessionUser) return c.json({ ok: true, ignored: 'signed_in' });

  const known = body.data.countClick ? await recordClick(body.data.code) : await codeIsActive(body.data.code);
  if (!known) return c.json({ error: 'invalid_code' }, 404);

  setCookie(c, REF_COOKIE, body.data.code.trim().toUpperCase(), {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: c.req.url.startsWith('https://'),
    maxAge: COOKIE_SECONDS,
  });
  return c.json({ ok: true });
});

referralRoutes.get('/capture', async (c) => {
  if (!referralsEnabled()) return disabled(c);
  const code = getCookie(c, REF_COOKIE) ?? null;
  return c.json({ code });
});

referralRoutes.get('/me', requireUser, async (c) => {
  if (!referralsEnabled()) return disabled(c);
  const user = c.get('user');
  return c.json(await dashboardFor(user.id));
});

referralRoutes.get('/commissions', requireUser, async (c) => {
  if (!referralsEnabled()) return disabled(c);
  const cursor = c.req.query('cursor') || undefined;
  return c.json(await commissionPage(c.get('user').id, cursor));
});

referralRoutes.get('/referred', requireUser, async (c) => {
  if (!referralsEnabled()) return disabled(c);
  return c.json({ referred: await referredList(c.get('user').id) });
});

referralRoutes.get('/payouts', requireUser, async (c) => {
  if (!referralsEnabled()) return disabled(c);
  return c.json({ payouts: await payoutHistory(c.get('user').id) });
});

referralRoutes.put('/payout-profile', requireUser, async (c) => {
  if (!referralsEnabled()) return disabled(c);
  const body = z
    .object({
      preferredMethod: z.enum(['credit', 'cash']).nullable().optional(),
      cashRail: z.enum(['bank', 'paypal', 'crypto']).nullable().optional(),
      cashDetail: z.string().max(200).nullable().optional(),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'invalid_body' }, 400);
  try {
    const saved = await savePayoutProfile({
      userId: c.get('user').id,
      preferredMethod: body.data.preferredMethod,
      cashRail: body.data.cashRail,
      cashDetail: body.data.cashDetail,
    });
    return c.json({ ok: true, mask: saved.mask });
  } catch (err) {
    if (err instanceof ReferralError) return c.json({ error: err.code }, err.status as 400);
    throw err;
  }
});

referralRoutes.post('/connect', requireUser, async (c) => {
  if (!referralsEnabled()) return disabled(c);
  if (!stripeLiveWritesAllowed(env.stripeSecret)) return c.json({ error: 'stripe_live_blocked' }, 503);
  const user = c.get('user');
  try {
    const stripe = new Stripe(env.stripeSecret);
    const existing = await db.select().from(referralPayoutProfiles).where(eq(referralPayoutProfiles.userId, user.id)).get();
    let accountId = existing?.stripeConnectAccountId ?? null;
    if (!accountId) {
      const account = await stripe.accounts.create(
        {
          type: 'express',
          country: (process.env.REFERRAL_CONNECT_COUNTRY ?? 'ES').slice(0, 2),
          email: user.email,
          capabilities: { transfers: { requested: true } },
          metadata: { userId: user.id },
          business_type: 'individual',
        },
        { idempotencyKey: stripeIdempotencyKey('connect', user.id) },
      );
      accountId = account.id;
      const now = new Date();
      if (existing) {
        await db
          .update(referralPayoutProfiles)
          .set({ stripeConnectAccountId: accountId, cashRail: 'stripe_connect', updatedAt: now })
          .where(eq(referralPayoutProfiles.userId, user.id))
          .run();
      } else {
        await db.insert(referralPayoutProfiles).values({
          userId: user.id,
          preferredMethod: 'cash',
          cashRail: 'stripe_connect',
          cashDetailsEnc: null,
          cashDetailsMask: null,
          stripeConnectAccountId: accountId,
          payoutsEnabled: 0,
          updatedAt: now,
        }).run();
      }
    }
    const link = await stripe.accountLinks.create({
      account: accountId,
      type: 'account_onboarding',
      refresh_url: `${env.publicUrl}/referrals?connect=refresh`,
      return_url: `${env.publicUrl}/referrals?connect=return`,
    });
    return c.json({ url: link.url });
  } catch (err) {
    if (err instanceof ReferralError) return c.json({ error: err.code }, err.status as 400);
    const safe = publicErrorMessage(err);
    console.error(`connect failed: ${safe}`);
    if (/platform profile/i.test(safe)) return c.json({ error: 'connect_not_ready' }, 503);
    return c.json({ error: 'connect_failed' }, 502);
  }
});

referralRoutes.post('/payouts', requireUser, async (c) => {
  if (!referralsEnabled()) return disabled(c);
  const user = c.get('user');
  if (await hitRateLimit(`payout:${user.id}`, 8, 60_000)) return c.json({ error: 'rate_limited' }, 429);
  const body = z
    .object({
      method: z.enum(['credit', 'cash']),
      rail: z.enum(['stripe_balance', 'days', 'bank', 'paypal', 'crypto', 'stripe_connect']).optional(),
      amountCents: z.number().int().positive().max(5_000_000),
      idempotencyKey: z.string().min(8).max(80),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'invalid_body' }, 400);
  const rail = body.data.rail ?? (body.data.method === 'cash' ? '' : 'stripe_balance');
  const stripeRail = (body.data.method === 'credit' && rail === 'stripe_balance') || (body.data.method === 'cash' && rail === 'stripe_connect');
  if (stripeRail && !stripeLiveWritesAllowed(env.stripeSecret)) return c.json({ error: 'stripe_live_blocked' }, 503);

  try {
    const result = await requestPayout({
      userId: user.id,
      email: user.email,
      method: body.data.method,
      rail: body.data.rail,
      amountCents: body.data.amountCents,
      idempotencyKey: body.data.idempotencyKey,
      applyCredit:
        body.data.method === 'credit' && (body.data.rail ?? 'stripe_balance') === 'stripe_balance'
          ? async (args) => {
              if (!stripeLiveWritesAllowed(env.stripeSecret)) throw new ReferralError('stripe_live_blocked', 503);
              const stripe = new Stripe(env.stripeSecret);
              let customerId = args.stripeCustomerId;
              if (!customerId) {
                const customer = await stripe.customers.create(
                  { email: args.email, metadata: { userId: args.userId } },
                  { idempotencyKey: stripeIdempotencyKey('customer', args.userId) },
                );
                customerId = customer.id;
                await rememberStripeCustomer(args.userId, customerId);
              }
              const txn = await stripe.customers.createBalanceTransaction(
                customerId,
                creditBalanceParams(args.amountCents, args.payoutId, args.userId),
                { idempotencyKey: stripeIdempotencyKey('credit', args.payoutId) },
              );
              return { externalRef: txn.id, stripeCustomerId: customerId };
            }
          : undefined,
      applyTransfer:
        body.data.method === 'cash' && body.data.rail === 'stripe_connect'
          ? async (args) => {
              if (!stripeLiveWritesAllowed(env.stripeSecret)) throw new ReferralError('stripe_live_blocked', 503);
              const stripe = new Stripe(env.stripeSecret);
              const transfer = await stripe.transfers.create(transferParams(args.amountCents, args.destination, args.payoutId), {
                idempotencyKey: stripeIdempotencyKey('transfer', args.payoutId),
              });
              return { externalRef: transfer.id };
            }
          : undefined,
    });
    return c.json(result);
  } catch (err) {
    if (err instanceof ReferralError) return c.json({ error: err.code }, err.status as 400);
    throw err;
  }
});

export async function redirectReferral(c: {
  req: { param: (name: string) => string; url: string };
  redirect: (url: string, status?: 302) => Response;
  json: (b: unknown, s: number) => Response;
}) {
  if (!referralsEnabled()) return c.redirect('/', 302);
  const code = c.req.param('code');
  const ok = await recordClick(code);
  const target = ok ? `/?ref=${encodeURIComponent(code.trim().toUpperCase())}` : '/';
  return c.redirect(target, 302);
}
