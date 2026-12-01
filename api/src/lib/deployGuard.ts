/** Netlify sets CONTEXT to production, deploy-preview, branch-deploy, or dev. */

export function deploymentContext(source: Record<string, string | undefined> = process.env): string {
  return (source.CONTEXT ?? 'dev').trim().toLowerCase();
}

export function isProductionContext(source: Record<string, string | undefined> = process.env): boolean {
  return deploymentContext(source) === 'production';
}

/** A remote database may be migrated only on the production deploy. */
export function remoteDatabaseAllowed(databaseUrl: string | undefined, source: Record<string, string | undefined> = process.env): boolean {
  const url = (databaseUrl ?? '').trim().toLowerCase();
  if (!url || url.startsWith('file:')) return true;
  return isProductionContext(source);
}

/** Live Stripe keys do nothing outside production, even if the allow flag is set. */
export function liveStripeContextAllowed(secret: string, source: Record<string, string | undefined> = process.env): boolean {
  const key = secret.trim();
  if (!key.startsWith('sk_live_') && !key.startsWith('rk_live_')) return true;
  return isProductionContext(source);
}
