import { ensureMigrated } from '../../api/src/app.ts';
import { refreshOpsCache, releaseMaturedAndLog } from '../../api/src/lib/superOps.ts';
import { executeStripeTransfer, sendHeldCashPayouts } from '../../api/src/lib/stripePayouts.ts';

/**
 * Daily: release matured commissions (no money movement), then retry cash holds
 * whose risk rules have cleared. A retry is the only step that can create a Stripe transfer.
 */
export default async () => {
  await ensureMigrated();
  await refreshOpsCache();
  const released = await releaseMaturedAndLog('scheduler');
  const cash = await sendHeldCashPayouts('scheduler', executeStripeTransfer);
  return new Response(JSON.stringify({ ...released, cash }), { headers: { 'content-type': 'application/json' } });
};

export const config = { schedule: '15 6 * * *' };
