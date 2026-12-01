import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { adminUiHtml } from './admin/uiHtml.ts';
import { migrate } from './db/migrate.ts';
import { env, missingDatabaseEnv, publicErrorMessage } from './lib/env.ts';
import { adminRoutes } from './routes/admin.ts';
import { authRoutes } from './routes/auth.ts';
import { checkoutRoutes } from './routes/checkout.ts';
import { licenseRoutes } from './routes/license.ts';
import { referralRoutes } from './routes/referrals.ts';
import { recordClick, referralsEnabled } from './lib/referrals.ts';
import { refreshOpsCache } from './lib/superOps.ts';
import { attentionRoute, superRoutes } from './routes/super.ts';
import { webhookRoutes } from './routes/webhooks.ts';

let migratePromise: Promise<void> | null = null;

export function ensureMigrated(): Promise<void> {
  if (!migratePromise) migratePromise = migrate();
  return migratePromise;
}

export const app = new Hono();

app.use('*', async (c, next) => {
  const missing = missingDatabaseEnv();
  if (missing.length > 0) {
    return c.json({ error: 'missing_env', missing }, 503);
  }
  try {
    await ensureMigrated();
    await refreshOpsCache();
  } catch (err) {
    const message = publicErrorMessage(err);
    console.error(`stm-api migrate failed: ${message}`);
    return c.json({ error: 'migrate_failed', message }, 503);
  }
  await next();
});

app.use('*', logger());
app.use(
  '*',
  cors({
    origin: (origin) => {
      const allowed = new Set([
        env.corsOrigin,
        'http://localhost:4321',
        'http://127.0.0.1:4321',
        'http://localhost:5173',
        'http://127.0.0.1:5173',
        'https://stm-wow.com',
        'https://www.stm-wow.com',
        'https://stm-addon.netlify.app',
      ]);
      if (!origin || allowed.has(origin)) return origin || env.corsOrigin;
      return env.corsOrigin;
    },
    credentials: true,
  }),
);

app.get('/health', (c) => c.json({ ok: true, service: 'stm-api' }));
app.get('/admin/ui', (c) => {
  c.header('X-Robots-Tag', 'noindex, nofollow');
  return c.html(adminUiHtml);
});

app.route('/auth', authRoutes);
app.route('/checkout', checkoutRoutes);
app.route('/v1/license', licenseRoutes);
app.route('/webhooks', webhookRoutes);
app.route('/admin/attention', attentionRoute);
app.route('/admin', adminRoutes);
app.route('/super', superRoutes);
app.get('/ops/public', async (c) => {
  const { publicOps } = await import('./lib/superOps.ts');
  return c.json(await publicOps());
});
app.route('/referrals', referralRoutes);

app.get('/r/:code', async (c) => {
  if (!referralsEnabled()) return c.redirect('/', 302);
  const code = c.req.param('code');
  const ok = await recordClick(code);
  const target = ok ? `/?ref=${encodeURIComponent(code.trim().toUpperCase())}` : '/';
  return c.redirect(target, 302);
});

export default app;
