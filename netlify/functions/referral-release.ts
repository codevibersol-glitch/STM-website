import { ensureMigrated } from '../../api/src/app.ts';
import { refreshOpsCache, releaseMaturedAndLog } from '../../api/src/lib/superOps.ts';

/**
 * Daily release of commissions whose 30-day hold has ended.
 * It only moves held-to-available bookkeeping. It never sends money.
 */
export default async () => {
  await ensureMigrated();
  await refreshOpsCache();
  const result = await releaseMaturedAndLog('scheduler');
  return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
};

export const config = { schedule: '15 6 * * *' };
