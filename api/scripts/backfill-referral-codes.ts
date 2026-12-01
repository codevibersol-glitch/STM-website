/**
 * Give every account a referral code. Safe to re-run.
 * Default is a dry run (prints the missing count only).
 * The database module is imported only after the URL check, so a remote URL
 * is never opened unless --allow-remote is present.
 *
 * Local file database:
 *   $env:DATABASE_URL = 'file:C:/path/stm-ref.sqlite'
 *   $env:REFERRALS_ENABLED = 'true'
 *   npx tsx scripts/backfill-referral-codes.ts
 *   npx tsx scripts/backfill-referral-codes.ts --apply
 *
 * Production (only after the Turso snapshot in DEPLOY-REFERRALS.md):
 *   npx tsx scripts/backfill-referral-codes.ts --allow-remote --apply
 */
const url = process.env.DATABASE_URL?.trim() ?? '';
const apply = process.argv.includes('--apply');
const allowRemote = process.argv.includes('--allow-remote');

if (!url.startsWith('file:') && !allowRemote) {
  console.error('Refusing to run. DATABASE_URL must be a file: sqlite path, or pass --allow-remote after a snapshot.');
  process.exit(1);
}
if ((process.env.REFERRALS_ENABLED ?? '').trim().toLowerCase() !== 'true') {
  console.error('REFERRALS_ENABLED is not true. The script will not write codes while the program is off.');
  process.exit(1);
}

const { migrate } = await import('../src/db/migrate.ts');
const { backfillReferralCodes } = await import('../src/lib/referrals.ts');

await migrate();
const result = await backfillReferralCodes({ dryRun: !apply });
console.log(JSON.stringify({ ...result, dryRun: !apply }));
