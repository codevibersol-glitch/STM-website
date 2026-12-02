import { desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { botPresence, botPresenceHistory, licenses, users } from '../db/schema.ts';
import { id } from './ids.ts';

/** A check-in inside this window counts as online. The bot writes about every 15 minutes. */
export const ONLINE_MS = 20 * 60 * 1000;

/** A new history row waits this long unless level, zone, or quest changed. */
export const HISTORY_GAP_MS = 15 * 60 * 1000;

export const HISTORY_CAP = 48;

export type Pulse = {
  gameRunning?: boolean;
  character?: string;
  className?: string;
  level?: number;
  zone?: string;
  quest?: string;
  xpPerHour?: number;
  botVersion?: string;
  lastError?: string;
  sessionMinutes?: number;
};

function clip(value: string | undefined, max: number): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

export async function recordPulse(licenseId: string, userId: string, pulse: Pulse, now = new Date()): Promise<void> {
  const row = {
    licenseId,
    userId,
    updatedAt: now,
    gameRunning: pulse.gameRunning ? 1 : 0,
    characterName: clip(pulse.character, 64),
    className: clip(pulse.className, 32),
    level: pulse.level ?? null,
    zone: clip(pulse.zone, 80),
    quest: clip(pulse.quest, 160),
    xpPerHour: pulse.xpPerHour == null ? null : Math.round(pulse.xpPerHour),
    botVersion: clip(pulse.botVersion, 40),
    lastError: clip(pulse.lastError, 240),
    sessionMinutes: pulse.sessionMinutes ?? null,
  };

  const existing = await db.select().from(botPresence).where(eq(botPresence.licenseId, licenseId)).get();
  if (existing) {
    await db.update(botPresence).set(row).where(eq(botPresence.licenseId, licenseId)).run();
  } else {
    await db.insert(botPresence).values(row).run();
  }

  const latest = await db
    .select()
    .from(botPresenceHistory)
    .where(eq(botPresenceHistory.licenseId, licenseId))
    .orderBy(desc(botPresenceHistory.at))
    .limit(1)
    .get();

  const changed =
    !latest ||
    latest.level !== row.level ||
    latest.zone !== row.zone ||
    latest.quest !== row.quest;
  const stale = !latest || now.getTime() - latest.at.getTime() >= HISTORY_GAP_MS;
  if (!changed && !stale) return;

  await db
    .insert(botPresenceHistory)
    .values({
      id: id('bph_'),
      licenseId,
      userId,
      at: now,
      gameRunning: row.gameRunning,
      characterName: row.characterName,
      className: row.className,
      level: row.level,
      zone: row.zone,
      quest: row.quest,
      xpPerHour: row.xpPerHour,
      botVersion: row.botVersion,
      lastError: row.lastError,
      sessionMinutes: row.sessionMinutes,
    })
    .run();

  const keep = await db
    .select({ id: botPresenceHistory.id })
    .from(botPresenceHistory)
    .where(eq(botPresenceHistory.licenseId, licenseId))
    .orderBy(desc(botPresenceHistory.at))
    .limit(HISTORY_CAP)
    .all();
  const keepIds = new Set(keep.map((item) => item.id));
  const all = await db
    .select({ id: botPresenceHistory.id })
    .from(botPresenceHistory)
    .where(eq(botPresenceHistory.licenseId, licenseId))
    .all();
  for (const item of all) {
    if (!keepIds.has(item.id)) {
      await db.delete(botPresenceHistory).where(eq(botPresenceHistory.id, item.id)).run();
    }
  }
}

export async function listSessions(now = new Date(), includeTests = false) {
  const rows = await db
    .select({
      licenseId: botPresence.licenseId,
      userId: botPresence.userId,
      email: users.email,
      updatedAt: botPresence.updatedAt,
      gameRunning: botPresence.gameRunning,
      characterName: botPresence.characterName,
      className: botPresence.className,
      level: botPresence.level,
      zone: botPresence.zone,
      quest: botPresence.quest,
      xpPerHour: botPresence.xpPerHour,
      botVersion: botPresence.botVersion,
      lastError: botPresence.lastError,
      sessionMinutes: botPresence.sessionMinutes,
    })
    .from(botPresence)
    .innerJoin(users, eq(users.id, botPresence.userId))
    .innerJoin(licenses, eq(licenses.id, botPresence.licenseId))
    .where(eq(licenses.status, 'active'))
    .all();

  return rows
    .filter((row) => includeTests || !isTestAccount(row.email))
    .map((row) => ({
      licenseId: row.licenseId,
      userId: row.userId,
      email: row.email,
      online: now.getTime() - row.updatedAt.getTime() <= ONLINE_MS,
      lastSeenAt: row.updatedAt.toISOString(),
      gameRunning: row.gameRunning === 1,
      character: row.characterName,
      className: row.className,
      level: row.level,
      zone: row.zone,
      quest: row.quest,
      xpPerHour: row.xpPerHour,
      botVersion: row.botVersion,
      lastError: row.lastError,
      sessionMinutes: row.sessionMinutes,
    }));
}

export function isTestAccount(email: string): boolean {
  const lower = email.trim().toLowerCase();
  const at = lower.lastIndexOf('@');
  if (at <= 0) return false;
  const local = lower.slice(0, at);
  const domain = lower.slice(at + 1);
  if (domain === 'example.com') return true;
  if (local === 'test' || local.startsWith('test+') || local.startsWith('test.')) return true;
  return false;
}

export async function deletePresenceForUser(userId: string): Promise<void> {
  await db.delete(botPresenceHistory).where(eq(botPresenceHistory.userId, userId)).run();
  await db.delete(botPresence).where(eq(botPresence.userId, userId)).run();
}
