import { client } from '../db/index.ts';

/** Durable counter. Returns true when the caller is over the limit. */
export async function hitRateLimit(bucket: string, max: number, windowMs: number): Promise<boolean> {
  const windowStart = Math.floor(Date.now() / windowMs) * windowMs;
  await client.execute({
    sql: `INSERT INTO rate_limits (bucket, window_start, hits) VALUES (?, ?, 1)
          ON CONFLICT(bucket, window_start) DO UPDATE SET hits = hits + 1`,
    args: [bucket, windowStart],
  });
  const found = await client.execute({
    sql: `SELECT hits FROM rate_limits WHERE bucket = ? AND window_start = ?`,
    args: [bucket, windowStart],
  });
  return Number(found.rows[0]?.hits ?? 0) > max;
}
