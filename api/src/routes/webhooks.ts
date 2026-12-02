import { eq } from 'drizzle-orm';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import Stripe from 'stripe';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';
import { env } from '../lib/env.ts';
import { activateEntitlement, markSubscriptionStatus } from '../lib/entitlement.ts';
import { isPlanId, PLANS, type PlanId } from '../lib/plans.ts';
import {
  accrueCommission,
  applyReversal,
  noteMissingCommission,
  cashBaseExcludingTax,
  checkoutPaymentBaseCents,
  holdCommissionForDispute,
  rememberCardFingerprint,
  rememberStripeCustomer,
  resolveDispute,
  safeReferral,
} from '../lib/referrals.ts';
import { readInvoice } from '../lib/stripeInvoice.ts';
import { recordStripeReceipt } from '../lib/stripeHealth.ts';
import { applyConnectWebhook } from '../lib/stripePayouts.ts';

export const webhookRoutes = new Hono();

function planFromMeta(meta: Stripe.Metadata | null | undefined): PlanId | null {
  const plan = meta?.plan;
  return plan && isPlanId(plan) ? plan : null;
}

webhookRoutes.post('/stripe', async (c) => {
  if (!env.stripeSecret || !env.stripeWebhookSecret) {
    return c.json({ error: 'stripe_not_configured' }, 503);
  }

  const stripe = new Stripe(env.stripeSecret);
  const sig = c.req.header('stripe-signature');
  const raw = await c.req.text();
  if (!sig) return c.json({ error: 'no_signature' }, 400);

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(raw, sig, env.stripeWebhookSecret);
  } catch {
    return c.json({ error: 'bad_signature' }, 400);
  }

  await recordStripeReceipt(event.id, event.type);

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as Stripe.Checkout.Session;
    const userId = session.metadata?.userId ?? session.client_reference_id;
    const plan = planFromMeta(session.metadata);
    if (userId && plan) {
      await activateEntitlement({
        userId,
        plan,
        provider: 'stripe',
        providerRef: typeof session.subscription === 'string' ? session.subscription : session.id,
        providerEventId: event.id,
        amountCents: PLANS[plan].amountCents,
        currency: (session.currency ?? 'eur').toLowerCase(),
      });
    }
    await safeReferral('checkout.session.completed', async () => {
      if (!userId) return;
      await rememberStripeCustomer(userId, session.customer);
      if (session.mode === 'payment' && plan && session.payment_status === 'paid') {
        const currency = (session.currency ?? '').toLowerCase();
        if (currency !== 'eur') {
          await noteMissingCommission(`stripe_payment:${session.id}`, userId, 'non_eur');
          return;
        }
        const base = checkoutPaymentBaseCents(session.amount_total ?? 0, session.total_details?.amount_tax ?? 0);
        const pi = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id ?? null;
        const fingerprint = await cardFingerprint(stripe, null, pi);
        const accrued = await accrueCommission({
          referredUserId: userId,
          plan,
          sourceType: 'stripe_payment',
          sourceRef: `stripe_payment:${pi ?? session.id}`,
          baseCents: base,
          grossCents: session.amount_total ?? base,
          stripePaymentIntentId: pi,
          cardFingerprint: fingerprint,
        });
        if (accrued.status === 'skipped' && accrued.reason !== 'no_attribution' && accrued.reason !== 'disabled') {
          await noteMissingCommission(`stripe_payment:${pi ?? session.id}`, userId, accrued.reason ?? 'skipped');
        }
      }
    });
  }

  if (event.type === 'invoice.paid') {
    const invoice = event.data.object as Stripe.Invoice;
    // First period is activated by checkout.session.completed — avoid double-grant.
    // Commission still accrues for that first invoice, below.
    const subscriptionCreate = invoice.billing_reason === 'subscription_create';
    if (subscriptionCreate) {
      await safeReferral('invoice.paid', () => accrueStripeInvoice(invoice, stripe));
      return c.json({ received: true, skipped: 'subscription_create' });
    }

    const read = readInvoice(invoice as unknown as Record<string, unknown>);
    const subId = read.subscriptionId;
    let userId = read.userId ?? invoice.metadata?.userId ?? null;
    let plan = planFromMeta(read.plan ? { plan: read.plan } : null) ?? planFromMeta(invoice.metadata);

    if (subId && (!userId || !plan)) {
      const sub = await stripe.subscriptions.retrieve(subId);
      userId = userId ?? sub.metadata?.userId ?? null;
      plan = plan ?? planFromMeta(sub.metadata);
    }

    if (userId && plan) {
      const periodEnd =
        invoice.lines?.data?.[0]?.period?.end != null
          ? new Date(invoice.lines.data[0].period.end * 1000)
          : undefined;
      await activateEntitlement({
        userId,
        plan,
        provider: 'stripe',
        providerRef: subId ?? invoice.id,
        providerEventId: event.id,
        amountCents: invoice.amount_paid ?? PLANS[plan].amountCents,
        currency: (invoice.currency ?? 'eur').toLowerCase(),
        forcePeriodEnd: periodEnd,
      });
    }
    await safeReferral('invoice.paid', () => accrueStripeInvoice(invoice, stripe));
  }

  if (event.type === 'customer.subscription.updated') {
    const sub = event.data.object as Stripe.Subscription;
    const userId = sub.metadata?.userId;
    const plan = planFromMeta(sub.metadata);
    if (userId) {
      if (sub.status === 'active' || sub.status === 'trialing') {
        const stripeEnd = sub.current_period_end ? new Date(sub.current_period_end * 1000) : undefined;
        if (plan && stripeEnd) {
          await activateEntitlement({
            userId,
            plan,
            provider: 'stripe',
            providerRef: sub.id,
            providerEventId: `stripe_sub_upd_${event.id}`,
            amountCents: PLANS[plan].amountCents,
            forcePeriodEnd: stripeEnd,
          });
        } else if (stripeEnd) {
          await markSubscriptionStatus(userId, 'active', stripeEnd);
        }
      } else if (sub.status === 'past_due') {
        await markSubscriptionStatus(userId, 'past_due');
      } else if (sub.status === 'canceled' || sub.status === 'unpaid' || sub.status === 'incomplete_expired') {
        await markSubscriptionStatus(userId, 'canceled');
      }
    }
  }

  if (event.type === 'customer.subscription.deleted') {
    const sub = event.data.object as Stripe.Subscription;
    const userId = sub.metadata?.userId;
    if (userId) {
      await markSubscriptionStatus(userId, 'canceled', new Date());
    }
  }

  if (event.type === 'invoice.payment_failed') {
    const invoice = event.data.object as Stripe.Invoice;
    const subDetails = (
      invoice as Stripe.Invoice & { subscription_details?: { metadata?: Stripe.Metadata | null } | null }
    ).subscription_details;
    const userId = subDetails?.metadata?.userId ?? invoice.metadata?.userId;
    if (userId) {
      await markSubscriptionStatus(userId, 'past_due');
    }
  }

  if (event.type === 'charge.refunded') {
    const charge = event.data.object as Stripe.Charge;
    await safeReferral('charge.refunded', async () => {
      const loose = charge as Stripe.Charge & {
        invoice?: string | { id: string } | null;
        payment_intent?: string | { id: string } | null;
      };
      const invoiceId = typeof loose.invoice === 'string' ? loose.invoice : loose.invoice?.id ?? null;
      const pi = typeof loose.payment_intent === 'string' ? loose.payment_intent : loose.payment_intent?.id ?? null;
      const fingerprint = charge.payment_method_details?.card?.fingerprint;
      if (fingerprint && charge.metadata?.userId) await rememberCardFingerprint(charge.metadata.userId, fingerprint);
      await applyReversal({
        chargeId: charge.id,
        invoiceId,
        paymentIntentId: pi,
        externalId: `charge_refunded:${charge.id}:${charge.amount_refunded}`,
        cumulativeRefundedCents: charge.amount_refunded ?? 0,
        full: (charge.amount_refunded ?? 0) >= (charge.amount ?? 0) && (charge.amount ?? 0) > 0,
      });
    });
  }

  if (event.type === 'credit_note.created') {
    const note = event.data.object as Stripe.CreditNote;
    await safeReferral('credit_note.created', async () => {
      const invoiceId = typeof note.invoice === 'string' ? note.invoice : note.invoice?.id;
      await applyReversal({
        invoiceId,
        externalId: `credit_note:${note.id}`,
        deltaGrossCents: note.amount ?? note.total ?? 0,
        note: `credit note ${note.id}`,
      });
    });
  }

  if (event.type === 'charge.dispute.created' || event.type === 'charge.dispute.funds_withdrawn' || event.type === 'charge.dispute.closed') {
    const dispute = event.data.object as Stripe.Dispute;
    const chargeId = typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id;
    const paymentIntentId = typeof dispute.payment_intent === 'string' ? dispute.payment_intent : dispute.payment_intent?.id;
    await safeReferral(event.type, async () => {
      if (event.type === 'charge.dispute.created') {
        await holdCommissionForDispute({ chargeId, paymentIntentId });
        return;
      }
      if (event.type === 'charge.dispute.funds_withdrawn') {
        await resolveDispute({ chargeId, paymentIntentId, disputeId: dispute.id, outcome: 'lost' });
        return;
      }
      await resolveDispute({
        chargeId,
        paymentIntentId,
        disputeId: dispute.id,
        outcome: dispute.status === 'won' ? 'won' : 'lost',
      });
    });
  }

  if (
    event.type === 'account.updated' ||
    event.type === 'transfer.created' ||
    event.type === 'transfer.reversed' ||
    event.type === 'payout.failed'
  ) {
    await safeReferral(event.type, async () => {
      await applyConnectWebhook({
        type: event.type,
        account: event.account ?? null,
        data: { object: event.data.object as unknown as Record<string, unknown> },
      });
    });
  }

  return c.json({ received: true });
});

async function invoicePaymentIds(
  stripe: Stripe,
  invoiceId: string,
  chargeId: string | null,
  paymentIntentId: string | null,
): Promise<{ chargeId: string | null; paymentIntentId: string | null }> {
  if (chargeId && paymentIntentId) return { chargeId, paymentIntentId };
  try {
    const payments = await stripe.invoicePayments.list({ invoice: invoiceId, limit: 5 });
    for (const row of payments.data) {
      const payment = row.payment;
      chargeId = chargeId ?? (typeof payment?.charge === 'string' ? payment.charge : payment?.charge?.id ?? null);
      paymentIntentId = paymentIntentId ?? (typeof payment?.payment_intent === 'string' ? payment.payment_intent : payment?.payment_intent?.id ?? null);
    }
    if (paymentIntentId && !chargeId) {
      const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
      chargeId = typeof intent.latest_charge === 'string' ? intent.latest_charge : intent.latest_charge?.id ?? null;
    }
  } catch {
    return { chargeId, paymentIntentId };
  }
  return { chargeId, paymentIntentId };
}

async function cardFingerprint(stripe: Stripe, chargeId: string | null, paymentIntentId: string | null): Promise<string | null> {
  try {
    if (chargeId) {
      const charge = await stripe.charges.retrieve(chargeId);
      return charge.payment_method_details?.card?.fingerprint ?? null;
    }
    if (paymentIntentId) {
      const intent = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
      const charge = intent.latest_charge;
      if (charge && typeof charge === 'object') return charge.payment_method_details?.card?.fingerprint ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

async function accrueStripeInvoice(invoice: Stripe.Invoice, stripe: Stripe) {
  const read = readInvoice(invoice as unknown as Record<string, unknown>);
  let userId = read.userId ?? invoice.metadata?.userId ?? null;
  let plan = planFromMeta(read.plan ? { plan: read.plan } : null) ?? planFromMeta(invoice.metadata);
  if (read.subscriptionId && (!userId || !plan)) {
    const sub = await stripe.subscriptions.retrieve(read.subscriptionId);
    userId = userId ?? sub.metadata?.userId ?? null;
    plan = plan ?? planFromMeta(sub.metadata);
  }
  if (!userId || !plan) return;
  const sourceRef = `stripe_invoice:${invoice.id}`;
  if (read.currency !== 'eur') {
    await noteMissingCommission(sourceRef, userId, 'non_eur');
    return;
  }
  const customer = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id;
  await rememberStripeCustomer(userId, customer);
  const base = cashBaseExcludingTax({
    amountPaid: read.amountPaid,
    total: read.total,
    tax: read.tax,
    totalExcludingTax: read.totalExcludingTax,
  });
  const payment = await invoicePaymentIds(stripe, invoice.id, read.chargeId, read.paymentIntentId);
  const fingerprint = await cardFingerprint(stripe, payment.chargeId, payment.paymentIntentId);
  const accrued = await accrueCommission({
    referredUserId: userId,
    plan,
    sourceType: 'stripe_invoice',
    sourceRef,
    baseCents: base,
    grossCents: read.amountPaid || base,
    stripeInvoiceId: invoice.id,
    stripeChargeId: payment.chargeId,
    stripePaymentIntentId: payment.paymentIntentId,
    cardFingerprint: fingerprint,
  });
  if (accrued.status === 'skipped' && accrued.reason !== 'no_attribution' && accrued.reason !== 'disabled') {
    await noteMissingCommission(sourceRef, userId, accrued.reason ?? 'skipped');
  }
  if (accrued.status === 'created' && payment.chargeId) {
    try {
      const disputes = await stripe.disputes.list({ charge: payment.chargeId, limit: 1 });
      if (disputes.data.length) {
        await holdCommissionForDispute({ chargeId: payment.chargeId, paymentIntentId: payment.paymentIntentId });
      }
    } catch {
      // The dispute webhook still holds the commission if it arrives after accrual.
    }
  }
}

function ipnSecret(): string {
  return (process.env.NOWPAYMENTS_IPN_SECRET ?? '').trim();
}

function verifyNowpayments(raw: string, signature: string | undefined): boolean {
  const secret = ipnSecret();
  if (!secret || !signature) return false;
  const digest = createHmac('sha512', secret).update(raw).digest('hex');
  const left = Buffer.from(digest);
  const right = Buffer.from(signature);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** The paid amount must be the published plan price, in EUR. No fallback and no other currency. */
function pricedCents(plan: PlanId, priceAmount: unknown, priceCurrency: unknown): number | null {
  if (typeof priceAmount !== 'number' || !Number.isFinite(priceAmount)) return null;
  if (String(priceCurrency ?? '').trim().toLowerCase() !== 'eur') return null;
  const cents = Math.round(priceAmount * 100);
  return cents === PLANS[plan].amountCents ? cents : null;
}

webhookRoutes.post('/nowpayments', async (c) => {
  const raw = await c.req.text();
  const sig = c.req.header('x-nowpayments-sig');
  if (!ipnSecret()) return c.json({ error: 'ipn_secret_missing' }, 401);
  if (!verifyNowpayments(raw, sig)) return c.json({ error: 'bad_signature' }, 401);

  let payload: {
    payment_status?: string;
    order_id?: string;
    payment_id?: string | number;
    price_amount?: number;
    price_currency?: string;
  };
  try {
    payload = JSON.parse(raw) as typeof payload;
  } catch {
    return c.json({ error: 'bad_body' }, 400);
  }

  const status = (payload.payment_status ?? '').toLowerCase();
  if (status !== 'finished' && status !== 'confirmed') {
    return c.json({ ignored: true, status });
  }

  // order_id format: userId:plan:ord_...
  const parts = (payload.order_id ?? '').split(':');
  const userId = parts[0];
  const plan = parts[1];
  if (!userId || !plan || !isPlanId(plan)) return c.json({ error: 'bad_order' }, 400);
  const amountCents = pricedCents(plan, payload.price_amount, payload.price_currency);
  if (amountCents == null) return c.json({ error: 'price_mismatch' }, 400);

  const user = await db.select().from(users).where(eq(users.id, userId)).get();
  if (!user) return c.json({ error: 'unknown_user' }, 404);

  await activateEntitlement({
    userId,
    plan,
    provider: 'nowpayments',
    providerRef: String(payload.payment_id ?? ''),
    providerEventId: `now_${payload.payment_id ?? payload.order_id}`,
    amountCents,
    currency: 'eur',
  });
  await safeReferral('nowpayments', () =>
    accrueCommission({
      referredUserId: userId,
      plan,
      sourceType: 'crypto',
      sourceRef: `nowpayments:${payload.payment_id ?? payload.order_id}`,
      baseCents: amountCents,
      grossCents: amountCents,
    }),
  );

  return c.json({ ok: true });
});
