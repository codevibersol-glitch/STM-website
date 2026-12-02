import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  /** super-root for the owner account. Null for everyone else. */
  role: text('role'),
});

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
});

export const subscriptions = sqliteTable('subscriptions', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  plan: text('plan').notNull(), // flex | go | founder | trial
  status: text('status').notNull(), // active | past_due | canceled | expired
  provider: text('provider').notNull(), // stripe | crypto | manual | nowpayments | trial
  providerRef: text('provider_ref'),
  currentPeriodStart: integer('current_period_start', { mode: 'timestamp_ms' }),
  currentPeriodEnd: integer('current_period_end', { mode: 'timestamp_ms' }),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
});

export const licenses = sqliteTable('licenses', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  key: text('key').notNull().unique(),
  status: text('status').notNull(), // active | revoked
  plan: text('plan').notNull(),
  machineFingerprint: text('machine_fingerprint'),
  lastSeenAt: integer('last_seen_at', { mode: 'timestamp_ms' }),
  /** Single live bot seat — mint on activate; heartbeat must match while fresh. */
  sessionToken: text('session_token'),
  sessionExpiresAt: integer('session_expires_at', { mode: 'timestamp_ms' }),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
});

/** Latest bot check-in for one license. No address and no password. */
export const botPresence = sqliteTable('bot_presence', {
  licenseId: text('license_id')
    .primaryKey()
    .references(() => licenses.id),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  gameRunning: integer('game_running').notNull(),
  characterName: text('character_name'),
  className: text('class_name'),
  level: integer('level'),
  zone: text('zone'),
  quest: text('quest'),
  xpPerHour: integer('xp_per_hour'),
  botVersion: text('bot_version'),
  lastError: text('last_error'),
  sessionMinutes: integer('session_minutes'),
});

/** A short trail of check-ins. Capped per license. */
export const botPresenceHistory = sqliteTable('bot_presence_history', {
  id: text('id').primaryKey(),
  licenseId: text('license_id').notNull(),
  userId: text('user_id').notNull(),
  at: integer('at', { mode: 'timestamp_ms' }).notNull(),
  gameRunning: integer('game_running').notNull(),
  characterName: text('character_name'),
  className: text('class_name'),
  level: integer('level'),
  zone: text('zone'),
  quest: text('quest'),
  xpPerHour: integer('xp_per_hour'),
  botVersion: text('bot_version'),
  lastError: text('last_error'),
  sessionMinutes: integer('session_minutes'),
});

export const payments = sqliteTable('payments', {
  id: text('id').primaryKey(),
  userId: text('user_id').references(() => users.id),
  provider: text('provider').notNull(),
  providerEventId: text('provider_event_id').notNull().unique(),
  plan: text('plan').notNull(),
  amountCents: integer('amount_cents').notNull(),
  currency: text('currency').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
});

/** Pending wallet crypto checkouts — activated when an admin confirms on-chain payment. */
export const cryptoPayments = sqliteTable('crypto_payments', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  plan: text('plan').notNull(),
  status: text('status').notNull(), // pending | confirmed | cancelled | expired
  amountCents: integer('amount_cents').notNull(),
  currency: text('currency').notNull(),
  reference: text('reference').notNull().unique(),
  preferredAsset: text('preferred_asset'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  confirmedAt: integer('confirmed_at', { mode: 'timestamp_ms' }),
  confirmedBy: text('confirmed_by'),
});

/** One row per trial-mint attempt, so an IP can be limited across function instances. */
export const trialRequests = sqliteTable('trial_requests', {
  id: text('id').primaryKey(),
  ip: text('ip').notNull(),
  email: text('email').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
});

/** CRM fields for a buyer. One row per user; absent until an admin edits them. */
export const customerProfiles = sqliteTable('customer_profiles', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id),
  telegramHandle: text('telegram_handle'),
  notes: text('notes'),
  /** Comma-separated normalized tags. */
  tags: text('tags'),
  /** telegram | website | reddit | other */
  source: text('source'),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
});

/**
 * Append-only subscription history. Existing subscription rows stay as the live
 * state; this table only gains new rows.
 */
export const subscriptionEvents = sqliteTable('subscription_events', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  subscriptionId: text('subscription_id'),
  plan: text('plan').notNull(),
  status: text('status').notNull(),
  provider: text('provider').notNull(),
  /** activate | trial | trial_start | status | revoke | set_period | snapshot | edit | extend | cancel | reactivate */
  source: text('source').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
});

/**
 * Append-only admin audit. No foreign key, so a row survives buyer deletion.
 * old_json / new_json never store a full license key.
 */
export const auditLog = sqliteTable('audit_log', {
  id: text('id').primaryKey(),
  actorEmail: text('actor_email').notNull(),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id'),
  userId: text('user_id'),
  oldJson: text('old_json'),
  newJson: text('new_json'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
});

/** One permanent code per account. Code is uppercase Crockford base32, not derived from the user id. */
export const referralCodes = sqliteTable('referral_codes', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id),
  code: text('code').notNull().unique(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  disabledAt: integer('disabled_at', { mode: 'timestamp_ms' }),
  vanity: integer('vanity').notNull().default(0),
});

/** Locked at account creation. One referrer per referred account. */
export const referralAttributions = sqliteTable('referral_attributions', {
  referredUserId: text('referred_user_id')
    .primaryKey()
    .references(() => users.id),
  referrerUserId: text('referrer_user_id')
    .notNull()
    .references(() => users.id),
  code: text('code').notNull(),
  source: text('source').notNull(), // cookie | form | admin
  attributedAt: integer('attributed_at', { mode: 'timestamp_ms' }).notNull(),
  status: text('status').notNull(), // active | flagged | void
  flagReason: text('flag_reason'),
  signupIpHash: text('signup_ip_hash'),
  signupEmailNorm: text('signup_email_norm'),
});

/** Aggregate clicks only. No visitor identity. */
export const referralDailyStats = sqliteTable('referral_daily_stats', {
  code: text('code').notNull(),
  day: text('day').notNull(),
  clicks: integer('clicks').notNull(),
});

/**
 * One row per paid invoice. amount_cents is the original commission and is not rewritten.
 * Refunds add ledger rows. reversed_cents is not stored.
 */
export const referralCommissions = sqliteTable('referral_commissions', {
  id: text('id').primaryKey(),
  referrerUserId: text('referrer_user_id')
    .notNull()
    .references(() => users.id),
  referredUserId: text('referred_user_id')
    .notNull()
    .references(() => users.id),
  sourceType: text('source_type').notNull(),
  sourceRef: text('source_ref').notNull(),
  plan: text('plan').notNull(),
  baseCents: integer('base_cents').notNull(),
  grossCents: integer('gross_cents').notNull(),
  rateBps: integer('rate_bps').notNull(),
  amountCents: integer('amount_cents').notNull(),
  currency: text('currency').notNull(),
  status: text('status').notNull(), // pending | available | consumed | held | reversed | void
  accruedAt: integer('accrued_at', { mode: 'timestamp_ms' }).notNull(),
  availableAt: integer('available_at', { mode: 'timestamp_ms' }).notNull(),
  stripeInvoiceId: text('stripe_invoice_id'),
  stripeChargeId: text('stripe_charge_id'),
  stripePaymentIntentId: text('stripe_payment_intent_id'),
  cardFingerprint: text('card_fingerprint'),
  heldFrom: text('held_from'),
});

/** Signed movements. Available balance is a sum, never a stored number. */
export const referralLedger = sqliteTable('referral_ledger', {
  id: text('id').primaryKey(),
  referrerUserId: text('referrer_user_id').notNull(),
  kind: text('kind').notNull(), // accrual | reversal | payout | payout_failed | adjustment
  amountCents: integer('amount_cents').notNull(),
  commissionId: text('commission_id'),
  payoutId: text('payout_id'),
  externalId: text('external_id'),
  note: text('note'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  createdBy: text('created_by').notNull(),
});

export const referralPayoutProfiles = sqliteTable('referral_payout_profiles', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id),
  preferredMethod: text('preferred_method'),
  cashRail: text('cash_rail'),
  cashDetailsEnc: text('cash_details_enc'),
  cashDetailsMask: text('cash_details_mask'),
  stripeConnectAccountId: text('stripe_connect_account_id'),
  /** 1 after Stripe reports payouts_enabled on the Express account. */
  payoutsEnabled: integer('payouts_enabled').notNull().default(0),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
});

export const referralPayouts = sqliteTable('referral_payouts', {
  id: text('id').primaryKey(),
  referrerUserId: text('referrer_user_id')
    .notNull()
    .references(() => users.id),
  method: text('method').notNull(), // credit | cash
  rail: text('rail').notNull(),
  amountCents: integer('amount_cents').notNull(),
  currency: text('currency').notNull(),
  status: text('status').notNull(), // requested | processing | paid | failed | cancelled | held
  externalRef: text('external_ref'),
  idempotencyKey: text('idempotency_key').notNull(),
  requestedAt: integer('requested_at', { mode: 'timestamp_ms' }).notNull(),
  processedAt: integer('processed_at', { mode: 'timestamp_ms' }),
  processedBy: text('processed_by'),
  failureReason: text('failure_reason'),
  firstCash: integer('first_cash').notNull().default(0),
});

export const billingCustomers = sqliteTable('billing_customers', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id),
  stripeCustomerId: text('stripe_customer_id').notNull().unique(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
});

export const referralCardFingerprints = sqliteTable('referral_card_fingerprints', {
  userId: text('user_id').notNull(),
  fingerprint: text('fingerprint').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
});

/** Runtime switches the owner can flip without a rebuild. Values are short tokens, never secrets. */
export const opsSettings = sqliteTable('ops_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
});

/** Site announcements. The public read returns the body only. */
export const announcements = sqliteTable('announcements', {
  id: text('id').primaryKey(),
  body: text('body').notNull(),
  active: integer('active').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  createdBy: text('created_by').notNull(),
});

/** Stripe delivery health. Event id and type only — the payload is not stored. */
export const stripeWebhookReceipts = sqliteTable('stripe_webhook_receipts', {
  id: text('id').primaryKey(),
  eventId: text('event_id').notNull().unique(),
  eventType: text('event_type').notNull(),
  receivedAt: integer('received_at', { mode: 'timestamp_ms' }).notNull(),
});

/** An attributed payment that did not become a commission. No payment payload is stored. */
export const referralAlerts = sqliteTable('referral_alerts', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
  sourceRef: text('source_ref').notNull().unique(),
  detail: text('detail'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
});

/** Salted hash of the last login IP. Raw addresses are never stored. */
export const referralLoginIps = sqliteTable('referral_login_ips', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id),
  ipHash: text('ip_hash').notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
});
