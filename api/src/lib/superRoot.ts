import { timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';

/** The only super-root account. A role column can name the same account after migration. */
export const SUPER_ROOT_EMAIL = 'yonatanhornstein@gmail.com';

export function isSuperRoot(email: string, role?: string | null): boolean {
  if (email.trim().toLowerCase() === SUPER_ROOT_EMAIL) return true;
  return (role ?? '').trim().toLowerCase() === 'super-root';
}

/** Idempotent. Does nothing until that account exists. */
export async function ensureSuperRootRole(): Promise<void> {
  const row = await db.select().from(users).where(eq(users.email, SUPER_ROOT_EMAIL)).get();
  if (!row || row.role === 'super-root') return;
  await db.update(users).set({ role: 'super-root' }).where(eq(users.id, row.id)).run();
}

/** Constant-time compare. A missing expected token never matches. */
export function bearerMatches(header: string | undefined, expected: string | undefined): boolean {
  const secret = (expected ?? '').trim();
  if (!secret) return false;
  const provided = (header ?? '').startsWith('Bearer ') ? (header ?? '').slice('Bearer '.length).trim() : '';
  const left = Buffer.from(provided);
  const right = Buffer.from(secret);
  if (left.length !== right.length) {
    timingSafeEqual(right, right);
    return false;
  }
  return timingSafeEqual(left, right);
}
