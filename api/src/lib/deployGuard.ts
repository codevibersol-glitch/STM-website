import { liveStripeBuildAllowed } from './liveStripeBuild.ts';

/**
 * Netlify sets CONTEXT during the build. The function runtime often does not
 * receive it, so a missing value must still be able to migrate production.
 * Preview and branch deploys do set CONTEXT, and those stay closed.
 */

/** Production builds turn this on. The UI env flag does the same when it reaches the function. */
export function referralLiveStripeEnabled(source: Record<string, string | undefined> = process.env): boolean {
  const flagged = (source.REFERRALS_ALLOW_LIVE_STRIPE ?? '').trim().toLowerCase() === 'true';
  return flagged || liveStripeBuildAllowed;
}

export function deploymentContext(source: Record<string, string | undefined> = process.env): string {
  return (source.CONTEXT ?? '').trim().toLowerCase();
}

export function isProductionContext(source: Record<string, string | undefined> = process.env): boolean {
  return deploymentContext(source) === 'production';
}

/** A remote database may be migrated in production, and when the runtime has no CONTEXT. */
export function remoteDatabaseAllowed(databaseUrl: string | undefined, source: Record<string, string | undefined> = process.env): boolean {
  const url = (databaseUrl ?? '').trim().toLowerCase();
  if (!url || url.startsWith('file:')) return true;
  const named = deploymentContext(source);
  return named === '' || named === 'production';
}

/**
 * Live keys are allowed on the production deploy. The function runtime often
 * omits CONTEXT; preview, branch, and dev deploys set it and stay closed.
 */
export function liveStripeContextAllowed(secret: string, source: Record<string, string | undefined> = process.env): boolean {
  const key = secret.trim();
  if (!key.startsWith('sk_live_') && !key.startsWith('rk_live_')) return true;
  const named = deploymentContext(source);
  if (named === 'deploy-preview' || named === 'branch-deploy' || named === 'dev') return false;
  return named === '' || named === 'production';
}
