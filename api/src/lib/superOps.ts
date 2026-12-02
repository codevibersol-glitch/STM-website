import { and, desc, eq, gte } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  announcements,
  auditLog,
  botPresence,
  botPresenceHistory,
  licenses,
  opsSettings,
  payments,
  referralAlerts,
  referralAttributions,
  referralCodes,
  referralCommissions,
  referralLedger,
  referralPayoutProfiles,
  referralPayouts,
  subscriptions,
  users,
} from '../db/schema.ts';
import { recordAudit } from './audit.ts';
import { activateEntitlement } from './entitlement.ts';
import { env } from './env.ts';
import { id } from './ids.ts';
import { maskLicenseKey } from './crm.ts';
import {
  extendSubscription,
  reissueLicense,
  revokeLicense,
  unbindLicense,
} from './crmEdit.ts';
import { isPlanId, type PlanId } from './plans.ts';
import { ONLINE_MS } from './presence.ts';
import {
  approvePayout,
  balancesFor,
  failPayout,
  markPayoutPaid,
  referralsEnabled,
  releaseDueCommissions,
  setReferralsHeldOff,
  stripeLiveWritesAllowed,
} from './referrals.ts';
import { lastStripeReceiptAt } from './stripeHealth.ts';

const REFERRALS_KEY = 'referrals';
const BANNER_KEY = 'maintenance_banner';

export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at <= 0) return 'hidden';
  return `${email.slice(0, 1)}•••${email.slice(at)}`;
}

export async function refreshOpsCache(): Promise<void> {
  const row = await db.select().from(opsSettings).where(eq(opsSettings.key, REFERRALS_KEY)).get();
  setReferralsHeldOff(row?.value === 'off');
}

function startOfUtcDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function eurosNote(cents: number | null | undefined): number | null {
  return typeof cents === 'number' ? cents : null;
}

export async function releaseMaturedAndLog(actorEmail: string, now = new Date()): Promise<{ released: number; skipped: boolean; amountCents: number }> {
  if (!referralsEnabled()) {
    await recordAudit({
      actorEmail,
      action: 'referral.release_skipped',
      entityType: 'referral_commission',
      newValue: { released: 0, reason: 'disabled' },
    });
    return { released: 0, skipped: true, amountCents: 0 };
  }
  const pending = await db.select().from(referralCommissions).where(eq(referralCommissions.status, 'pending')).all();
  const due = pending.filter((row) => row.availableAt.getTime() <= now.getTime());
  const amountCents = due.reduce((sum, row) => sum + row.amountCents, 0);
  const result = await releaseDueCommissions(now);
  await recordAudit({
    actorEmail,
    action: 'referral.release',
    entityType: 'referral_commission',
    newValue: { released: result.released, amountCents, at: now.toISOString() },
  });
  return { released: result.released, skipped: false, amountCents };
}

async function setting(key: string): Promise<string | null> {
  const row = await db.select().from(opsSettings).where(eq(opsSettings.key, key)).get();
  return row?.value ?? null;
}

async function putSetting(key: string, value: string, actorEmail: string, action: string): Promise<void> {
  const now = new Date();
  const existing = await db.select().from(opsSettings).where(eq(opsSettings.key, key)).get();
  if (existing) {
    await db.update(opsSettings).set({ value, updatedAt: now }).where(eq(opsSettings.key, key)).run();
  } else {
    await db.insert(opsSettings).values({ key, value, updatedAt: now }).run();
  }
  await recordAudit({
    actorEmail,
    action,
    entityType: 'ops_setting',
    entityId: key,
    oldValue: { value: existing?.value ?? null },
    newValue: { value },
  });
}

export async function setReferralsSwitch(off: boolean, actorEmail: string): Promise<{ heldOff: boolean; hostEnabled: boolean }> {
  await putSetting(REFERRALS_KEY, off ? 'off' : 'on', actorEmail, 'ops.referrals');
  await refreshOpsCache();
  return { heldOff: off, hostEnabled: (process.env.REFERRALS_ENABLED ?? '').trim().toLowerCase() === 'true' };
}

export async function setBanner(text: string, actorEmail: string): Promise<void> {
  await putSetting(BANNER_KEY, text.trim().slice(0, 180), actorEmail, 'ops.banner');
}

export async function addAnnouncement(body: string, actorEmail: string): Promise<{ id: string }> {
  const announcementId = id('ann_');
  await db
    .insert(announcements)
    .values({
      id: announcementId,
      body: body.trim().slice(0, 280),
      active: 1,
      createdAt: new Date(),
      createdBy: actorEmail,
    })
    .run();
  await recordAudit({
    actorEmail,
    action: 'ops.announcement',
    entityType: 'announcement',
    entityId: announcementId,
    newValue: { active: true },
  });
  return { id: announcementId };
}

export async function archiveAnnouncement(announcementId: string, actorEmail: string): Promise<void> {
  await db.update(announcements).set({ active: 0 }).where(eq(announcements.id, announcementId)).run();
  await recordAudit({
    actorEmail,
    action: 'ops.announcement_archive',
    entityType: 'announcement',
    entityId: announcementId,
    newValue: { active: false },
  });
}

export async function publicOps(): Promise<{ banner: string | null; announcements: string[] }> {
  const banner = (await setting(BANNER_KEY))?.trim() || null;
  const rows = await db.select().from(announcements).where(eq(announcements.active, 1)).all();
  return { banner, announcements: rows.map((row) => row.body) };
}

function shortAccount(idValue: string): string {
  return idValue.length <= 12 ? idValue : `${idValue.slice(0, 8)}…${idValue.slice(-4)}`;
}

export async function attentionCounts(now = new Date()): Promise<{
  payoutsAwaitingApproval: number;
  commissionsReleasedToday: number;
  reversalsToday: number;
}> {
  const day = startOfUtcDay(now);
  const payouts = await db.select().from(referralPayouts).all();
  const ledger = await db.select().from(referralLedger).where(gte(referralLedger.createdAt, day)).all();
  return {
    payoutsAwaitingApproval: payouts.filter((row) => row.status === 'requested').length,
    commissionsReleasedToday: ledger.filter((row) => row.kind === 'accrual').length,
    reversalsToday: ledger.filter((row) => row.kind === 'reversal').length,
    cashHolds: payouts.filter((row) => row.status === 'held').length,
    missingCommissions: (await db.select().from(referralAlerts).where(eq(referralAlerts.kind, 'missing_commission')).all()).length,
  };
}

async function referralOverview() {
  const codes = await db.select().from(referralCodes).all();
  const attributions = await db.select().from(referralAttributions).all();
  const referrers = [];
  for (const code of codes) {
    const balances = await balancesFor(code.userId);
    referrers.push({
      accountId: code.userId,
      account: shortAccount(code.userId),
      code: code.code,
      disabled: code.disabledAt != null,
      attributions: attributions.filter((row) => row.referrerUserId === code.userId && row.status !== 'void').length,
      pendingCents: balances.pendingCents,
      heldCents: balances.heldCents,
      availableCents: balances.availableCents,
      paidCents: balances.paidCents,
    });
  }
  const commissions = await db.select().from(referralCommissions).orderBy(desc(referralCommissions.accruedAt)).limit(40).all();
  const profiles = await db.select().from(referralPayoutProfiles).all();
  return {
    codes: codes.length,
    attributions: attributions.filter((row) => row.status !== 'void').length,
    referrers,
    commissions: commissions.map((row) => ({
      id: row.id,
      accountId: row.referrerUserId,
      account: shortAccount(row.referrerUserId),
      referred: shortAccount(row.referredUserId),
      plan: row.plan,
      status: row.status,
      amountCents: row.amountCents,
      accruedAt: row.accruedAt.toISOString(),
      availableAt: row.availableAt.toISOString(),
    })),
    connect: profiles.map((row) => ({
      accountId: row.userId,
      account: shortAccount(row.userId),
      connected: Boolean(row.stripeConnectAccountId),
      payoutsEnabled: row.payoutsEnabled === 1,
      rail: row.cashRail,
    })),
  };
}

async function payoutQueue() {
  const rows = await db.select().from(referralPayouts).orderBy(desc(referralPayouts.requestedAt)).limit(100).all();
  return rows.map((row) => ({
    id: row.id,
    accountId: row.referrerUserId,
    account: shortAccount(row.referrerUserId),
    method: row.method,
    rail: row.rail,
    amountCents: row.amountCents,
    status: row.status,
    firstCash: row.firstCash === 1,
    holdReason: row.failureReason,
    requestedAt: row.requestedAt.toISOString(),
    externalRef: row.externalRef,
    failureReason: row.failureReason,
  }));
}

async function customerRows(now: Date) {
  const people = await db.select().from(users).orderBy(desc(users.createdAt)).limit(200).all();
  const lics = await db.select().from(licenses).all();
  const subs = await db.select().from(subscriptions).all();
  const presence = await db.select().from(botPresence).all();
  return people.map((person) => {
    const ownLics = lics.filter((row) => row.userId === person.id);
    const lic = ownLics.find((row) => row.status === 'active') ?? ownLics.find((row) => row.status === 'banned') ?? ownLics[0] ?? null;
    const ownSubs = subs.filter((row) => row.userId === person.id).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    const sub = ownSubs[0] ?? null;
    const pulse = lic ? presence.find((row) => row.licenseId === lic.id) : presence.find((row) => row.userId === person.id);
    const seen = pulse?.updatedAt ?? lic?.lastSeenAt ?? null;
    return {
      accountId: person.id,
      account: shortAccount(person.id),
      licenseId: lic?.id ?? null,
      license: maskLicenseKey(lic?.key ?? null),
      licenseStatus: lic?.status ?? 'none',
      plan: sub?.plan ?? lic?.plan ?? null,
      subscriptionStatus: sub?.status ?? 'none',
      expiresAt: sub?.currentPeriodEnd?.toISOString() ?? null,
      devices: lic?.machineFingerprint ? 1 : 0,
      appVersion: pulse?.botVersion ?? null,
      lastSeenAt: seen?.toISOString() ?? null,
      online: seen != null && now.getTime() - seen.getTime() <= ONLINE_MS,
      signedUpAt: person.createdAt.toISOString(),
    };
  });
}

async function playerBoard(now: Date) {
  const day = startOfUtcDay(now);
  const presence = await db.select().from(botPresence).all();
  const history = await db.select().from(botPresenceHistory).where(gte(botPresenceHistory.at, day)).all();
  const activeNow = presence.filter((row) => now.getTime() - row.updatedAt.getTime() <= ONLINE_MS && row.gameRunning === 1).length;
  const sessionsToday = new Set(history.map((row) => row.licenseId)).size;
  const byLicense = new Map<string, typeof history>();
  for (const row of history) {
    const list = byLicense.get(row.licenseId) ?? [];
    list.push(row);
    byLicense.set(row.licenseId, list);
  }
  let levelsGained = 0;
  for (const rows of byLicense.values()) {
    const ordered = rows.sort((a, b) => a.at.getTime() - b.at.getTime());
    let prev: number | null = null;
    for (const row of ordered) {
      if (row.level == null) continue;
      if (prev != null && row.level > prev) levelsGained += row.level - prev;
      prev = row.level;
    }
  }
  const errors = new Map<string, number>();
  for (const row of [...presence, ...history]) {
    const text = row.lastError?.trim();
    if (!text) continue;
    errors.set(text, (errors.get(text) ?? 0) + 1);
  }
  const topErrors = [...errors.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([error, count]) => ({ error, count }));
  const online = presence
    .filter((row) => now.getTime() - row.updatedAt.getTime() <= ONLINE_MS)
    .map((row) => ({
      accountId: row.userId,
      account: shortAccount(row.userId),
      licenseId: row.licenseId,
      character: row.characterName,
      className: row.className,
      level: row.level,
      zone: row.zone,
      quest: row.quest,
      xpPerHour: row.xpPerHour,
      appVersion: row.botVersion,
      sessionMinutes: row.sessionMinutes,
      gameRunning: row.gameRunning === 1,
      lastError: row.lastError,
      lastSeenAt: row.updatedAt.toISOString(),
    }));
  return { activeNow, sessionsToday, levelsGained, topErrors, online };
}

async function opsSummary() {
  const [people, lics, subs, pays] = await Promise.all([
    db.select().from(users).all(),
    db.select().from(licenses).all(),
    db.select().from(subscriptions).all(),
    db.select().from(payments).orderBy(desc(payments.createdAt)).limit(8).all(),
  ]);
  const recentSignups = [...people]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 8)
    .map((row) => ({ accountId: row.id, account: shortAccount(row.id), at: row.createdAt.toISOString() }));
  const banner = (await setting(BANNER_KEY))?.trim() || null;
  const notes = await db.select().from(announcements).orderBy(desc(announcements.createdAt)).limit(12).all();
  return {
    accounts: people.length,
    licenses: lics.length,
    subscriptions: subs.length,
    recentPayments: pays.map((row) => ({
      plan: row.plan,
      amountCents: row.amountCents,
      currency: row.currency,
      provider: row.provider,
      at: row.createdAt.toISOString(),
    })),
    recentSignups,
    stripeLastEventAt: await lastStripeReceiptAt(),
    banner,
    announcements: notes.map((row) => ({ id: row.id, body: row.body, active: row.active === 1 })),
    hostReferralsEnabled: (process.env.REFERRALS_ENABLED ?? '').trim().toLowerCase() === 'true',
    referralsHeldOff: !referralsEnabled() && (process.env.REFERRALS_ENABLED ?? '').trim().toLowerCase() === 'true',
    liveStripeCredit: stripeLiveWritesAllowed(env.stripeSecret),
  };
}

async function attentionLists(now: Date) {
  const day = startOfUtcDay(now);
  const counts = await attentionCounts(now);
  const payouts = (await payoutQueue()).filter((row) => row.status === 'requested');
  const ledger = await db.select().from(referralLedger).where(gte(referralLedger.createdAt, day)).all();
  return {
    ...counts,
    payouts,
    released: ledger
      .filter((row) => row.kind === 'accrual')
      .map((row) => ({
        id: row.id,
        accountId: row.referrerUserId,
        account: shortAccount(row.referrerUserId),
        amountCents: row.amountCents,
        at: row.createdAt.toISOString(),
      })),
    reversals: ledger
      .filter((row) => row.kind === 'reversal')
      .map((row) => ({
        id: row.id,
        accountId: row.referrerUserId,
        account: shortAccount(row.referrerUserId),
        amountCents: eurosNote(row.amountCents),
        at: row.createdAt.toISOString(),
      })),
  };
}

async function recentAudit() {
  const rows = await db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(20).all();
  return rows.map((row) => ({
    at: row.createdAt.toISOString(),
    actor: maskEmail(row.actorEmail),
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
  }));
}

export async function superOverview(now = new Date()) {
  const [attention, referrals, payouts, customers, players, ops, audit] = await Promise.all([
    attentionLists(now),
    referralOverview(),
    payoutQueue(),
    customerRows(now),
    playerBoard(now),
    opsSummary(),
    recentAudit(),
  ]);
  return { attention, referrals, payouts, customers, players, ops, audit };
}

export async function customerDetail(userId: string) {
  const person = await db.select().from(users).where(eq(users.id, userId)).get();
  if (!person) return null;
  const lics = await db.select().from(licenses).where(eq(licenses.userId, userId)).all();
  const subs = await db.select().from(subscriptions).where(eq(subscriptions.userId, userId)).all();
  const presence = await db.select().from(botPresence).where(eq(botPresence.userId, userId)).all();
  const history = await db
    .select()
    .from(botPresenceHistory)
    .where(eq(botPresenceHistory.userId, userId))
    .orderBy(desc(botPresenceHistory.at))
    .limit(48)
    .all();
  return {
    accountId: person.id,
    emailMasked: maskEmail(person.email),
    licenses: lics.map((row) => ({
      id: row.id,
      license: maskLicenseKey(row.key),
      status: row.status,
      plan: row.plan,
      devices: row.machineFingerprint ? 1 : 0,
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    })),
    subscriptions: subs.map((row) => ({
      id: row.id,
      plan: row.plan,
      status: row.status,
      provider: row.provider,
      expiresAt: row.currentPeriodEnd?.toISOString() ?? null,
    })),
    presence: presence.map((row) => ({
      licenseId: row.licenseId,
      gameRunning: row.gameRunning === 1,
      character: row.characterName,
      className: row.className,
      level: row.level,
      zone: row.zone,
      quest: row.quest,
      xpPerHour: row.xpPerHour,
      appVersion: row.botVersion,
      lastError: row.lastError,
      sessionMinutes: row.sessionMinutes,
      lastSeenAt: row.updatedAt.toISOString(),
      online: Date.now() - row.updatedAt.getTime() <= ONLINE_MS,
    })),
    history: history.map((row) => ({
      at: row.at.toISOString(),
      gameRunning: row.gameRunning === 1,
      character: row.characterName,
      className: row.className,
      level: row.level,
      zone: row.zone,
      quest: row.quest,
      xpPerHour: row.xpPerHour,
      appVersion: row.botVersion,
      lastError: row.lastError,
      sessionMinutes: row.sessionMinutes,
    })),
  };
}

export async function revealEmail(userId: string, actorEmail: string): Promise<string | null> {
  const person = await db.select().from(users).where(eq(users.id, userId)).get();
  if (!person) return null;
  await recordAudit({
    actorEmail,
    action: 'customer.reveal_email',
    entityType: 'user',
    entityId: userId,
    userId,
    newValue: { revealed: true },
  });
  return person.email;
}

async function subscriptionFor(userId: string) {
  const rows = await db.select().from(subscriptions).where(eq(subscriptions.userId, userId)).all();
  return rows.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0] ?? null;
}

export async function runCustomerAction(input: {
  action: string;
  actorEmail: string;
  userId?: string;
  licenseId?: string;
  days?: number;
  plan?: string;
}): Promise<Record<string, unknown>> {
  const actor = input.actorEmail;
  if (input.action === 'extend' || input.action === 'grantDays') {
    if (!input.userId || !input.days) throw new Error('invalid_body');
    const sub = await subscriptionFor(input.userId);
    if (!sub) throw new Error('no_subscription');
    const after = await extendSubscription(sub.id, input.days, actor);
    return { ok: true, expiresAt: after.currentPeriodEnd };
  }
  if (input.action === 'revoke') {
    if (!input.licenseId) throw new Error('invalid_body');
    await revokeLicense(input.licenseId, actor);
    return { ok: true };
  }
  if (input.action === 'resetLicense') {
    if (!input.licenseId) throw new Error('invalid_body');
    const issued = await reissueLicense(input.licenseId, actor);
    return { ok: true, licenseKey: issued.licenseKey, license: issued.keyMasked };
  }
  if (input.action === 'resetActivations') {
    if (!input.licenseId) throw new Error('invalid_body');
    await unbindLicense(input.licenseId, actor);
    return { ok: true };
  }
  if (input.action === 'comp') {
    if (!input.userId || !input.plan || !isPlanId(input.plan)) throw new Error('invalid_body');
    const plan = input.plan as PlanId;
    const result = await activateEntitlement({
      userId: input.userId,
      plan,
      provider: 'manual',
      providerEventId: `super_${id()}`,
      amountCents: 0,
    });
    await recordAudit({
      actorEmail: actor,
      action: 'customer.comp',
      entityType: 'user',
      entityId: input.userId,
      userId: input.userId,
      newValue: { plan, duplicate: result.duplicate },
    });
    return { ok: true, duplicate: result.duplicate };
  }
  if (input.action === 'ban' || input.action === 'unban') {
    if (!input.userId) throw new Error('invalid_body');
    const next = input.action === 'ban' ? 'banned' : 'active';
    const from = input.action === 'ban' ? 'active' : 'banned';
    const rows = await db.select().from(licenses).where(and(eq(licenses.userId, input.userId), eq(licenses.status, from))).all();
    for (const row of rows) {
      await db
        .update(licenses)
        .set({ status: next, sessionToken: null, sessionExpiresAt: null })
        .where(eq(licenses.id, row.id))
        .run();
    }
    await recordAudit({
      actorEmail: actor,
      action: input.action === 'ban' ? 'customer.ban' : 'customer.unban',
      entityType: 'user',
      entityId: input.userId,
      userId: input.userId,
      newValue: { licenses: rows.length, status: next },
    });
    return { ok: true, licenses: rows.length };
  }
  throw new Error('unknown_action');
}

export async function runPayoutAction(input: {
  action: 'approve' | 'paid' | 'reject' | 'creditManual';
  payoutId: string;
  actorEmail: string;
  note?: string;
}): Promise<void> {
  if (input.action === 'approve') {
    await approvePayout(input.payoutId, input.actorEmail);
    return;
  }
  if (input.action === 'reject') {
    await failPayout(input.payoutId, input.actorEmail, input.note?.trim() || 'rejected');
    return;
  }
  if (input.action === 'paid') {
    const row = await db.select().from(referralPayouts).where(eq(referralPayouts.id, input.payoutId)).get();
    if (!row) throw new Error('not_found');
    if (row.method !== 'cash') throw new Error('not_cash');
    await markPayoutPaid(input.payoutId, input.actorEmail, input.note?.trim() || 'manual');
    return;
  }
  if (stripeLiveWritesAllowed(env.stripeSecret)) throw new Error('use_live_stripe');
  const row = await db.select().from(referralPayouts).where(eq(referralPayouts.id, input.payoutId)).get();
  if (!row || row.method !== 'credit') throw new Error('not_credit');
  if (row.status === 'paid') return;
  await markPayoutPaid(input.payoutId, input.actorEmail, `manual:${(input.note ?? 'manual credit').slice(0, 100)}`);
  await recordAudit({
    actorEmail: input.actorEmail,
    action: 'referral.credit_manual',
    entityType: 'referral_payout',
    entityId: input.payoutId,
    userId: row.referrerUserId,
    newValue: { amountCents: row.amountCents, stripe: false },
  });
}
