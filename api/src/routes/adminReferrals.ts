import { desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { referralCommissions, referralPayouts, users } from '../db/schema.ts';
import { requireAdmin } from '../lib/auth.ts';
import { recordAudit } from '../lib/audit.ts';
import {
  ReferralError,
  adjustBalance,
  adminAttribute,
  applyReversal,
  backfillReferralCodes,
  disableCode,
  failPayout,
  markPayoutPaid,
  referralsEnabled,
  releaseDueCommissions,
  voidAttribution,
} from '../lib/referrals.ts';

export const adminReferralRoutes = new Hono();

adminReferralRoutes.use('*', async (c, next) => {
  if (!referralsEnabled()) return c.json({ error: 'not_found' }, 404);
  return requireAdmin(c, next);
});

function fail(err: unknown) {
  if (err instanceof ReferralError) return { status: err.status, body: { error: err.code } };
  throw err;
}

adminReferralRoutes.get('/payouts', async (c) => {
  const status = c.req.query('status');
  const rows = await db.select().from(referralPayouts).orderBy(desc(referralPayouts.requestedAt)).all();
  const filtered = status ? rows.filter((row) => row.status === status) : rows;
  const withEmail = await Promise.all(
    filtered.slice(0, 200).map(async (row) => {
      const user = await db.select().from(users).where(eq(users.id, row.referrerUserId)).get();
      return {
        id: row.id,
        email: user?.email ?? null,
        method: row.method,
        rail: row.rail,
        amountCents: row.amountCents,
        status: row.status,
        firstCash: row.firstCash === 1,
        requestedAt: row.requestedAt.toISOString(),
        externalRef: row.externalRef,
      };
    }),
  );
  return c.json({ payouts: withEmail });
});

adminReferralRoutes.post('/payouts/:id/paid', async (c) => {
  const body = z.object({ externalRef: z.string().min(2).max(120) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'invalid_body' }, 400);
  try {
    await markPayoutPaid(c.req.param('id'), c.get('user').email, body.data.externalRef);
    return c.json({ ok: true });
  } catch (err) {
    const mapped = fail(err);
    return c.json(mapped.body, mapped.status as 400);
  }
});

adminReferralRoutes.post('/payouts/:id/fail', async (c) => {
  const body = z.object({ reason: z.string().min(3).max(200) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'invalid_body' }, 400);
  try {
    await failPayout(c.req.param('id'), c.get('user').email, body.data.reason);
    return c.json({ ok: true });
  } catch (err) {
    const mapped = fail(err);
    return c.json(mapped.body, mapped.status as 400);
  }
});

adminReferralRoutes.post('/commissions/:id/reverse', async (c) => {
  const body = z.object({ note: z.string().min(3).max(200) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'invalid_body' }, 400);
  const result = await applyReversal({
    commissionId: c.req.param('id'),
    externalId: `admin:${c.req.param('id')}:${Date.now()}`,
    full: true,
    note: body.data.note,
    createdBy: c.get('user').email,
  });
  await recordAudit({
    actorEmail: c.get('user').email,
    action: 'referral.reverse',
    entityType: 'referral_commission',
    entityId: c.req.param('id'),
    newValue: { note: body.data.note, applied: result.applied },
  });
  return c.json(result);
});

adminReferralRoutes.get('/flagged', async (c) => {
  const rows = await db.select().from(referralCommissions).all();
  const held = rows.filter((row) => row.status === 'held');
  return c.json({
    commissions: held.map((row) => ({
      id: row.id,
      referrerUserId: row.referrerUserId,
      referredUserId: row.referredUserId,
      amountCents: row.amountCents,
      plan: row.plan,
      heldFrom: row.heldFrom,
    })),
  });
});

adminReferralRoutes.post('/attributions/:userId/void', async (c) => {
  const body = z.object({ note: z.string().min(3).max(200) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'invalid_body' }, 400);
  try {
    await voidAttribution(c.req.param('userId'), c.get('user').email, body.data.note);
    return c.json({ ok: true });
  } catch (err) {
    const mapped = fail(err);
    return c.json(mapped.body, mapped.status as 400);
  }
});

adminReferralRoutes.post('/attributions', async (c) => {
  const body = z
    .object({
      referredUserId: z.string().min(4),
      code: z.string().min(3).max(32),
      note: z.string().min(3).max(200),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'invalid_body' }, 400);
  try {
    await adminAttribute({ ...body.data, actorEmail: c.get('user').email });
    return c.json({ ok: true });
  } catch (err) {
    const mapped = fail(err);
    return c.json(mapped.body, mapped.status as 400);
  }
});

adminReferralRoutes.post('/codes/:userId/disable', async (c) => {
  await disableCode(c.req.param('userId'), c.get('user').email);
  return c.json({ ok: true });
});

adminReferralRoutes.post('/adjust', async (c) => {
  const body = z
    .object({
      userId: z.string().min(4),
      amountCents: z.number().int().min(-5_000_000).max(5_000_000),
      note: z.string().min(3).max(200),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'invalid_body' }, 400);
  try {
    await adjustBalance({ ...body.data, actorEmail: c.get('user').email });
    return c.json({ ok: true });
  } catch (err) {
    const mapped = fail(err);
    return c.json(mapped.body, mapped.status as 400);
  }
});

adminReferralRoutes.post('/release', async (c) => {
  const result = await releaseDueCommissions();
  return c.json(result);
});

adminReferralRoutes.post('/backfill', async (c) => {
  const body = z.object({ dryRun: z.boolean().optional() }).safeParse(await c.req.json().catch(() => ({ dryRun: true })));
  const dryRun = body.success ? body.data.dryRun !== false : true;
  const result = await backfillReferralCodes({ dryRun });
  await recordAudit({
    actorEmail: c.get('user').email,
    action: 'referral.backfill',
    entityType: 'referral_code',
    newValue: { ...result, dryRun },
  });
  return c.json({ ...result, dryRun });
});
