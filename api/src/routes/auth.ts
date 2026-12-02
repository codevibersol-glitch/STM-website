import { eq } from 'drizzle-orm';
import { getCookie } from 'hono/cookie';
import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';
import {
  clearSessionCookie,
  createSession,
  destroySession,
  readSessionId,
  requireUser,
  setSessionCookie,
  userFromSession,
} from '../lib/auth.ts';
import { entitlementForUser } from '../lib/entitlement.ts';
import { hashPassword, id, verifyPassword } from '../lib/ids.ts';
import {
  REF_COOKIE,
  attributeNewAccount,
  chooseReferralCode,
  codeIsActive,
  clientIp,
  ensureReferralCode,
  recordLoginIp,
  referralsEnabled,
} from '../lib/referrals.ts';

const creds = z.object({
  email: z.string().email().max(200),
  password: z.string().min(8).max(200),
  referralCode: z.string().max(32).optional(),
});

export const authRoutes = new Hono();

authRoutes.post('/register', async (c) => {
  const body = creds.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'invalid_body' }, 400);

  const email = body.data.email.trim().toLowerCase();
  if (await db.select().from(users).where(eq(users.email, email)).get()) {
    return c.json({ error: 'email_taken' }, 409);
  }

  const user = {
    id: id('usr_'),
    email,
    passwordHash: hashPassword(body.data.password),
    createdAt: new Date(),
  };
  await db.insert(users).values(user).run();
  if (referralsEnabled()) {
    try {
      await ensureReferralCode(user.id);
      const typed = body.data.referralCode?.trim();
      const cookieCode = getCookie(c, REF_COOKIE);
      const chosen = chooseReferralCode(cookieCode, typed, cookieCode ? await codeIsActive(cookieCode) : false);
      if (chosen.code) {
        await attributeNewAccount({
          userId: user.id,
          email,
          code: chosen.code,
          source: chosen.source,
          ip: clientIp(c.req.raw.headers),
        });
      }
    } catch (err) {
      console.error(`referral register hook failed: ${err instanceof Error ? err.message : 'error'}`);
    }
  }
  const sessionId = await createSession(user.id);
  setSessionCookie(c, sessionId);
  return c.json({ id: user.id, email: user.email });
});

authRoutes.post('/login', async (c) => {
  const body = creds.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'invalid_body' }, 400);

  const email = body.data.email.trim().toLowerCase();
  const user = await db.select().from(users).where(eq(users.email, email)).get();
  if (!user || !verifyPassword(body.data.password, user.passwordHash)) {
    return c.json({ error: 'bad_credentials' }, 401);
  }

  if (referralsEnabled()) {
    try {
      await recordLoginIp(user.id, clientIp(c.req.raw.headers));
    } catch (err) {
      console.error(`referral login hook failed: ${err instanceof Error ? err.message : 'error'}`);
    }
  }
  const sessionId = await createSession(user.id);
  setSessionCookie(c, sessionId);
  return c.json({ id: user.id, email: user.email });
});

authRoutes.post('/logout', async (c) => {
  const sid = readSessionId(c);
  if (sid) await destroySession(sid);
  clearSessionCookie(c);
  return c.json({ ok: true });
});

authRoutes.get('/me', async (c) => {
  const user = await userFromSession(readSessionId(c));
  if (!user) return c.json({ user: null, entitlement: null });
  return c.json({ user, entitlement: await entitlementForUser(user.id) });
});

authRoutes.get('/billing', requireUser, async (c) => {
  const user = c.get('user');
  return c.json({ user, entitlement: await entitlementForUser(user.id) });
});
