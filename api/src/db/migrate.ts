import { client } from './index.ts';
import { remoteDatabaseAllowed } from '../lib/deployGuard.ts';
import { ensureSuperRootRole } from '../lib/superRoot.ts';

const SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  plan TEXT NOT NULL,
  status TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_ref TEXT,
  current_period_end INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS licenses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  plan TEXT NOT NULL,
  machine_fingerprint TEXT,
  last_seen_at INTEGER,
  session_token TEXT,
  session_expires_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  provider TEXT NOT NULL,
  provider_event_id TEXT NOT NULL UNIQUE,
  plan TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS crypto_payments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  plan TEXT NOT NULL,
  status TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  reference TEXT NOT NULL UNIQUE,
  preferred_asset TEXT,
  created_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  confirmed_by TEXT
);

CREATE TABLE IF NOT EXISTS trial_requests (
  id TEXT PRIMARY KEY,
  ip TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS trial_requests_ip_created ON trial_requests (ip, created_at);

CREATE TABLE IF NOT EXISTS customer_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  telegram_handle TEXT,
  notes TEXT,
  tags TEXT,
  source TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS subscription_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  subscription_id TEXT,
  plan TEXT NOT NULL,
  status TEXT NOT NULL,
  provider TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS subscription_events_user ON subscription_events (user_id, created_at);
CREATE INDEX IF NOT EXISTS customer_profiles_source ON customer_profiles (source);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  user_id TEXT,
  old_json TEXT,
  new_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS audit_log_user ON audit_log (user_id, created_at);

CREATE TABLE IF NOT EXISTS bot_presence (
  license_id TEXT PRIMARY KEY REFERENCES licenses(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  updated_at INTEGER NOT NULL,
  game_running INTEGER NOT NULL,
  character_name TEXT,
  class_name TEXT,
  level INTEGER,
  zone TEXT,
  quest TEXT,
  xp_per_hour INTEGER,
  bot_version TEXT,
  last_error TEXT,
  session_minutes INTEGER
);

CREATE TABLE IF NOT EXISTS bot_presence_history (
  id TEXT PRIMARY KEY,
  license_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  game_running INTEGER NOT NULL,
  character_name TEXT,
  class_name TEXT,
  level INTEGER,
  zone TEXT,
  quest TEXT,
  xp_per_hour INTEGER,
  bot_version TEXT,
  last_error TEXT,
  session_minutes INTEGER
);

CREATE INDEX IF NOT EXISTS bot_presence_history_license ON bot_presence_history (license_id, at);

CREATE TABLE IF NOT EXISTS referral_codes (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  code TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  disabled_at INTEGER,
  vanity INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS referral_attributions (
  referred_user_id TEXT PRIMARY KEY REFERENCES users(id),
  referrer_user_id TEXT NOT NULL REFERENCES users(id),
  code TEXT NOT NULL,
  source TEXT NOT NULL,
  attributed_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  flag_reason TEXT,
  signup_ip_hash TEXT,
  signup_email_norm TEXT
);
CREATE INDEX IF NOT EXISTS referral_attributions_referrer ON referral_attributions (referrer_user_id, attributed_at);

CREATE TABLE IF NOT EXISTS referral_daily_stats (
  code TEXT NOT NULL,
  day TEXT NOT NULL,
  clicks INTEGER NOT NULL,
  PRIMARY KEY (code, day)
);

CREATE TABLE IF NOT EXISTS referral_commissions (
  id TEXT PRIMARY KEY,
  referrer_user_id TEXT NOT NULL REFERENCES users(id),
  referred_user_id TEXT NOT NULL REFERENCES users(id),
  source_type TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  plan TEXT NOT NULL,
  base_cents INTEGER NOT NULL,
  gross_cents INTEGER NOT NULL,
  rate_bps INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  accrued_at INTEGER NOT NULL,
  available_at INTEGER NOT NULL,
  stripe_invoice_id TEXT,
  stripe_charge_id TEXT,
  stripe_payment_intent_id TEXT,
  card_fingerprint TEXT,
  held_from TEXT,
  UNIQUE (source_type, source_ref)
);
CREATE INDEX IF NOT EXISTS referral_commissions_referrer_status ON referral_commissions (referrer_user_id, status);
CREATE INDEX IF NOT EXISTS referral_commissions_charge ON referral_commissions (stripe_charge_id);
CREATE INDEX IF NOT EXISTS referral_commissions_invoice ON referral_commissions (stripe_invoice_id);

CREATE TABLE IF NOT EXISTS referral_ledger (
  id TEXT PRIMARY KEY,
  referrer_user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  commission_id TEXT,
  payout_id TEXT,
  external_id TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS referral_ledger_kind_external ON referral_ledger (kind, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS referral_ledger_referrer ON referral_ledger (referrer_user_id, created_at);

CREATE TABLE IF NOT EXISTS referral_payout_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  preferred_method TEXT,
  cash_rail TEXT,
  cash_details_enc TEXT,
  cash_details_mask TEXT,
  stripe_connect_account_id TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS referral_payouts (
  id TEXT PRIMARY KEY,
  referrer_user_id TEXT NOT NULL REFERENCES users(id),
  method TEXT NOT NULL,
  rail TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  external_ref TEXT,
  idempotency_key TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  processed_at INTEGER,
  processed_by TEXT,
  failure_reason TEXT,
  first_cash INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS referral_payouts_idem ON referral_payouts (referrer_user_id, idempotency_key);
CREATE INDEX IF NOT EXISTS referral_payouts_referrer_status ON referral_payouts (referrer_user_id, status);

CREATE TABLE IF NOT EXISTS billing_customers (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  stripe_customer_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS referral_card_fingerprints (
  user_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, fingerprint)
);

CREATE TABLE IF NOT EXISTS referral_login_ips (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  ip_hash TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ops_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  active INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS referral_alerts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  source_ref TEXT NOT NULL UNIQUE,
  detail TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY (bucket, window_start)
);

CREATE TABLE IF NOT EXISTS stripe_webhook_receipts (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
`;

/**
 * One snapshot row per subscription that has no history yet.
 * Inserts into the new table only — does not update or delete existing rows.
 */
const SNAPSHOT_SQL = `
INSERT INTO subscription_events (id, user_id, subscription_id, plan, status, provider, source, created_at)
SELECT 'snap_' || id, user_id, id, plan, status, provider, 'snapshot', updated_at
FROM subscriptions
WHERE NOT EXISTS (
  SELECT 1 FROM subscription_events e WHERE e.subscription_id = subscriptions.id
)
`;

const ALTERS = [
  'ALTER TABLE licenses ADD COLUMN session_token TEXT',
  'ALTER TABLE licenses ADD COLUMN session_expires_at INTEGER',
  'ALTER TABLE subscriptions ADD COLUMN current_period_start INTEGER',
  'ALTER TABLE users ADD COLUMN role TEXT',
  'ALTER TABLE referral_payout_profiles ADD COLUMN payouts_enabled INTEGER NOT NULL DEFAULT 0',
];

let migrated = false;

async function addColumnIfMissing(statement: string): Promise<void> {
  try {
    await client.execute(statement);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // SQLite / libSQL: column already present on existing DBs.
    if (!/duplicate column|already exists/i.test(msg)) throw err;
  }
}

/**
 * Turso's HTTP API rejects `PRAGMA busy_timeout` with
 * `SQL_PARSE_ERROR: SQL not allowed statement`. File sqlite accepts it.
 * A remote URL must skip the pragma: migrate() runs on every API request.
 */
export function databaseAcceptsBusyTimeout(databaseUrl: string | undefined): boolean {
  const url = databaseUrl?.trim() ?? '';
  return url === '' || url.startsWith('file:');
}

export async function migrate(): Promise<void> {
  if (!remoteDatabaseAllowed(process.env.DATABASE_URL)) {
    throw new Error('remote_database_outside_production');
  }
  if (migrated) return;
  if (databaseAcceptsBusyTimeout(process.env.DATABASE_URL)) {
    await client.execute('PRAGMA busy_timeout = 15000');
  }
  await client.executeMultiple(SQL);
  for (const alter of ALTERS) await addColumnIfMissing(alter);
  await ensureSuperRootRole();
  await client.execute(SNAPSHOT_SQL);
  migrated = true;
  console.log('stm-api schema ready');
}

// Local `npm run db:push` / import side-effect for the Node server.
const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  /migrate\.(ts|js|mjs|cjs)$/.test(process.argv[1].replace(/\\/g, '/'));

if (isDirectRun) {
  migrate().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
