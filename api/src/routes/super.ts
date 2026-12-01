import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { requireSuperRoot } from '../lib/auth.ts';
import { CrmEditError } from '../lib/crmEdit.ts';
import { ReferralError } from '../lib/referrals.ts';
import { bearerMatches } from '../lib/superRoot.ts';
import {
  addAnnouncement,
  archiveAnnouncement,
  attentionCounts,
  customerDetail,
  releaseMaturedAndLog,
  revealEmail,
  runCustomerAction,
  runPayoutAction,
  setBanner,
  setReferralsSwitch,
  superOverview,
} from '../lib/superOps.ts';

export const superRoutes = new Hono();

superRoutes.use('*', requireSuperRoot);

function fail(err: unknown) {
  if (err instanceof ReferralError) return { status: err.status, body: { error: err.code } };
  if (err instanceof CrmEditError) return { status: err.status, body: { error: err.message } };
  if (err instanceof Error && err.message) return { status: err.message === 'not_found' ? 404 : 400, body: { error: err.message } };
  throw err;
}

superRoutes.get('/', async (c) => c.json(await superOverview()));

superRoutes.get('/customers/:userId', async (c) => {
  const detail = await customerDetail(c.req.param('userId'));
  if (!detail) return c.json({ error: 'not_found' }, 404);
  return c.json(detail);
});

const confirm = z.object({ confirm: z.literal(true) });

superRoutes.post('/release', async (c) => {
  const body = confirm.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'confirm_required' }, 400);
  return c.json(await releaseMaturedAndLog(c.get('user').email));
});

superRoutes.post('/payouts/:id', async (c) => {
  const body = z
    .object({
      confirm: z.literal(true),
      action: z.enum(['approve', 'paid', 'reject', 'creditManual']),
      note: z.string().max(200).optional(),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'confirm_required' }, 400);
  try {
    await runPayoutAction({
      action: body.data.action,
      payoutId: c.req.param('id'),
      actorEmail: c.get('user').email,
      note: body.data.note,
    });
    return c.json({ ok: true });
  } catch (err) {
    const mapped = fail(err);
    return c.json(mapped.body, mapped.status as 400);
  }
});

superRoutes.post('/customers/:userId', async (c) => {
  const body = z
    .object({
      confirm: z.literal(true),
      action: z.enum(['extend', 'grantDays', 'revoke', 'resetLicense', 'resetActivations', 'comp', 'ban', 'unban', 'revealEmail']),
      licenseId: z.string().min(4).optional(),
      days: z.number().int().positive().max(3660).optional(),
      plan: z.enum(['flex', 'go', 'founder']).optional(),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'confirm_required' }, 400);
  try {
    if (body.data.action === 'revealEmail') {
      const email = await revealEmail(c.req.param('userId'), c.get('user').email);
      if (!email) return c.json({ error: 'not_found' }, 404);
      return c.json({ email });
    }
    const result = await runCustomerAction({
      action: body.data.action,
      actorEmail: c.get('user').email,
      userId: c.req.param('userId'),
      licenseId: body.data.licenseId,
      days: body.data.days,
      plan: body.data.plan,
    });
    return c.json(result);
  } catch (err) {
    const mapped = fail(err);
    return c.json(mapped.body, mapped.status as 400);
  }
});

superRoutes.post('/settings', async (c) => {
  const body = z
    .object({
      confirm: z.literal(true),
      referralsOff: z.boolean().optional(),
      banner: z.string().max(180).optional(),
      announcement: z.string().min(1).max(280).optional(),
      archiveAnnouncementId: z.string().min(4).optional(),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'confirm_required' }, 400);
  const actor = c.get('user').email;
  if (body.data.referralsOff != null) await setReferralsSwitch(body.data.referralsOff, actor);
  if (body.data.banner != null) await setBanner(body.data.banner, actor);
  if (body.data.announcement) await addAnnouncement(body.data.announcement, actor);
  if (body.data.archiveAnnouncementId) await archiveAnnouncement(body.data.archiveAnnouncementId, actor);
  return c.json({ ok: true });
});

export async function attentionHandler(c: Context) {
  const expected = process.env.ADMIN_ATTENTION_TOKEN;
  if (!expected?.trim()) return c.json({ error: 'not_found' }, 404);
  if (!bearerMatches(c.req.header('authorization'), expected)) return c.json({ error: 'not_found' }, 404);
  const counts = await attentionCounts();
  return c.json(counts);
}

export const attentionRoute = new Hono();
attentionRoute.get('/', attentionHandler);
