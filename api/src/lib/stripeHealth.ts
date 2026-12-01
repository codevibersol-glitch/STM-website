import { desc } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { stripeWebhookReceipts } from '../db/schema.ts';
import { id } from './ids.ts';

/** Stores the event id and type only. The payload can carry personal data, so it is not kept. */
export async function recordStripeReceipt(eventId: string, eventType: string, receivedAt = new Date()): Promise<void> {
  try {
    await db
      .insert(stripeWebhookReceipts)
      .values({
        id: id('swe_'),
        eventId,
        eventType: eventType.slice(0, 80),
        receivedAt,
      })
      .run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/unique|constraint/i.test(msg)) throw err;
  }
}

export async function lastStripeReceiptAt(): Promise<string | null> {
  const row = await db
    .select()
    .from(stripeWebhookReceipts)
    .orderBy(desc(stripeWebhookReceipts.receivedAt))
    .limit(1)
    .get();
  return row?.receivedAt.toISOString() ?? null;
}
